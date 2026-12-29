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

const { findDuplicateLabGroups, buildUnitFixPlan } = require('../src/features/settings/qualityFixer.ts');
const { buildAnnualCompareMatrix } = require('../src/features/metrics/annualCompare.ts');
const { compareMedPlans, formatVisitMedList } = require('../src/features/meds/medLifecycle.ts');
const { importedLab, mergeReportLabsWithStrategy } = require('../src/features/metrics/labImport.ts');
const { buildPrep } = require('../src/features/summary/prep.ts');

test('P0: buildUnitFixPlan blocks non-equivalent unit rename (mg/L -> g/L) and allows equivalent spelling (umol/L -> μmol/L)', () => {
  const labs = [
    { id: 'l1', reportId: 'r1', date: '2026-12-20', name: 'CRP', value: 10, unit: 'mg/L' },
    { id: 'l2', reportId: 'r1', date: '2026-12-20', name: '尿酸', value: 420, unit: 'umol/L' },
  ];
  const blocked = buildUnitFixPlan(labs, 'mg/L', 'g/L');
  assert.ok(blocked.blockedReason);
  assert.equal(blocked.changes.length, 0);
  assert.equal(blocked.next[0].unit, 'mg/L');

  const allowed = buildUnitFixPlan(labs, 'umol/L', 'μmol/L');
  assert.equal(allowed.blockedReason, undefined);
  assert.equal(allowed.changes.length, 1);
  assert.equal(allowed.next[1].unit, 'μmol/L');
});

test('P0: findDuplicateLabGroups never misclassifies different observedAt, different specimen, or unlinked retests', () => {
  const labs = [
    // Different observedAt -> real retest, NOT duplicate
    { id: 'a1', reportId: 'r1', date: '2026-12-20', observedAt: '2026-12-20 08:00', specimen: '血清', name: '血糖', value: 5.6, qualitative: '', unit: 'mmol/L' },
    { id: 'a2', reportId: 'r1', date: '2026-12-20', observedAt: '2026-12-20 14:00', specimen: '血清', name: '血糖', value: 5.6, qualitative: '', unit: 'mmol/L' },
    // Different specimen -> real different test, NOT duplicate
    { id: 'b1', reportId: 'r1', date: '2026-12-20', observedAt: '2026-12-20', specimen: '血清', name: '蛋白', value: 1.0, qualitative: '', unit: 'g/L' },
    { id: 'b2', reportId: 'r1', date: '2026-12-20', observedAt: '2026-12-20', specimen: '尿液', name: '蛋白', value: 1.0, qualitative: '', unit: 'g/L' },
    // Unlinked labs -> never auto-grouped
    { id: 'u1', reportId: '', date: '2026-12-20', observedAt: '2026-12-20', name: '尿酸', value: 400, qualitative: '', unit: 'μmol/L' },
    { id: 'u2', reportId: '', date: '2026-12-20', observedAt: '2026-12-20', name: '尿酸', value: 400, qualitative: '', unit: 'μmol/L' },
    // True exact duplicate inside same report
    { id: 'd1', reportId: 'r1', date: '2026-12-20', observedAt: '2026-12-20', specimen: '血清', name: '肌酐', value: 80, qualitative: '', unit: 'μmol/L' },
    { id: 'd2', reportId: 'r1', date: '2026-12-20', observedAt: '2026-12-20', specimen: '血清', name: '肌酐', value: 80, qualitative: '', unit: 'μmol/L' },
  ];
  const groups = findDuplicateLabGroups(labs);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].keep.id, 'd1');
  assert.equal(groups[0].duplicates[0].id, 'd2');
});

test('P1: buildAnnualCompareMatrix retains all retest readings within the same report', () => {
  const reports = [
    { id: 'r1', date: '2026-05-01', title: '2026复查', hospital: '协和', specimen: '血清' },
    { id: 'r2', date: '2026-11-01', title: '2026体检', hospital: '协和', specimen: '血清' },
  ];
  const labs = [
    { id: 'l1', reportId: 'r1', date: '2026-05-01', observedAt: '2026-05-01 08:00', name: '血糖', value: 5.2, unit: 'mmol/L', low: 3.9, high: 6.1, flag: '' },
    { id: 'l2', reportId: 'r1', date: '2026-05-01', observedAt: '2026-05-01 10:00', name: '血糖', value: 7.4, unit: 'mmol/L', low: 3.9, high: 6.1, flag: 'H' },
    { id: 'l3', reportId: 'r2', date: '2026-11-01', observedAt: '2026-11-01 08:00', name: '血糖', value: 5.5, unit: 'mmol/L', low: 3.9, high: 6.1, flag: '' },
  ];
  const matrix = buildAnnualCompareMatrix(['r1', 'r2'], reports, labs);
  const cell = matrix.rows[0].cells['r1'];
  assert.ok(cell.retests);
  assert.equal(cell.retests.length, 2);
  assert.deepEqual(cell.retests.map((x) => x.value), [5.2, 7.4]);
});

test('P1: compareMedPlans and formatVisitMedList reflect pause and resume lifecycle events', () => {
  const meds = [
    { id: 'm1', name: '氨氯地平', dose: '5mg', frequency: '每日一次', route: '口服', status: 'active' },
    { id: 'm2', name: '阿司匹林', dose: '100mg', frequency: '每日一次', route: '口服', status: 'active' },
  ];
  const eventsPaused = [
    { id: 'e1', medId: 'm1', date: '2026-12-20', kind: 'pause', dose: '', note: '术前暂停' },
  ];
  const p1 = compareMedPlans(meds, eventsPaused);
  assert.equal(p1.current.length, 1);
  assert.equal(p1.current[0].id, 'm2');
  assert.equal(p1.paused.length, 1);
  assert.equal(p1.paused[0].id, 'm1');
  const list1 = formatVisitMedList(meds, {}, eventsPaused);
  assert.doesNotMatch(list1, /氨氯地平/);
  assert.match(list1, /阿司匹林/);

  const eventsResumed = [
    ...eventsPaused,
    { id: 'e2', medId: 'm1', date: '2026-12-28', kind: 'resume', dose: '5mg', note: '术后恢复' },
  ];
  const p2 = compareMedPlans(meds, eventsResumed);
  assert.equal(p2.current.length, 2);
  assert.equal(p2.paused.length, 0);
});

test('P0: mergeReportLabsWithStrategy records addedIds and updatedOriginals for lossless undo', () => {
  const existing = [
    importedLab({ date: '2026-12-20', category: '血常规', name: '检验A', value: 1, qualitative: '', unit: 'mmol/L', low: null, high: null, flag: '' }, 'lab-A', 'rep-1', ''),
  ];
  const incoming = [
    importedLab({ date: '2026-12-20', category: '血常规', name: '检验A', value: 2, qualitative: '', unit: 'mmol/L', low: null, high: null, flag: '', batchId: 'batch-2' }, 'tmp-A', 'rep-1', ''),
    importedLab({ date: '2026-12-20', category: '血常规', name: '检验B', value: 1, qualitative: '', unit: 'mmol/L', low: null, high: null, flag: '', batchId: 'batch-2' }, 'lab-B', 'rep-1', ''),
  ];
  const res = mergeReportLabsWithStrategy(existing, incoming, 'update_conflicts');
  assert.deepEqual(res.addedIds, ['lab-B']);
  assert.equal(res.updatedOriginals.length, 1);
  assert.equal(res.updatedOriginals[0].id, 'lab-A');
  assert.equal(res.updatedOriginals[0].value, 1);
});

test('P1: buildVisitPrep excludes paused active medications consistently with MedManagementPanel', () => {
  const baseData = {
    visits: [{ id: 'v1', date: '2026-12-29', hospital: '协和', department: '心内科', diagnosis: '复查' }],
    reports: [],
    labs: [],
    symptoms: [],
    allergies: [],
    todoItems: [],
    done: {},
    medications: [
      { id: 'm1', name: '氨氯地平', dose: '5mg', frequency: '每日一次', route: '口服', status: 'active', startDate: '2026-01-01', endDate: '' },
    ],
    organizer: {
      medEvents: [
        { id: 'e1', medId: 'm1', date: '2026-12-20', kind: 'pause', dose: '', note: '暂停' },
      ],
    },
  };
  const prepPaused = buildPrep(baseData, { kind: 'visit', visitId: 'v1', todayISO: '2026-12-29' });
  assert.equal(prepPaused.currentMeds.length, 0);
  assert.equal(prepPaused.historyMeds.some((m) => m.id === 'm1'), true);

  const prepResumed = buildPrep({
    ...baseData,
    organizer: {
      medEvents: [
        ...baseData.organizer.medEvents,
        { id: 'e2', medId: 'm1', date: '2026-12-28', kind: 'resume', dose: '5mg', note: '恢复' },
      ],
    },
  }, { kind: 'visit', visitId: 'v1', todayISO: '2026-12-29' });
  assert.equal(prepResumed.currentMeds.length, 1);
  assert.equal(prepResumed.currentMeds[0].id, 'm1');
});
