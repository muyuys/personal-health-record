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

const {
  inferInboxMetaFromFileName,
  detectInboxDuplicate,
  suggestVisitForInbox,
} = require('../src/features/reports/inboxModel.ts');

const {
  findMissingReportFields,
  findUnlinkedReports,
  findDuplicateLabGroups,
  buildUnitFixPlan,
  applyReportMetaPatch,
} = require('../src/features/settings/qualityFixer.ts');

test('inboxModel infers metadata from filename, detects duplicates, and suggests matching visit', () => {
  const meta = inferInboxMetaFromFileName('2026-12-20_协和血常规报告.pdf');
  assert.equal(meta.date, '2026-12-20');
  assert.equal(meta.type, '血常规');

  const dup = detectInboxDuplicate('fp-123', [
    { id: 'inb-1', fileName: 'a.jpg', fingerprint: 'fp-123', status: 'unarchived', createdAt: 1 },
  ], []);
  assert.equal(dup?.kind, 'inbox');

  const visits = [
    { id: 'v1', date: '2026-12-18', hospital: '协和医院' },
    { id: 'v2', date: '2026-11-01', hospital: '其他医院' },
  ];
  const suggested = suggestVisitForInbox({ detectedDate: '2026-12-20', detectedHospital: '协和医院' }, visits);
  assert.equal(suggested?.id, 'v1');
});

test('qualityFixer finds missing fields, unlinked reports, duplicate labs, and builds diff plans', () => {
  const reports = [
    { id: 'r1', date: '', title: '血常规', hospital: '' },
    { id: 'r2', date: '2026-12-20', title: '肝功', hospital: '协和' },
  ];
  const visits = [{ id: 'v1', date: '2026-12-20', reportId: 'r2', reportIds: ['r2'] }];
  const missing = findMissingReportFields(reports);
  assert.equal(missing.length, 1);
  assert.deepEqual(missing[0].missing, ['date', 'hospital']);

  const unlinked = findUnlinkedReports(reports, visits);
  assert.equal(unlinked.length, 1);
  assert.equal(unlinked[0].id, 'r1');

  const patched = applyReportMetaPatch(reports, { r1: { date: '2026-12-19', hospital: '协和' } });
  assert.equal(patched.changes.length, 2);
  assert.equal(patched.next[0].date, '2026-12-19');

  const labs = [
    { id: 'l1', reportId: 'r2', date: '2026-12-20', name: '尿酸', value: 420, qualitative: '', unit: 'umol/L' },
    { id: 'l2', reportId: 'r2', date: '2026-12-20', name: '尿酸', value: 420, qualitative: '', unit: 'umol/L' },
  ];
  const dups = findDuplicateLabGroups(labs);
  assert.equal(dups.length, 1);
  assert.equal(dups[0].duplicates.length, 1);

  const unitPlan = buildUnitFixPlan(labs, 'umol/L', 'μmol/L');
  assert.equal(unitPlan.changes.length, 2);
  assert.equal(unitPlan.next[0].unit, 'μmol/L');
});
