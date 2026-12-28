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
  buildPrep,
  isAbnormalLab,
  resolveRecentWindow,
  shiftISODate,
  visitLinkedReportIds,
} = require('../src/features/summary/prep.ts');

const visit = {
  id: 'visit-1',
  date: '2026-06-15',
  visitType: '门诊',
  department: '示例科',
  hospital: '示例医院',
  doctor: '示例医生',
  chief: '示例主诉',
  diagnosis: '示例诊断',
  summary: '示例记录',
  note: '',
  reportId: 'rep-v',
  reportIds: ['rep-v', 'rep-old'],
  createdAt: 1,
};

const lab = (id, date, reportId, name, value, high, extra = {}) => ({
  id, date, reportId, name, value, low: null, high, unit: 'U/L', qualitative: '', flag: '', category: '示例分类',
  source: '', note: '', ...extra,
});

const med = (id, name, status, extra = {}) => ({
  id, name, dose: '1 片', frequency: '每日一次', route: '口服', startDate: '', endDate: '', purpose: '示例用途',
  status, note: '', visitId: '', createdAt: 1, infoDate: '', sourceRef: '', toVerify: '', ...extra,
});

function sampleData() {
  return {
    visits: [visit, { ...visit, id: 'visit-2', date: '2026-04-10', reportId: '', reportIds: [] }],
    reports: [
      { id: 'rep-v', date: '2025-12-01', title: '示例旧报告', hospital: '示例医院', specimen: '血清', panel: '', note: '', createdAt: 1 },
      { id: 'rep-r', date: '2026-06-01', title: '示例近期报告', hospital: '示例医院', specimen: '全血', panel: '', note: '', createdAt: 2 },
      { id: 'rep-old', date: '2025-10-01', title: '示例更旧报告', hospital: '示例医院', specimen: '尿液', panel: '', note: '', createdAt: 3 },
      { id: 'rep-other', date: '2026-01-01', title: '示例无关报告', hospital: '示例医院', specimen: '全血', panel: '', note: '', createdAt: 4 },
    ],
    labs: [
      lab('linked-old', '2025-12-01', 'rep-v', '示例关联旧检验', 1, 5),
      lab('recent-abn', '2026-06-01', 'rep-r', '示例近期异常', 9, 5, { flag: 'H' }),
      lab('recent-ok', '2026-05-20', 'rep-r', '示例近期正常', 2, 5),
      lab('old-unlinked', '2026-01-01', 'rep-other', '示例时段外检验', 3, 5),
      lab('after-visit', '2026-06-16', 'rep-other', '示例就诊后检验', 3, 5),
      lab('linked-other', '2025-10-01', 'rep-old', '示例多关联报告检验', 1, 5),
    ],
    medications: [
      med('m-active', '示例在服药', 'active'),
      med('m-visit-stop', '示例本次已停药', 'stopped', { visitId: 'visit-1', startDate: '2026-01-01', endDate: '2026-06-10' }),
      med('m-recent-stop', '示例近期已停药', 'stopped', { startDate: '2026-05-01', endDate: '2026-05-30' }),
      med('m-old-stop', '示例很久前停药', 'stopped', { startDate: '2024-01-01', endDate: '2024-02-01' }),
      med('m-unknown', '示例待确认药', 'unknown', { startDate: '2025-01-01', endDate: '2025-02-01' }),
    ],
    symptoms: [
      { id: 's1', date: '2026-06-10', part: '示例部位甲', severity: 'moderate', trigger: '示例诱因', note: '示例备注', createdAt: 1 },
      { id: 's2', date: '2026-01-01', part: '示例部位乙', severity: 'mild', trigger: '', note: '', createdAt: 2 },
    ],
    allergies: [
      { id: 'a1', name: '示例过敏原', category: '药物', severity: 'high', reaction: '示例皮疹', note: '示例备注', createdAt: 1 },
    ],
    todoItems: [
      { id: 't1', text: '示例复诊事项', groupName: '就诊 2026-06-15', meta: '', flag: true, createdAt: 1, dueDate: '2026-07-01', followType: 'visit', visitId: 'visit-1' },
      { id: 't2', text: '示例已完成事项', groupName: '', meta: '', flag: false, createdAt: 2, dueDate: '', followType: 'other', visitId: 'visit-1' },
    ],
    done: { t2: true },
    organizer: {
      medEvents: [
        { id: 'e1', medId: 'm-active', date: '2026-06-12', kind: 'reaction', dose: '1 片', note: '示例不良反应' },
        { id: 'e2', medId: 'm-active', date: '2026-06-13', kind: 'adjust', dose: '半片', note: '示例调量不是不良反应' },
        { id: 'e3', medId: 'm-active', date: '2026-01-01', kind: 'reaction', dose: '1 片', note: '示例时段外反应' },
      ],
    },
  };
}

test('date helpers and visit report ids are stable and inclusive', () => {
  assert.equal(shiftISODate('2026-03-01', -1), '2026-02-28');
  assert.deepEqual(resolveRecentWindow('2026-06-15', 30), { from: '2026-05-17', to: '2026-06-15' });
  assert.deepEqual(visitLinkedReportIds(visit), ['rep-v', 'rep-old']);
  assert.equal(isAbnormalLab(lab('x', '2026-06-01', '', '示例', 6, 5)), true);
  assert.equal(isAbnormalLab(lab('y', '2026-06-01', '', '示例', 5, 5)), false);
});

test('visit prep keeps linked reports, adds recent real labs, marks abnormal and separates meds', () => {
  const data = sampleData();
  const before = structuredClone(data);
  const prep = buildPrep(data, { mode: 'visit', visit }, 30, '2026-06-20');
  assert.ok(prep);
  assert.deepEqual(data, before, '准备整理不能修改原始档案数据');
  assert.deepEqual([prep.windowFrom, prep.windowTo], ['2026-05-17', '2026-06-15']);
  assert.deepEqual(Array.from(prep.labs, (r) => r.id), ['recent-abn', 'recent-ok', 'linked-old', 'linked-other']);
  assert.equal(prep.abnormalLabs.length, 1);
  assert.equal(prep.abnormalLabs[0].id, 'recent-abn');
  assert.deepEqual(Array.from(prep.currentMeds, (m) => m.id), ['m-active']);
  assert.deepEqual(Array.from(prep.historyMeds, (m) => m.id), ['m-visit-stop', 'm-recent-stop']);
  assert.deepEqual(Array.from(prep.symptoms, (s) => s.id), ['s1']);
  assert.deepEqual(Array.from(prep.reactions, (r) => [r.medName, r.dose, r.note]), [['示例在服药', '1 片', '示例不良反应']]);
  assert.deepEqual(Array.from(prep.todos, (t) => t.id), ['t1']);
  assert.equal(prep.allergies[0].name, '示例过敏原');
  assert.deepEqual(prep.reports.map((r) => [r.id, r.linked, r.recent]), [
    ['rep-r', false, true],
    ['rep-v', true, false],
    ['rep-old', true, false],
  ]);
  assert.ok(prep.reports.find((r) => r.id === 'rep-v').label.includes('示例旧报告'));
  assert.ok(prep.reports.find((r) => r.id === 'rep-r').relation.includes('近期检查'));
  const questionText = prep.suggestedQuestions.map((q) => q.text).join('\n');
  assert.match(questionText, /示例近期异常/);
  assert.match(questionText, /示例过敏原/);
  assert.match(questionText, /示例不良反应/);
  assert.match(questionText, /示例在服药/);
  assert.match(questionText, /示例部位甲/);
  assert.match(questionText, /示例复诊事项/);
});

test('range prep uses explicit bounds and current/history med rules', () => {
  const prep = buildPrep(sampleData(), { mode: 'range', from: '2026-05-01', to: '2026-05-31' }, 30, '2026-06-20');
  assert.ok(prep);
  assert.deepEqual(Array.from(prep.visits, (v) => v.id), []);
  assert.deepEqual(Array.from(prep.labs, (r) => r.id), ['recent-ok']);
  assert.deepEqual(Array.from(prep.currentMeds, (m) => m.id), ['m-active']);
  assert.deepEqual(Array.from(prep.historyMeds, (m) => m.id), ['m-visit-stop', 'm-recent-stop']);
  assert.deepEqual(prep.symptoms, []);
  assert.deepEqual(prep.reactions, []);
  assert.equal(prep.mode, 'range');
});

test('future visit uses today as recent window anchor and ignores non-reaction events', () => {
  const future = { ...visit, id: 'visit-future', date: '2026-07-01', reportId: '', reportIds: [] };
  const prep = buildPrep(sampleData(), { mode: 'visit', visit: future }, 14, '2026-06-20');
  assert.ok(prep);
  assert.deepEqual([prep.windowFrom, prep.windowTo], ['2026-06-07', '2026-06-20']);
  assert.deepEqual(Array.from(prep.reactions, (r) => r.id), ['e1']);
  assert.equal(buildPrep(sampleData(), { mode: 'none' }, 30, '2026-06-20'), null);
});

test('active med with a past stop date is marked for verification instead of being asserted as current', () => {
  const data = sampleData();
  data.medications.push(
    med('m-conflict', '示例矛盾药', 'active', { startDate: '2026-12-01', endDate: '2026-12-15' }),
  );
  const prep = buildPrep(data, { mode: 'range', from: '2026-05-01', to: '2026-05-31' }, 30, '2026-12-28');
  assert.ok(prep);
  assert.ok(!prep.currentMeds.some((m) => m.id === 'm-conflict'));
  const history = prep.historyMeds.find((m) => m.id === 'm-conflict');
  assert.ok(history, 'conflicting med stays visible in history for verification');
  assert.match(prep.medConflicts['m-conflict'], /停止日期 2026-12-15/);
  const text = prep.suggestedQuestions.map((q) => q.text).join('\n');
  assert.doesNotMatch(text, /目前在服[^\n]*示例矛盾药/);
  assert.match(text, /示例矛盾药/);
  assert.match(text, /目前实际是否仍在服用/);
});

test('summary print is guarded by preview freshness including Ctrl+P and hand-written questions persist', () => {
  const view = fs.readFileSync(path.join(__dirname, '../src/features/summary/SummaryView.tsx'), 'utf8');
  const modal = fs.readFileSync(path.join(__dirname, '../src/features/meds/MedModal.tsx'), 'utf8');
  assert.match(view, /预览已过期/);
  assert.match(view, /disabled=\{!canPrint\}/);
  assert.match(view, /e\.key\.toLowerCase\(\) !== 'p'/);
  assert.match(view, /beforeprint/);
  assert.match(view, /customQuestions/);
  assert.doesNotMatch(view, /setQuestions\(null\)/);
  assert.match(modal, /medStatusConflict/);
  assert.match(modal, /window\.confirm/);
  assert.match(modal, /visitDisplayLabels/);
});
