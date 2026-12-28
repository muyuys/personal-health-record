const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

// 与现有前端测试一致：直接转译 TypeScript 模块，不启动服务、不访问数据库。
require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  module._compile(outputText, filename);
};

const {
  THEME_LINK_KINDS,
  buildThemeRecordIndex,
  cloneThemeLinks,
  customThemeMatches,
  emptyThemeLinks,
  makeCustomTheme,
  readCustomThemes,
  removeTheme,
  resolveThemeLinks,
  themeSearchHaystack,
  themeTimeline,
  unlinkThemeRecord,
  upsertTheme,
} = require('../src/features/themes/themesModel.ts');

function snapshot(overrides = {}) {
  return {
    visits: [],
    reports: [],
    labs: [],
    vitals: [],
    medications: [],
    todoItems: [],
    done: {},
    organizer: { themes: [] },
    snapshotVersion: 'rev-1',
    ...overrides,
  };
}

function sampleTheme(overrides = {}) {
  return {
    id: 'theme-demo-1',
    name: '虚构主题',
    summary: '用于测试的主题摘要',
    status: 'active',
    note: '我的备注',
    advice: '多喝水',
    nextPlan: '一个月后复诊',
    links: emptyThemeLinks(),
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

test('custom themes live only in the current snapshot organizer.themes and tolerate aliases', () => {
  const themes = readCustomThemes(snapshot({
    organizer: {
      themes: [
        sampleTheme({
          name: '  虚构主题  ',
          links: { visits: ['v1', 'v1', ''], reports: ['r1'] },
        }),
        {
          id: 'theme-legacy',
          title: '旧字段标题',
          head: '旧摘要',
          visitIds: ['v2'],
          links: { labs: ['l1', 'l1'] },
          refs: [{ kind: 'med', id: 'm1' }, { type: 'todo', id: 't1' }],
        },
        null,
        'broken',
      ],
      other: { keep: true },
    },
  }));
  assert.equal(themes.length, 2);
  assert.equal(themes[0].name, '虚构主题');
  assert.deepEqual(Array.from(themes[0].links.visits), ['v1']);
  assert.deepEqual(Array.from(themes[1].links.labs), ['l1']);
  assert.deepEqual(Array.from(themes[1].links.visits), ['v2']);
  assert.deepEqual(Array.from(themes[1].links.medications), ['m1']);
  assert.deepEqual(Array.from(themes[1].links.todos), ['t1']);
  assert.equal(themes[1].name, '旧字段标题');
  assert.equal(themes[1].summary, '旧摘要');

  assert.deepEqual(readCustomThemes(snapshot({ organizer: undefined })), []);
  assert.deepEqual(readCustomThemes(snapshot({ organizer: { themes: 'bad' } })), []);

  // 按成员隔离：每个成员快照只读取自己的 organizer.themes。
  const memberA = snapshot({ organizer: { themes: [sampleTheme({ id: 'a', name: '成员甲主题' })] } });
  const memberB = snapshot({ organizer: { themes: [sampleTheme({ id: 'b', name: '成员乙主题' })] } });
  assert.deepEqual(readCustomThemes(memberA).map((t) => t.name), ['成员甲主题']);
  assert.deepEqual(readCustomThemes(memberB).map((t) => t.name), ['成员乙主题']);
});

test('create, edit, delete only rewrite themes array and preserve links', () => {
  const visitIds = ['v1'];
  const input = {
    name: '  新主题  ',
    summary: '摘要',
    status: 'followup',
    note: '备注',
    advice: '建议',
    nextPlan: '安排',
    links: { visits: visitIds, reports: ['r1'], labs: [], vitals: [], medications: ['m1'], todos: ['t1'] },
  };
  const created = makeCustomTheme(input, undefined, 5000);
  assert.equal(created.name, '新主题');
  assert.equal(created.status, 'followup');
  assert.equal(created.createdAt, 5000);
  assert.equal(created.updatedAt, 5000);
  assert.notStrictEqual(created.links.visits, visitIds);
  assert.deepEqual(Array.from(created.links.visits), ['v1']);
  assert.deepEqual(Array.from(visitIds), ['v1']);

  const edited = makeCustomTheme({ ...input, name: '改名后' }, { id: created.id, createdAt: created.createdAt }, 9000);
  assert.equal(edited.id, created.id);
  assert.equal(edited.createdAt, 5000);
  assert.equal(edited.updatedAt, 9000);

  let themes = upsertTheme([created], edited);
  assert.equal(themes.length, 1);
  assert.equal(themes[0].name, '改名后');
  themes = upsertTheme(themes, makeCustomTheme({ name: '第二个' }, undefined, 10000));
  assert.equal(themes.length, 2);
  const other = themes[1];
  const afterDelete = removeTheme(themes, edited.id);
  assert.deepEqual(afterDelete.map((t) => t.id), [other.id]);
  assert.notStrictEqual(cloneThemeLinks(created.links), created.links);
});

test('linked records keep real IDs and duplicate titles remain distinguishable', () => {
  const index = buildThemeRecordIndex(snapshot({
    visits: [
      { id: 'v1', date: '2026-04-01', visitType: '门诊', department: '内科', hospital: '示例医院', doctor: '李医生', chief: '头晕', diagnosis: '虚构诊断', summary: '记录一', note: '医生建议一', reportId: '', createdAt: 10 },
      { id: 'v2', date: '2026-04-01', visitType: '门诊', department: '内科', hospital: '示例医院', doctor: '李医生', chief: '头晕', diagnosis: '虚构诊断', summary: '记录一', note: '医生建议一', reportId: '', createdAt: 9 },
    ],
    reports: [
      { id: 'r1', date: '2026-04-02', title: '虚构化验单', panel: '生化', specimen: '血清', hospital: '示例医院', note: '', createdAt: 20 },
      { id: 'r2', date: '2026-04-02', title: '虚构化验单', panel: '生化', specimen: '血清', hospital: '示例医院', note: '', createdAt: 19 },
    ],
    labs: [
      { id: 'l1', date: '2026-04-03', category: '生化', name: '虚构指标', value: 12, unit: 'mmol/L', low: 1, high: 10, qualitative: '', flag: 'H', source: '示例医院', note: '备注', reportId: 'r1' },
      { id: 'l2', date: '2026-04-03', category: '生化', name: '虚构指标', value: 12, unit: 'mmol/L', low: 1, high: 10, qualitative: '', flag: 'H', source: '示例医院', note: '备注', reportId: 'r1' },
    ],
    vitals: [
      { id: 'vt1', date: '2026-04-04', measuredTime: '08:00', systolic: 120, diastolic: 80, pulse: 70, temperature: 36.5, spo2: 98, glucose: 5.1, glucoseTag: 'fasting', note: '', createdAt: 30 },
      { id: 'vt2', date: '2026-04-04', measuredTime: '08:00', systolic: 120, diastolic: 80, pulse: 70, temperature: 36.5, spo2: 98, glucose: 5.1, glucoseTag: 'fasting', note: '', createdAt: 29 },
    ],
    medications: [
      { id: 'm1', name: '虚构药片', dose: '5mg', frequency: '每日一次', route: '口服', startDate: '2026-04-05', endDate: '', purpose: '示例用途', status: 'active', note: '', visitId: '', createdAt: 40, infoDate: '', sourceRef: '', toVerify: '' },
      { id: 'm2', name: '虚构药片', dose: '5mg', frequency: '每日一次', route: '口服', startDate: '2026-04-05', endDate: '', purpose: '示例用途', status: 'active', note: '', visitId: '', createdAt: 39, infoDate: '', sourceRef: '', toVerify: '' },
    ],
    todoItems: [
      { id: 't1', text: '复诊提醒', groupName: '我新增的待办', meta: '', flag: '', createdAt: 50, dueDate: '2026-05-01', followType: 'visit' },
      { id: 't2', text: '复诊提醒', groupName: '我新增的待办', meta: '', flag: '', createdAt: 49, dueDate: '2026-05-01', followType: 'visit' },
    ],
  }));

  for (const { key, label } of THEME_LINK_KINDS) {
    const items = index.byKind[key];
    assert.equal(items.length, 2, `${label} 应保留两条真实记录`);
    assert.equal(new Set(items.map((item) => item.id)).size, 2);
    assert.notEqual(items[0].label, items[1].label, `${label} 重复标题应可区分`);
    assert.match(`${items[0].label} ${items[1].label}`, /第 1\/2/);
    assert.match(`${items[0].label} ${items[1].label}`, /第 2\/2/);
  }
  assert.deepEqual(index.byKind.visits.map((item) => item.id).sort(), ['v1', 'v2']);
  assert.deepEqual(index.byKind.reports.map((item) => item.id).sort(), ['r1', 'r2']);
  assert.match(index.byKind.visits[0].lines.find((line) => line.label === '医嘱 / 备注').value, /医生建议一/);
  assert.match(index.byKind.labs[0].summary, /12 mmol\/L/);
  assert.match(index.byKind.vitals[0].summary, /120\/80 mmHg/);
});

test('theme timeline resolves real IDs, marks stale references and supports linked-content search', () => {
  const data = snapshot({
    visits: [
      { id: 'v1', date: '2026-04-01', visitType: '门诊', department: '内科', hospital: '示例医院', doctor: '李医生', chief: '头晕', diagnosis: '虚构诊断', summary: '检查记录内容', note: '低盐饮食', reportId: '', createdAt: 10 },
    ],
    reports: [
      { id: 'r1', date: '2026-04-02', title: '虚构化验单', panel: '生化', specimen: '血清', hospital: '示例医院', note: '报告备注内容', createdAt: 20 },
    ],
    labs: [
      { id: 'l1', date: '2026-04-03', category: '生化', name: '虚构指标', value: 12, unit: 'mmol/L', low: 1, high: 10, qualitative: '', flag: 'H', source: '示例医院', note: '化验备注内容', reportId: 'r1' },
    ],
    vitals: [
      { id: 'vt1', date: '2026-04-04', measuredTime: '08:00', systolic: 120, diastolic: 80, pulse: 70, temperature: 36.5, spo2: 98, glucose: 5.1, glucoseTag: 'fasting', note: '体征备注内容', createdAt: 30 },
    ],
    medications: [
      { id: 'm1', name: '虚构药片', dose: '5mg', frequency: '每日一次', route: '口服', startDate: '2026-04-05', endDate: '', purpose: '示例用途', status: 'active', note: '用药备注内容', visitId: '', createdAt: 40, infoDate: '', sourceRef: '', toVerify: '' },
    ],
    todoItems: [
      { id: 't1', text: '半年后复查', groupName: '复诊安排', meta: '示例科室', flag: '', createdAt: 50, dueDate: '2026-10-01', followType: 'visit' },
    ],
  });
  const index = buildThemeRecordIndex(data);
  const theme = sampleTheme({
    links: {
      visits: ['v1', 'v-missing'],
      reports: ['r1'],
      labs: ['l1'],
      vitals: ['vt1'],
      medications: ['m1'],
      todos: ['t1'],
    },
  });
  const resolved = resolveThemeLinks(theme, index);
  assert.equal(resolved.visits[0].missing, false);
  assert.equal(resolved.visits[0].record.id, 'v1');
  assert.equal(resolved.visits[1].missing, true);
  assert.equal(resolved.visits[1].record, undefined);
  assert.equal(resolved.reports[0].record.id, 'r1');

  const timeline = themeTimeline(theme, index);
  assert.equal(timeline.length, 7);
  assert.deepEqual(timeline.map((item) => item.id), ['t1', 'm1', 'vt1', 'l1', 'r1', 'v1', 'v-missing']);
  assert.equal(timeline.at(-1).missing, true);

  assert.equal(customThemeMatches(theme, index, '低盐饮食'), true);
  assert.equal(customThemeMatches(theme, index, '化验备注内容'), true);
  assert.equal(customThemeMatches(theme, index, '半年后复查'), true);
  assert.equal(customThemeMatches(theme, index, 'v-missing'), true);
  assert.equal(customThemeMatches(theme, index, '不存在的关键词'), false);
  assert.match(themeSearchHaystack(theme, index), /失效引用/);
  assert.deepEqual(Array.from(theme.links.visits), ['v1', 'v-missing']);

  const unlinked = unlinkThemeRecord([theme], theme.id, 'visits', 'v-missing', 9999);
  assert.deepEqual(Array.from(unlinked[0].links.visits), ['v1']);
  assert.equal(unlinked[0].updatedAt, 9999);
  assert.equal(themeTimeline(unlinked[0], index).length, 6);
  assert.equal(data.visits.length, 1);
  assert.equal(data.reports.length, 1);
  assert.equal(data.labs.length, 1);
  assert.equal(data.vitals.length, 1);
  assert.equal(data.medications.length, 1);
  assert.equal(data.todoItems.length, 1);
});

test('themes view uses organizer patch contract and never stores custom themes in localStorage', () => {
  const dir = path.join(__dirname, '..', 'src', 'features', 'themes');
  const view = fs.readFileSync(path.join(dir, 'ThemesView.tsx'), 'utf8');
  const model = fs.readFileSync(path.join(dir, 'themesModel.ts'), 'utf8');
  assert.match(view, /putOrganizer\(\{\s*themes:/);
  assert.match(view, /data\?\.snapshotVersion/);
  assert.match(view, /client\.putOrganizer\(patch, version\)/);
  assert.match(view, /不会删除任何原始档案记录/);
  assert.doesNotMatch(view + model, /localStorage/);
});
