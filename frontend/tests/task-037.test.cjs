const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const ts = require('typescript');

// Load the same TypeScript modules Vite bundles, with no service or database.
require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  module._compile(outputText, filename);
};
const { api, nextSnapshotVersion } = require('../src/api/client.ts');
const { loadRuntime, setRuntimeStatus } = require('../src/api/runtime.ts');
const { loadActiveProfile } = require('../src/api/profile.ts');
const { SnapshotConflictError, clearSnapshotConflict, hasSnapshotConflict } = require('../src/api/snapshotConflict.ts');
const { importedLab, mergeReportLabs, comparatorOf, parseImportedValue } = require('../src/features/metrics/labImport.ts');
const { dailyMeasurements, morningWeightPoints } = require('../src/features/daily/measurements.ts');
const { collectLabsStd } = require('../src/features/metrics/labsStd.ts');

const date = '2026-03-17';

function sample(id, reportId, props = {}) {
  return importedLab({
    date, category: '其他', name: '葡萄糖', value: 0, qualitative: '', unit: 'mmol/L',
    low: 0, high: 6, flag: '', cmp: '<=', futureField: { provenance: 'synthetic' }, ...props,
  }, id, reportId, '');
}

async function setupApi(t, handler) {
  const storage = { getItem: () => 'synthetic-member' };
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === '/api/runtime') return Response.json({ workspace: { id: 'synthetic', connected: true } });
    return handler(url, init);
  });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else delete globalThis.localStorage;
    setRuntimeStatus('checking');
    clearSnapshotConflict();
  });
  clearSnapshotConflict();
  await loadRuntime(new AbortController().signal);
  loadActiveProfile();
}

test('new import helpers retain comparators, null, quantitative zero and qualitative text', () => {
  assert.equal(comparatorOf('≤'), '<=');
  assert.equal(comparatorOf('＜'), '<');
  assert.equal(comparatorOf('>='), '>=');
  assert.deepEqual(
    ['≤0', '>=20', '＜2', '>10', '=5'].map((raw) => parseImportedValue(raw)),
    [
      { value: 0, comparator: '<=' },
      { value: 20, comparator: '>=' },
      { value: 2, comparator: '<' },
      { value: 10, comparator: '>' },
      { value: 5, comparator: '=' },
    ],
  );
  const zero = importedLab({
    date, category: '其他', name: '葡萄糖', value: 0, qualitative: '', unit: 'mmol/L',
    low: 0, high: 6, flag: '', cmp: '<=',
  }, 'zero', 'A', '');
  assert.equal(zero.value, 0);
  assert.equal(zero.comparator, '<=');
  assert.match(zero.note, /报告记为 <=0/);
  const qualitative = importedLab({
    date, category: '其他', name: '隐血', value: null, qualitative: '阴性', unit: '',
    low: null, high: null, flag: '',
  }, 'qual', 'A', '');
  assert.deepEqual([qualitative.value, qualitative.comparator, qualitative.qualitative], [null, '', '阴性']);
  assert.equal(sample('empty', '', { value: null }), null);
  assert.equal(sample('bad-date', '', { date: '2026-02-30' }), null);
  const timed = importedLab({
    date, category: '其他', name: '葡萄糖', value: 0, qualitative: '', unit: 'mmol/L',
    low: 0, high: 6, flag: '', cmp: '≤', observedAt: date + 'T08:25:10+08:00',
  }, 'timed', 'A', '');
  assert.deepEqual([timed.name, timed.observedAt], ['葡萄糖', date + 'T08:25:10+08:00']);
});

test('same-report reimport matches occurrences, preserving refills and identical independent sources', () => {
  const existing = [sample('old', 'A'), sample('unlinked', ''), sample('old-B', 'B')];
  const batch = [
    sample('matching', 'A'), sample('same-value-retest', 'A'),
    sample('different-value', 'A', { value: 1 }),
    sample('timed', 'A', { observedAt: date + 'T08:00:00' }),
    sample('new-unlinked', ''), sample('different-report', 'C'),
  ];
  const modern = mergeReportLabs(existing, batch);
  assert.equal(modern.added, 5);
  assert.equal(modern.skipped, 1);
  assert.strictEqual(modern.rows[0], existing[0]);
  assert.deepEqual(modern.rows[0].futureField, { provenance: 'synthetic' });
  assert.equal(mergeReportLabs(modern.rows, batch.filter((row) => row.reportId)).added, 0);
  assert.equal(sample('empty', '', { value: null }), null);
  assert.equal(sample('bad-date', '', { date: '2026-02-30' }), null);
  assert.equal(sample('qual', '', { value: null, qualitative: '阴性' }).value, null);
});

test('bulk writes without a snapshotVersion are rejected locally and keep the draft', async (t) => {
  const calls = [];
  await setupApi(t, async (url, init) => {
    calls.push({ url, method: init?.method });
    if (init?.method === 'PUT') return Response.json({ ok: true, snapshotVersion: 'revision-2' });
    return Response.json({ labs: [], reports: [], snapshotVersion: 'revision-1' });
  });
  const draft = [sample('draft', 'A')];
  const before = structuredClone(draft);
  for (const missing of [undefined, '', '   ']) {
    clearSnapshotConflict();
    await assert.rejects(api.putTable('labs', draft, missing), SnapshotConflictError);
    assert.equal(hasSnapshotConflict(), true);
  }
  clearSnapshotConflict();
  await assert.rejects(api.putState({ done: {} }, undefined), SnapshotConflictError);
  assert.equal(hasSnapshotConflict(), true);
  clearSnapshotConflict();
  await assert.rejects(api.putHistory({ medications: [] }, '  '), SnapshotConflictError);
  clearSnapshotConflict();
  await assert.rejects(api.putIssueStatus({}, ''), SnapshotConflictError);
  assert.deepEqual(draft, before);
  assert.equal(calls.filter((call) => call.method === 'PUT').length, 0);
});

test('a 428 response requires the same refresh as a 409 conflict and keeps the draft', async (t) => {
  let version = 'revision-1';
  let precondition = true;
  const events = [];
  await setupApi(t, async (url, init) => {
    const headers = new Headers(init?.headers);
    events.push({ url, method: init?.method, version: headers.get('X-Health-Version'), body: init?.body });
    if (init?.method !== 'PUT') return Response.json({ labs: [], reports: [], snapshotVersion: version });
    if (precondition) {
      precondition = false;
      return Response.json({ detail: 'precondition required' }, { status: 428 });
    }
    if (headers.get('X-Health-Version') !== version) return Response.json({}, { status: 409 });
    version += '+';
    return Response.json({ ok: true, snapshotVersion: version });
  });
  const draft = [sample('draft', 'A')];
  const before = structuredClone(draft);
  await assert.rejects(api.putTable('labs', draft, 'revision-1'), SnapshotConflictError);
  assert.equal(hasSnapshotConflict(), true);
  assert.deepEqual(draft, before);
  assert.equal(events.filter((event) => event.method === 'PUT').length, 1);
  await assert.rejects(api.putTable('labs', draft, 'revision-1'), SnapshotConflictError);
  assert.equal(events.filter((event) => event.method === 'PUT').length, 1);

  const latest = await api.getAll();
  assert.equal(latest.snapshotVersion, 'revision-1');
  clearSnapshotConflict();
  const saved = await api.putTable('labs', draft, latest.snapshotVersion);
  assert.equal(saved.snapshotVersion, 'revision-1+');
  assert.equal(events.at(-1).version, 'revision-1');

  await assert.rejects(api.putTable('labs', draft, 'revision-1'), SnapshotConflictError);
  assert.equal(hasSnapshotConflict(), true);
  assert.deepEqual(draft, before);
});

test('consecutive snapshot writes must use the version returned by the previous write', async (t) => {
  let version = 'revision-1';
  const writes = [];
  await setupApi(t, async (url, init) => {
    const headers = new Headers(init?.headers);
    if (init?.method !== 'PUT') return Response.json({ labs: [], reports: [], snapshotVersion: version });
    const sent = headers.get('X-Health-Version');
    writes.push({ url, version: sent, profile: headers.get('X-Health-Profile'), body: init?.body });
    if (sent !== version) return Response.json({}, { status: 409 });
    version = version === 'revision-1' ? 'revision-2' : version + '+';
    return Response.json({ ok: true, snapshotVersion: version });
  });
  const initial = await api.getAll();
  const reports = [{ id: 'A' }];
  const draft = [sample('draft', 'A')];
  const before = structuredClone(draft);
  const first = await api.putTable('reports', reports, initial.snapshotVersion);
  const next = nextSnapshotVersion(initial.snapshotVersion, first);
  assert.equal(next, 'revision-2');
  const second = await api.putTable('labs', draft, next);
  assert.equal(second.snapshotVersion, 'revision-2+');
  assert.deepEqual(writes.map((entry) => [entry.url, entry.version]), [
    ['/api/reports', 'revision-1'],
    ['/api/labs', 'revision-2'],
  ]);
  assert.equal(writes.at(-1).profile, 'synthetic-member');
  assert.deepEqual(JSON.parse(writes.at(-1).body), before);

  await assert.rejects(api.putTable('labs', draft, initial.snapshotVersion), SnapshotConflictError);
  assert.deepEqual(draft, before);

  clearSnapshotConflict();
  assert.throws(() => nextSnapshotVersion(undefined, { ok: true, snapshotVersion: 'revision-3' }), /上一步写入版本/);
  assert.equal(hasSnapshotConflict(), true);
  clearSnapshotConflict();
  assert.throws(() => nextSnapshotVersion('   ', { ok: true, snapshotVersion: 'revision-3' }), /上一步写入版本/);
  clearSnapshotConflict();
  assert.throws(() => nextSnapshotVersion('revision-2', { ok: true }), /未返回写入版本/);
  clearSnapshotConflict();
  assert.throws(() => nextSnapshotVersion('revision-2', { ok: true, snapshotVersion: '  ' }), /未返回写入版本/);
});

test('daily and metric views use the same measurements and retain independent same-day entries', () => {
  const input = {
    weights: [
      { id: 'w1', date, kg: 73, tag: 'morning', waist: 82 },
      { id: 'w2', date, kg: 73, tag: 'morning', waist: 82 },
    ],
    body: [{ id: 'b-w1', date, waist: 82 }, { id: 'b2', date, waist: 82 }],
    dietDays: [{ id: 'd1', date, morningWeight: 73, waist: 82, sleep: '7.5' }, { id: 'd2', date, sleep: '' }],
    sleepLogs: [{ id: 's1', date, hours: 7.5 }],
  };
  const original = structuredClone(input);
  const modern = dailyMeasurements(input);
  assert.deepEqual(Array.from(modern.weights, (row) => row.id), ['w1', 'w2', 'diet-weight:d1']);
  assert.deepEqual(Array.from(modern.body, (row) => row.id), ['b-w1', 'b2', 'weight-waist:w2', 'diet-waist:d1']);
  assert.deepEqual(Array.from(modern.sleepLogs, (row) => row.id), ['s1', 'diet-sleep:d1']);
  assert.equal(morningWeightPoints(modern.weights).length, 3);
  const group = collectLabsStd([sample('a', 'A'), sample('b', 'B', { cmp: '=', value: 0 })])[0];
  assert.equal(group.label, '葡萄糖');
  assert.deepEqual(Array.from(group.records, (row) => [row.id, row.value, row.comparator]), [
    ['a', 0, '<='],
    ['b', 0, '='],
  ]);
  assert.deepEqual(input, original);
});
