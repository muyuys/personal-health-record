const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  module._compile(outputText, filename);
};

const searchEngine = require('../src/features/common/globalSearchEngine.ts');

test('全局搜索组合筛选：支持按医院、日期、异常指标、未关联报告及统一在服药品筛选', () => {
  const snap = {
    visits: [
      { id: 'v1', date: '2025-05-10', hospital: '仁济医院', department: '心内科', reportIds: ['r1'] },
      { id: 'v2', date: '2026-08-12', hospital: '协和医院', department: '内分泌科', reportIds: [] },
    ],
    reports: [
      { id: 'r1', date: '2025-05-10', title: '血常规报告', hospital: '仁济医院', panel: '血常规' },
      { id: 'r2', date: '2026-09-01', title: '年度体检生化', hospital: '协和医院', panel: '生化' },
    ],
    labs: [
      { id: 'l1', date: '2026-09-01', name: '空腹血糖', value: 7.4, unit: 'mmol/L', high: 6.1, flag: 'H', reportId: 'r2' },
      { id: 'l2', date: '2026-09-01', name: '白细胞', value: 5.5, unit: '10^9/L', low: 3.5, high: 9.5, flag: 'N', reportId: 'r2' },
    ],
    medications: [
      { id: 'm1', name: '降压药A', status: 'active', startDate: '2026-01-01' },
      { id: 'm2', name: '降糖药B', status: 'active', startDate: '2026-02-01' },
    ],
    organizer: {
      medEvents: [{ id: 'e1', medId: 'm1', kind: 'pause', date: '2026-06-01' }],
    },
  };

  // 1. 2025 年血常规报告
  const r2025 = searchEngine.runGlobalSearch(snap, [], {
    ...searchEngine.DEFAULT_SEARCH_FILTER,
    module: 'reports',
    keyword: '血常规',
    dateFrom: '2025-01-01',
    dateTo: '2025-12-31',
  });
  assert.deepEqual(r2025.reports.map((r) => r.id), ['r1']);

  // 2. 未关联就诊的报告
  const unlinked = searchEngine.runGlobalSearch(snap, [], {
    ...searchEngine.DEFAULT_SEARCH_FILTER,
    module: 'reports',
    unlinkedReportsOnly: true,
  });
  assert.deepEqual(unlinked.reports.map((r) => r.id), ['r2']);

  // 3. 仅异常检验指标
  const abnormal = searchEngine.runGlobalSearch(snap, [], {
    ...searchEngine.DEFAULT_SEARCH_FILTER,
    module: 'labs',
    abnormalOnly: true,
  });
  assert.deepEqual(abnormal.labs.map((l) => l.id), ['l1']);

  // 4. 当前在服药品（排除已暂停的 m1）
  const activeMeds = searchEngine.runGlobalSearch(snap, [], {
    ...searchEngine.DEFAULT_SEARCH_FILTER,
    module: 'meds',
    activeMedsOnly: true,
  });
  assert.deepEqual(activeMeds.meds.map((m) => m.id), ['m2']);

  // 5. 关键词安全高亮与会话历史
  const parts = searchEngine.highlightParts('2025年血常规报告', '血常规');
  assert.deepEqual(parts, [
    { text: '2025年', hit: false },
    { text: '血常规', hit: true },
    { text: '报告', hit: false },
  ]);
  const hist = searchEngine.pushSearchHistory('default', '血常规');
  assert.deepEqual(hist, ['血常规']);
});
