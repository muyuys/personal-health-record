const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  module._compile(outputText, filename);
};

const {
  AI_REF_LIMIT,
  buildAiPrompt,
  buildDigest,
  collectAiRefs,
  daysInMonth,
  digestCounts,
  formatDigestSource,
  formatDigestText,
  labValueText,
  makeDigestPeriod,
  medStatusLabel,
  resolveAiAvailability,
  validDate,
} = require('../src/features/assistant/DigestCore.ts');

const labBase = {
  category: '示例分类',
  qualitative: '',
  flag: '',
  source: '',
  note: '',
  reportId: '',
  low: null,
  high: null,
};

function lab(id, date, name, extra = {}) {
  return { ...labBase, id, date, name, value: null, unit: '', createdAt: 1, ...extra };
}

test('summary period covers month, leap February and quarter boundaries', () => {
  assert.equal(validDate('2024-02-29'), '2024-02-29');
  assert.equal(validDate('2026-02-30'), '');
  assert.equal(validDate(''), '');
  assert.equal(daysInMonth(2024, 2), 29);
  assert.equal(daysInMonth(2026, 2), 28);

  const feb = makeDigestPeriod(2026, 2, 'month');
  assert.deepEqual(
    [feb.start, feb.end, feb.label, feb.modeLabel],
    ['2026-02-01', '2026-02-28', '2026年2月', '月度'],
  );
  const leap = makeDigestPeriod(2024, 2, 'month');
  assert.equal(leap.end, '2024-02-29');

  const q1 = makeDigestPeriod(2026, 2, 'quarter');
  assert.deepEqual(
    [q1.month, q1.start, q1.end, q1.label, q1.modeLabel],
    [1, '2026-01-01', '2026-03-31', '2026年第1季度', '季度'],
  );
  const q2 = makeDigestPeriod(2026, 5, 'quarter');
  assert.deepEqual([q2.start, q2.end, q2.label], ['2026-04-01', '2026-06-30', '2026年第2季度']);
  const q4 = makeDigestPeriod(2026, 12, 'quarter');
  assert.deepEqual([q4.start, q4.end, q4.label], ['2026-10-01', '2026-12-31', '2026年第4季度']);
  assert.throws(() => makeDigestPeriod(2026, 0, 'month'), /月份无效/);
  assert.throws(() => makeDigestPeriod(2026, 13, 'month'), /月份无效/);
  assert.throws(() => makeDigestPeriod(1800, 1, 'month'), /年份无效/);
});

test('digest only includes period records, keeps blank-vs-unknown wording and verifiable sources', () => {
  const period = makeDigestPeriod(2026, 3, 'month');
  const data = {
    symptoms: [
      { id: 'sym-1', date: '2026-03-10', part: '示例部位', severity: '轻度', trigger: '示例诱因', note: '示例备注' },
      { id: 'sym-2', date: '2026-02-28', part: '示例部位二', severity: '', trigger: '', note: '' },
      { id: 'sym-3', date: '', part: '未填日期', severity: '', trigger: '', note: '' },
      { id: 'sym-4', date: '2026-03-12', part: '', severity: '', trigger: '', note: '' },
      { id: 'sym-5', date: '2026-02-30', part: '无效日期', severity: '', trigger: '', note: '' },
    ],
    visits: [
      { id: 'vis-1', date: '2026-03-15', visitType: '复诊', hospital: '示例医院', department: '示例科', doctor: '示例医生', chief: '示例主诉', diagnosis: '示例诊断', summary: '示例小结', note: '', reportId: '' },
      { id: 'vis-2', date: '2026-01-05', visitType: '初诊', hospital: '示例医院', department: '示例科', doctor: '', chief: '', diagnosis: '', summary: '', note: '', reportId: '' },
    ],
    todoItems: [
      { id: 'todo-1', text: '示例复诊待办', groupName: '示例分组', meta: '', flag: false, dueDate: '2026-03-20', followType: 'visit', visitId: '' },
      { id: 'todo-2', text: '已完成待办', groupName: '', meta: '', flag: false, dueDate: '2026-03-21', followType: 'visit', visitId: '' },
      { id: 'todo-3', text: '重点无日期', groupName: '', meta: '', flag: true, dueDate: '', followType: '', visitId: '' },
      { id: 'todo-4', text: '普通无日期', groupName: '', meta: '', flag: false, dueDate: '', followType: '', visitId: '' },
      { id: 'todo-5', text: '关联本期就诊', groupName: '', meta: '', flag: false, dueDate: '', followType: 'visit', visitId: 'vis-1' },
      { id: 'todo-6', text: '关联非本期就诊', groupName: '', meta: '', flag: false, dueDate: '', followType: 'visit', visitId: 'vis-2' },
      { id: 'todo-7', text: '已完成待办二', groupName: '', meta: '', flag: false, dueDate: '2026-03-22', followType: 'visit', visitId: 'vis-1' },
    ],
    done: { 'todo-2': true, 'todo-7': true },
  };
  const result = buildDigest(data, period);

  assert.deepEqual(Array.from(result.symptoms, (e) => e.id), ['symptom:sym-4', 'symptom:sym-1']);
  assert.equal(result.undated.symptoms, 2);
  assert.equal(result.symptoms[0].detail, '症状内容未填写（空白不代表没有症状）');
  assert.equal(result.symptoms[1].detail, '程度：轻度；诱因：示例诱因；备注：示例备注');
  assert.equal(result.symptoms[1].source.kind, 'symptoms');
  assert.equal(result.symptoms[1].source.id, 'sym-1');
  assert.equal(result.symptoms[1].source.date, '2026-03-10');

  assert.deepEqual(Array.from(result.visits, (e) => e.id), ['visit:vis-1']);
  assert.equal(result.visits[0].source.id, 'vis-1');
  assert.ok(result.visits[0].detail.includes('诊断：示例诊断'));
  assert.ok(result.visits[0].detail.includes('小结：示例小结'));

  assert.deepEqual(
    Array.from(result.todos, (e) => e.id),
    ['todo:todo-1', 'todo:todo-3', 'todo:todo-5'],
  );
  assert.equal(result.todos.find((e) => e.id === 'todo:todo-3').uncertain, true);

  const symptomQuestion = result.questions.find((q) => q.source.id === 'sym-1');
  assert.ok(symptomQuestion);
  assert.equal(symptomQuestion.source.kind, 'symptoms');
  assert.match(symptomQuestion.text, /示例部位/);
  assert.match(symptomQuestion.text, /2026-03-10/);
  const visitQuestion = result.questions.find((q) => q.source.id === 'vis-1');
  assert.ok(visitQuestion);
  assert.match(visitQuestion.text, /示例诊断/);
  const todoQuestion = result.questions.find((q) => q.source.id === 'todo-1');
  assert.ok(todoQuestion);
  assert.match(todoQuestion.text, /示例复诊待办/);

  assert.ok(result.notes.some((n) => n.includes('症状 2 条、就诊 0 条、检验 0 条')));
  assert.ok(result.notes.some((n) => n.includes('空白或未记录不等于正常或无异常')));
  assert.ok(result.notes.some((n) => n.includes('不做医学判断')));
});

test('lab changes only assert direction for dated comparable numbers and never label missing ranges normal', () => {
  const period = makeDigestPeriod(2026, 3, 'month');
  const data = {
    reports: [
      { id: 'rep-1', date: '2026-03-09', title: '示例生化', panel: '', specimen: '', hospital: '示例医院', note: '' },
    ],
    labs: [
      lab('lab-g1', '2026-03-02', '示例葡萄糖', { value: 5.0, unit: 'mmol/L', low: 3.5, high: 6.1 }),
      lab('lab-g2', '2026-03-09', '示例葡萄糖', { value: 6.8, unit: 'mmol/L', low: 3.5, high: 6.1, reportId: 'rep-1' }),
      lab('lab-w1', '2026-03-05', '示例白细胞', { value: 5.0, unit: '10^9/L', low: 3.5, high: 9.5 }),
      lab('lab-w2', '2026-03-05', '示例白细胞', { value: 5.4, unit: '10^9/L', low: 3.5, high: 9.5 }),
      lab('lab-k1', '2026-03-01', '示例钾', { value: 4.0, unit: 'mmol/L', low: 3.5, high: 5.0, comparator: '<=' }),
      lab('lab-k2', '2026-03-08', '示例钾', { value: 4.2, unit: 'mmol/L', low: 3.5, high: 5.0 }),
      lab('lab-c1', '2026-03-03', '示例肌酐', { value: 70, unit: 'umol/L' }),
      lab('lab-u1', '2026-03-04', '示例尿蛋白', { value: null, unit: '' }),
      lab('lab-u2', '2026-03-06', '示例尿糖', { value: null, unit: '', qualitative: '阴性', flag: 'N' }),
      lab('lab-x', '', '示例未填日期', { value: 1, unit: 'x' }),
      lab('lab-o', '2026-02-27', '示例旧值', { value: 1, unit: 'x' }),
      lab('lab-m1', '2026-03-01', '示例指标', { value: 1, unit: '单位A' }),
      lab('lab-m2', '2026-03-09', '示例指标', { value: 2, unit: '单位B' }),
      lab('lab-bad', '2026-02-30', '示例无效日期', { value: 1, unit: 'x' }),
    ],
  };
  const result = buildDigest(data, period);

  const glucose = result.labs.find((g) => g.name === '示例葡萄糖');
  assert.equal(glucose.direction, 'up');
  assert.match(glucose.changeNote, /升高/);
  assert.match(glucose.changeNote, /不是医学判断/);
  assert.doesNotMatch(glucose.changeNote, /降低/);
  assert.deepEqual(Array.from(glucose.entries, (e) => e.id), ['lab:lab-g2', 'lab:lab-g1']);
  assert.equal(glucose.entries[0].statusCode, 'out');
  assert.equal(glucose.entries[0].abnormal, true);
  assert.equal(glucose.entries[1].statusCode, 'in');
  assert.equal(glucose.entries[0].valueText, '6.8 mmol/L');
  const sourceText = formatDigestSource(glucose.entries[0].source);
  assert.ok(sourceText.includes('ID lab-g2'));
  assert.ok(sourceText.includes('2026-03-09'));
  assert.ok(sourceText.includes('报告：示例生化 · 示例医院'));
  assert.ok(result.questions.some((q) => q.source.id === 'lab-g2' && q.text.includes('6.8 mmol/L')));

  const white = result.labs.find((g) => g.name === '示例白细胞');
  assert.equal(white.direction, 'indeterminate');
  assert.match(white.changeNote, /同一日期有多次记录/);
  assert.doesNotMatch(white.changeNote, /升高|降低/);

  const potassium = result.labs.find((g) => g.name === '示例钾');
  assert.equal(potassium.direction, 'indeterminate');
  assert.match(potassium.changeNote, /仅 1 条可比较的确定数值/);
  assert.doesNotMatch(potassium.changeNote, /升高|降低/);
  assert.equal(potassium.entries.find((e) => e.id === 'lab:lab-k1').valueText, '≤4 mmol/L');

  const creatinine = result.labs.find((g) => g.name === '示例肌酐');
  assert.equal(creatinine.entries[0].statusCode, 'unknown');
  assert.equal(creatinine.entries[0].needsCheck, true);
  assert.ok(creatinine.entries[0].detail.includes('参考范围与提示未记录，不能判断是否异常'));
  assert.ok(!creatinine.entries[0].detail.includes('正常'));
  assert.ok(result.questions.some((q) => q.source.id === 'lab-c1' && q.text.includes('核对参考范围')));

  const urineProtein = result.labs.find((g) => g.name === '示例尿蛋白');
  assert.equal(urineProtein.direction, 'single');
  assert.equal(urineProtein.entries[0].statusCode, 'blank');
  assert.ok(urineProtein.entries[0].detail.includes('结果栏为空'));
  assert.ok(urineProtein.entries[0].detail.includes('空白不等于无异常'));
  assert.ok(result.questions.some((q) => q.source.id === 'lab-u1' && q.text.includes('空白') && q.text.includes('核对原始报告')));

  const urineGlucose = result.labs.find((g) => g.name === '示例尿糖');
  assert.equal(urineGlucose.entries[0].statusCode, 'qualitative');
  assert.equal(urineGlucose.entries[0].abnormal, false);
  assert.equal(urineGlucose.entries[0].needsCheck, false);
  assert.ok(urineGlucose.entries[0].detail.includes('定性结果：阴性；报告标记正常（N）'));

  assert.equal(result.undated.labs, 2);
  assert.equal(result.labs.filter((g) => g.name === '示例指标').length, 2);
  assert.ok(result.labs.every((g) => g.name !== '示例未填日期' && g.name !== '示例旧值' && g.name !== '示例无效日期'));
  assert.ok(result.notes.some((n) => n.includes('检验 2 条')));
  assert.equal(labValueText(lab('x', '2026-03-01', '示例', { value: 0, unit: 'U', comparator: '=' })), '0 U');
});

test('medication start and end events stay separate and undated records never imply started or stopped in period', () => {
  const period = makeDigestPeriod(2026, 3, 'month');
  const med = (id, name, extra = {}) => ({
    id, name, dose: '示例剂量', frequency: '示例频次', route: '示例途径',
    startDate: '', endDate: '', purpose: '示例用途', status: 'active', note: '',
    visitId: '', createdAt: 1, infoDate: '', sourceRef: '示例来源', toVerify: '', ...extra,
  });
  const data = {
    medications: [
      med('m-start', '示例药A', { startDate: '2026-03-05' }),
      med('m-both', '示例药B', { startDate: '2026-03-02', endDate: '2026-03-20', status: 'stopped' }),
      med('m-span', '示例药C', { startDate: '2026-02-10', endDate: '2026-03-08', status: 'stopped' }),
      med('m-before', '示例药D', { startDate: '2026-02-01', endDate: '2026-02-20', status: 'stopped' }),
      med('m-undated', '示例药E', { status: 'active' }),
      med('m-stopped-noend', '示例药F', { startDate: '2026-03-01', status: 'stopped' }),
      med('m-stopped-undated', '示例药G', { status: 'stopped' }),
      med('m-info', '示例药H', { status: 'unknown', infoDate: '2026-03-18' }),
      med('m-endonly', '示例药I', { status: 'stopped', endDate: '2026-03-11' }),
      med('m-sameday', '示例药J', { startDate: '2026-03-07', endDate: '2026-03-07', status: 'stopped' }),
    ],
  };
  const result = buildDigest(data, period);
  const mine = (id) => result.medications.filter((e) => e.medId === id);
  const events = (id) => mine(id).map((e) => e.event).sort();

  assert.deepEqual(events('m-start'), ['start']);
  assert.equal(mine('m-start')[0].title, '开始记录用药：示例药A');
  assert.ok(mine('m-start')[0].detail.includes('结束日期未记录'));

  assert.deepEqual(events('m-both'), ['end', 'start']);
  assert.deepEqual(mine('m-both').map((e) => e.id).sort(), ['med:m-both:end', 'med:m-both:start']);
  assert.ok(mine('m-both').find((e) => e.event === 'start').detail.includes('开始日期落在本期'));
  assert.ok(mine('m-both').find((e) => e.event === 'end').detail.includes('不等同于实际停药'));

  assert.deepEqual(events('m-span'), ['end', 'span']);
  assert.ok(mine('m-span').find((e) => e.event === 'span').title.includes('本期开始前已在用药记录期内'));
  assert.ok(mine('m-span').find((e) => e.event === 'span').detail.includes('开始日期 2026-02-10 早于本期'));

  assert.equal(mine('m-before').length, 0);
  assert.deepEqual(events('m-undated'), ['undated']);
  assert.equal(mine('m-undated')[0].uncertain, true);
  assert.ok(mine('m-undated')[0].detail.includes('无法判断是否在本期开始或结束'));

  assert.deepEqual(events('m-stopped-noend'), ['start']);
  assert.ok(mine('m-stopped-noend')[0].detail.includes('状态记录为已停，但结束日期未记录'));
  assert.equal(mine('m-stopped-undated').length, 0);

  assert.deepEqual(events('m-info'), ['info']);
  assert.equal(mine('m-info')[0].uncertain, true);

  assert.deepEqual(events('m-endonly'), ['end']);
  assert.ok(mine('m-endonly')[0].detail.includes('开始日期未记录'));

  assert.deepEqual(events('m-sameday'), ['end', 'start']);
  assert.equal(mine('m-sameday').length, 2);
  for (const entry of mine('m-sameday')) {
    assert.ok(entry.detail.includes('开始日期与结束日期相同'));
  }

  assert.ok(result.questions.some((q) => q.source.id === 'm-start' && q.text.includes('开始记录用药')));
  assert.ok(result.questions.some((q) => q.source.id === 'm-both' && q.text.includes('开始记录用药')));
  assert.ok(result.questions.some((q) => q.source.id === 'm-both' && q.text.includes('记录结束用药')));
  assert.ok(result.questions.some((q) => q.source.id === 'm-info' && q.text.includes('起止日期未完整记录')));
  assert.ok(result.questions.some((q) => q.source.id === 'm-undated' && q.text.includes('起止日期未完整记录')));
  assert.ok(mine('m-start')[0].source.detail.includes('记录来源：示例来源'));
  assert.equal(medStatusLabel('active'), '在服');
  assert.equal(medStatusLabel('unknown'), '待确认');
  assert.equal(medStatusLabel(''), '未记录');
});

test('copy text, AI prompt and refs keep period, evidence and safety limits; empty data is explicit', () => {
  const period = makeDigestPeriod(2026, 3, 'month');
  const data = {
    symptoms: [{ id: 's1', date: '2026-03-10', part: '示例部位', severity: '轻度', trigger: '', note: '' }],
    visits: [{ id: 'v1', date: '2026-03-15', visitType: '复诊', hospital: '示例医院', department: '示例科', doctor: '', chief: '', diagnosis: '示例诊断', summary: '', note: '', reportId: '' }],
    labs: [
      lab('g1', '2026-03-02', '示例葡萄糖', { value: 5.0, unit: 'mmol/L', low: 3.5, high: 6.1 }),
      lab('g2', '2026-03-09', '示例葡萄糖', { value: 6.8, unit: 'mmol/L', low: 3.5, high: 6.1 }),
    ],
    medications: [
      { id: 'm1', name: '示例药A', dose: '示例剂量', frequency: '示例频次', route: '示例途径', startDate: '2026-03-05', endDate: '', purpose: '示例用途', status: 'active', note: '', visitId: '', createdAt: 1, infoDate: '', sourceRef: '', toVerify: '' },
      { id: 'm2', name: '示例药B', dose: '示例剂量', frequency: '示例频次', route: '示例途径', startDate: '2026-03-02', endDate: '2026-03-20', purpose: '示例用途', status: 'stopped', note: '', visitId: '', createdAt: 2, infoDate: '', sourceRef: '', toVerify: '' },
    ],
    todoItems: [{ id: 't1', text: '示例复诊待办', groupName: '示例分组', meta: '', flag: false, dueDate: '2026-03-20', followType: 'visit', visitId: '' }],
    done: {},
  };
  const result = buildDigest(data, period);
  const text = formatDigestText(result);

  assert.ok(text.includes('期间：2026年3月（月度）｜2026-03-01 至 2026-03-31'));
  assert.ok(text.includes('本摘要仅在本地按当前档案已记录内容汇总，不做医学判断'));
  assert.ok(text.includes('空白或未记录不等于正常或无异常'));
  assert.ok(text.includes('时间不确定时不推断升降') || text.includes('不判断升降'));
  assert.ok(text.includes('用药的开始日期与结束日期分列，不混同'));
  for (const heading of ['一、复诊问题清单', '二、近期症状', '三、就诊记录', '四、检验变化', '五、用药变化', '六、复诊提醒 / 待办']) {
    assert.ok(text.includes(heading), heading);
  }
  assert.ok(text.includes('来源：检验 · 示例葡萄糖 · 2026-03-09 · ID g2'));
  assert.ok(text.includes('依据：检验 · 示例葡萄糖 · 2026-03-09 · ID g2'));
  assert.ok(text.includes('开始记录用药：示例药B'));
  assert.ok(text.includes('结束记录用药：示例药B'));

  const refs = collectAiRefs(result);
  assert.equal(refs.length, 7);
  assert.deepEqual(
    Array.from(refs, (r) => `${r.kind}:${r.id}`).sort(),
    ['labs:g1', 'labs:g2', 'medications:m1', 'medications:m2', 'symptoms:s1', 'todoItems:t1', 'visits:v1'],
  );
  assert.equal(new Set(refs.map((r) => `${r.kind}:${r.id}`)).size, refs.length);
  assert.ok(refs.length <= AI_REF_LIMIT);

  const prompt = buildAiPrompt(result);
  assert.ok(prompt.includes('时间不确定时不推断升降'));
  assert.ok(prompt.includes('用药开始与结束不混同'));
  assert.ok(prompt.includes('空白或未记录不等于没有异常'));
  assert.ok(prompt.includes('仅供整理参考，请以原始报告和医生意见为准'));
  assert.ok(prompt.includes('2026年3月'));

  const counts = digestCounts(result);
  assert.deepEqual(
    [counts.questions, counts.symptoms, counts.visits, counts.labGroups, counts.labItems, counts.medications, counts.todos, counts.refs],
    [result.questions.length, 1, 1, 1, 2, 3, 1, refs.length],
  );

  assert.equal(resolveAiAvailability({ configured: false, model: 'demo-model' }).available, false);
  assert.match(resolveAiAvailability({ configured: false }).message, /未配置/);
  const ready = resolveAiAvailability({ configured: true, model: 'demo-model' });
  assert.equal(ready.available, true);
  assert.equal(ready.model, 'demo-model');
  assert.match(ready.message, /demo-model/);
  const fallback = resolveAiAvailability({ configured: true, model: '' }, { models: [{ id: 'demo-fallback' }] });
  assert.equal(fallback.available, true);
  assert.equal(fallback.model, 'demo-fallback');
  assert.equal(resolveAiAvailability({ configured: true, model: '' }, { models: [] }).available, false);
  assert.equal(resolveAiAvailability({ configured: true, model: '  ' }, null).available, false);
  assert.equal(resolveAiAvailability(null).available, false);

  const emptyPeriod = makeDigestPeriod(2026, 4, 'month');
  const empty = buildDigest({}, emptyPeriod);
  assert.equal(empty.questions.length, 0);
  assert.ok(empty.notes.some((n) => n.includes('所选期间内没有可汇总的已记录条目')));
  assert.ok(empty.notes.some((n) => n.includes('空白不代表没有症状、异常或用药')));
  const emptyText = formatDigestText(empty);
  assert.ok(emptyText.includes('本期未记录检验结果；未记录不等于没有异常'));
  assert.ok(emptyText.includes('本期未记录用药变化；未记录不等于没有用药'));
});

test('DigestPanel stays collapsed initially and chat can only be reached after explicit consent', () => {
  const panelPath = path.join(__dirname, '../src/features/assistant/DigestPanel.tsx');
  const source = fs.readFileSync(panelPath, 'utf8');

  assert.match(source, /export function DigestPanel\(\)/);
  assert.match(source, /useStore\(\)/);
  assert.match(source, /useState\(false\)/);
  assert.match(source, /hidden=\{!open\}/);
  assert.match(source, /不会自动外发/);
  assert.match(source, /我已知晓并同意/);
  assert.match(source, /确认发送并整理/);
  assert.match(source, /当前档案所选期间/);
  assert.match(source, /最多 \{AI_REF_LIMIT\} 条相关记录引用/);

  const chatCalls = source.match(/api\.ai\.chat\(/g) || [];
  assert.equal(chatCalls.length, 1);
  const openStart = source.indexOf('const openAiConfirm');
  const confirmStart = source.indexOf('const confirmAiSend');
  assert.ok(openStart >= 0 && confirmStart > openStart);
  const openBlock = source.slice(openStart, confirmStart);
  assert.ok(!openBlock.includes('api.ai.chat'));
  assert.match(openBlock, /api\.ai\.status/);
  const chatIdx = source.indexOf('api.ai.chat(');
  const guardIdx = source.indexOf("if (!digest || !aiConsent || aiStatus !== 'ready'");
  assert.ok(guardIdx >= 0 && guardIdx < chatIdx);
  const confirmBlock = source.slice(confirmStart);
  assert.ok(confirmBlock.indexOf('const confirmAiSend') < chatIdx);
  assert.match(source, /disabled=\{!aiConsent \|\| aiBusy\}/);
});
