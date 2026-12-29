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

const { analyzeLabSeries, collectOverlayEvents } = require('../src/features/metrics/labAnalytics.ts');
const { buildAnnualCompareMatrix } = require('../src/features/metrics/annualCompare.ts');

test('analyzeLabSeries computes deltas, consecutive abnormals, recoveries, and hospital ranges without mixing units', () => {
  const reports = [
    { id: 'r1', date: '2024-05-01', title: '2024体检', hospital: '甲医院', specimen: '血清' },
    { id: 'r2', date: '2025-05-01', title: '2025体检', hospital: '甲医院', specimen: '血清' },
    { id: 'r3', date: '2026-01-01', title: '复查', hospital: '乙医院', specimen: '血清' },
    { id: 'r4', date: '2026-06-01', title: '2026体检', hospital: '乙医院', specimen: '血清' },
  ];
  const labs = [
    { id: 'l1', reportId: 'r1', date: '2024-05-01', name: '尿酸', value: 450, unit: 'μmol/L', low: 208, high: 428, flag: 'H' },
    { id: 'l2', reportId: 'r2', date: '2025-05-01', name: '尿酸', value: 390, unit: 'μmol/L', low: 208, high: 428, flag: '' },
    { id: 'l3', reportId: 'r3', date: '2026-01-01', name: '尿酸', value: 460, unit: 'μmol/L', low: 200, high: 420, flag: 'H' },
    { id: 'l4', reportId: 'r4', date: '2026-06-01', name: '尿酸', value: 480, unit: 'μmol/L', low: 200, high: 420, flag: 'H' },
    { id: 'l5', reportId: 'r4', date: '2026-06-01', name: '尿酸', value: 8.1, unit: 'mg/dL', low: 3.4, high: 7.0, flag: 'H' },
  ];

  const series = analyzeLabSeries(labs, reports, '尿酸');
  assert.equal(series.length, 2); // separate unit groups!
  const umol = series.find((s) => s.unit === 'μmol/L');
  assert.ok(umol);
  assert.equal(umol.count, 4);
  assert.equal(umol.latest.value, 480);
  assert.equal(umol.previous.value, 460);
  assert.equal(umol.first.value, 450);
  assert.equal(umol.vsPrevious.delta, 20);
  assert.equal(umol.vsFirst.delta, 30);
  assert.equal(umol.consecutiveAbnormal.count, 2);
  assert.equal(umol.consecutiveAbnormal.sinceDate, '2026-01-01');
  assert.equal(umol.recoveryEvents.length, 1);
  assert.equal(umol.recoveryEvents[0].recoveredDate, '2025-05-01');
  assert.equal(umol.referenceRanges.length, 2);
});

test('collectOverlayEvents aggregates visits and med adjustments inside date range', () => {
  const visits = [
    { id: 'v1', date: '2025-06-01', hospital: '甲医院', department: '风湿科', diagnosis: '高尿酸' },
    { id: 'v2', date: '2023-01-01', hospital: '旧医院', department: '内科', diagnosis: '早年' },
  ];
  const meds = [
    { id: 'm1', name: '非布司他', startDate: '2025-06-02', status: 'active' },
  ];
  const events = collectOverlayEvents(visits, meds, [], '2024-01-01', '2026-12-31');
  assert.equal(events.length, 2);
  assert.equal(events[0].date, '2025-06-01');
  assert.equal(events[1].date, '2025-06-02');
});

test('buildAnnualCompareMatrix aligns multi-year reports by name+unit+specimen and computes trend', () => {
  const reports = [
    { id: 'r2024', date: '2024-10-01', title: '2024体检', hospital: '甲医院', specimen: '血清' },
    { id: 'r2025', date: '2025-10-01', title: '2025体检', hospital: '甲医院', specimen: '血清' },
    { id: 'r2026', date: '2026-10-01', title: '2026体检', hospital: '甲医院', specimen: '血清' },
  ];
  const labs = [
    { id: 'a1', reportId: 'r2024', date: '2024-10-01', name: '空腹血糖', value: 5.2, unit: 'mmol/L', low: 3.9, high: 6.1, flag: '' },
    { id: 'a2', reportId: 'r2025', date: '2025-10-01', name: '空腹血糖', value: 5.6, unit: 'mmol/L', low: 3.9, high: 6.1, flag: '' },
    { id: 'a3', reportId: 'r2026', date: '2026-10-01', name: '空腹血糖', value: 5.8, unit: 'mmol/L', low: 3.9, high: 6.1, flag: '' },
    { id: 'b1', reportId: 'r2024', date: '2024-10-01', name: 'LDL-C', value: 3.2, unit: 'mmol/L', low: 0, high: 3.4, flag: '' },
    { id: 'b3', reportId: 'r2026', date: '2026-10-01', name: 'LDL-C', value: 3.21, unit: 'mmol/L', low: 0, high: 3.4, flag: '' },
  ];

  const matrix = buildAnnualCompareMatrix(['r2026', 'r2024', 'r2025'], reports, labs);
  assert.deepEqual(matrix.columns.map((c) => c.year), ['2024', '2025', '2026']);
  const glu = matrix.rows.find((r) => r.name === '空腹血糖');
  assert.equal(glu.trend, 'up');
  const ldl = matrix.rows.find((r) => r.name === 'LDL-C');
  assert.equal(ldl.trend, 'stable');
  assert.equal(ldl.cells['r2025'], null);
});
