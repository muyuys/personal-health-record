const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const ts = require('typescript');

require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  module._compile(outputText, filename);
};

const { buildUnifiedTimeline, extractTimelineFacetOptions } = require('../src/features/records/timelineModel.ts');
const {
  estimateRunOutDate,
  toggleMedCheckin,
  compareMedPlans,
  formatVisitMedList,
} = require('../src/features/meds/medLifecycle.ts');
const { isMedEventKind, medEventLabel } = require('../src/features/meds/medEvents.ts');

test('medEvents supports pause and resume lifecycle events', () => {
  assert.equal(isMedEventKind('pause'), true);
  assert.equal(isMedEventKind('resume'), true);
  assert.equal(medEventLabel('pause'), '暂停');
  assert.equal(medEventLabel('resume'), '恢复');
});

test('medLifecycle estimates run-out date, toggles checkins, compares plans, and formats visit med list', () => {
  const runout = estimateRunOutDate({ stockCount: 10, dailyUnits: 2, stockUpdatedAt: '2026-12-27' }, '2026-12-29');
  assert.equal(runout.remainingDays, 3);
  assert.equal(runout.runOutDate, '2027-01-01');
  assert.equal(runout.lowStock, true);

  const c1 = toggleMedCheckin({}, '2026-12-29', 'med-1');
  assert.deepEqual(c1['med-1'], ['2026-12-29']);
  const c2 = toggleMedCheckin(c1, '2026-12-29', 'med-1');
  assert.equal(c2['med-1']?.length ?? 0, 0);

  const meds = [
    { id: 'm1', name: '氨氯地平', dose: '5mg', frequency: '每日一次', route: '口服', status: 'active', startDate: '2026-01-01', purpose: '降压' },
    { id: 'm2', name: '阿托伐他汀', dose: '20mg', frequency: '每晚一次', route: '口服', status: 'stopped', startDate: '2025-01-01', endDate: '2025-12-01' },
  ];
  const plans = compareMedPlans(meds);
  assert.equal(plans.current.length, 1);
  assert.equal(plans.history.length, 1);

  const text = formatVisitMedList(meds, { m1: { spec: '5mg/片' } });
  assert.match(text, /氨氯地平/);
  assert.match(text, /5mg\/片/);
  assert.doesNotMatch(text, /阿托伐他汀/);
});

test('unified timeline groups by month, nests visit reports/labs, and filters by facets', () => {
  const snap = {
    visits: [
      { id: 'v1', date: '2026-12-26', visitType: '门诊', department: '心内科', hospital: '协和医院', diagnosis: '高血压复查', summary: '血压控制尚可', reportId: 'r1', reportIds: ['r1'] },
    ],
    reports: [
      { id: 'r1', date: '2026-12-26', title: '血生化', hospital: '协和医院' },
    ],
    labs: [
      { id: 'l1', reportId: 'r1', date: '2026-12-26', name: '尿酸', value: 450, unit: 'μmol/L', low: 208, high: 428, flag: 'H' },
    ],
    medications: [
      { id: 'm1', name: '氨氯地平', status: 'active', startDate: '2026-12-26', visitId: 'v1' },
    ],
    symptoms: [{ id: 's1', date: '2026-12-28', part: '头痛', note: '轻微' }],
    vitals: [],
    weights: [],
    sleepLogs: [],
    organizer: {},
  };
  const facets = extractTimelineFacetOptions(snap);
  assert.deepEqual(facets.hospitals, ['协和医院']);
  assert.deepEqual(facets.departments, ['心内科']);
  assert.deepEqual(facets.metricNames, ['尿酸']);

  const groups = buildUnifiedTimeline(snap, { includeDaily: true });
  assert.equal(groups.length, 1);
  assert.equal(groups[0].month, '2026-12');
  const visitNode = groups[0].nodes.find((n) => n.kind === 'visit');
  assert.ok(visitNode);
  assert.ok(visitNode.children.length >= 2);

  const filtered = buildUnifiedTimeline(snap, { hospital: '其他医院' });
  assert.equal(filtered.length, 0);
});
