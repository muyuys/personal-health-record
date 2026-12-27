const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

// Load the same TypeScript modules Vite bundles, with no service or database.
const frontend = path.resolve(__dirname, '..');
const root = path.resolve(frontend, '..');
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
const { SnapshotConflictError, clearSnapshotConflict } = require('../src/api/snapshotConflict.ts');
const { importedLab, mergeReportLabs } = require('../src/features/metrics/labImport.ts');
const { dailyMeasurements, morningWeightPoints } = require('../src/features/daily/measurements.ts');
const { collectLabsStd } = require('../src/features/metrics/labsStd.ts');

const date = '2026-03-17';
const csv = [
  '项目,结果,单位,日期',
  '葡萄糖,≤0,mmol/L,' + date,
  '肌酐,>=20,μmol/L,' + date,
  '白细胞,＜2,/HP,' + date,
  '钠,>10,mmol/L,' + date,
  '钾,=5,mmol/L,' + date,
  '隐血,阴性,,' + date,
  '空结果,,, ' + date,
].join('\n');

function script(context, file) {
  return vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
}
function legacyFixture() {
  const storage = new Map();
  const context = vm.createContext({
    MEMBER_ID: 'default',
    OCR_TEST: false,
    location: { protocol: 'file:', hash: '#/labs' },
    localStorage: { setItem: (key, value) => storage.set(key, value), getItem: (key) => storage.get(key) ?? null },
    crypto: globalThis.crypto,
  });
  for (const file of ['assets/parse.js', 'js/app.core.js', 'js/app.derive.js', 'js/app.modal.js']) script(context, file);
  return { context, storage, run: (source) => vm.runInContext(source, context) };
}

test('both import parsers retain all comparators, null, quantitative zero and qualitative text', () => {
  const modern = vm.createContext({});
  script(modern, 'frontend/public/assets/parse.js');
  const legacy = legacyFixture();
  legacy.context.csv = csv;
  for (const output of [
    modern.LabParse.csv(csv, { date }),
    legacy.run(`parseLegacyLabImport(csv, true, '${date}')`),
  ]) {
    const results = Array.from(output.rows, (row) => [row.value, row.cmp, row.qualitative]);
    assert.deepEqual(results, [[0, '<=', ''], [20, '>=', ''], [2, '<', ''], [10, '>', ''], [5, '=', ''], [null, '', '阴性']]);
    assert.equal(output.skipped.length, 1);
  }
  const text = '葡萄糖  ≤ 0  mmol/L  3-6\n肌酐  =20  μmol/L  10-50';
  legacy.context.text = text;
  assert.deepEqual(Array.from(modern.LabParse.text(text, { date }).rows, (row) => row.cmp), ['<=', '=']);
  assert.deepEqual(Array.from(legacy.run(`parseLegacyLabImport(text, false, '${date}')`).rows, (row) => row.cmp), ['<=', '=']);
  legacy.context.timedCsv = `项目,结果,单位,日期\n葡萄糖,≤0,mmol/L,${date}T08:25:10+08:00`;
  assert.equal(modern.LabParse.csv(legacy.context.timedCsv).rows[0].observedAt, date + 'T08:25:10+08:00');
  assert.equal(legacy.run('parseLegacyLabImport(timedCsv, true).rows[0].observedAt'), date + 'T08:25:10+08:00');
  const timedText = `${date}T08:25:10+08:00 葡萄糖  ≤ 0  mmol/L  3-6`;
  const [timed] = modern.LabParse.text(timedText).rows;
  assert.deepEqual([timed.name, timed.observedAt], ['葡萄糖', date + 'T08:25:10+08:00']);
});

function sample(id, reportId, props = {}) {
  return importedLab({
    date, category: '其他', name: '葡萄糖', value: 0, qualitative: '', unit: 'mmol/L',
    low: 0, high: 6, flag: '', cmp: '<=', futureField: { provenance: 'synthetic' }, ...props,
  }, id, reportId, '');
}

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

  const legacy = legacyFixture();
  Object.assign(legacy.context, { existing, batch });
  const added = legacy.run('mergeImportedReportLabs(existing, batch)');
  assert.deepEqual(Array.from(added, (row) => row.id), modern.rows.slice(existing.length).map((row) => row.id));
  assert.equal(legacy.run('labValueRaw(existing[0])'), '<=0');
  assert.equal(legacy.run('labValueRaw({ ...existing[0], comparator: undefined })'), '<=0');
  assert.equal(legacy.run('validLab({ ...existing[0], value: null }, true)'), true);
  assert.equal(legacy.run(`labs = existing; mergeBackupLabs(batch).length`), existing.length + batch.length);
  assert.equal(legacy.run(`reports = [{ id: 'A', date: '${date}', title: '同名' }];
    mergeReports([{ id: 'B', date: '${date}', title: '同名' }]).length`), 2);
});

test('legacy import writes supported results to browser storage without a server', async () => {
  const { context, run, storage } = legacyFixture();
  context.selected = [sample('0', 'A'), sample('1', 'A', { value: null, qualitative: '阴性', unit: '' })]
    .map((row) => ({ ...row, include: true }));
  run(`closeModal = () => {}; renderLabs = () => {}; toast = () => {}; currentPage = () => 'labs';
    storeMode = 'local'; labs = []; reports = [{ id: 'A' }];
    imp = { rows: selected, reportId: 'A' };`);
  await run('commitImport()');
  await run('commitImport()');
  const saved = JSON.parse(storage.get(run('LS_LABS')));
  assert.equal(saved.length, 2);
  assert.deepEqual(saved.map(({ value, comparator, qualitative }) => [value, comparator, qualitative]), [[0, '<=', ''], [null, '', '阴性']]);
});

test('legacy report and results wait for server acknowledgement and keep preview on failure', async () => {
  const { context, run } = legacyFixture();
  const writes = [];
  let rejectLabWrite = true;
  Object.assign(context, {
    API: '/api', selected: [{ ...sample('a', '', {}), include: true }],
    document: { querySelector: (selector) => ({ value: selector === '#impNewTitle' ? '合成报告' : '' }) },
    fetch: async (url, init) => {
      writes.push({ url, data: JSON.parse(init.body) });
      return url === '/api/labs' && rejectLabWrite ? { ok: false, status: 400 } : { ok: true, json: async () => ({ ok: true }) };
    },
  });
  run(`closeModal = () => { closed = true; }; renderLabs = () => {}; toast = () => {}; currentPage = () => 'labs';
    let closed = false; storeMode = 'server'; labs = []; reports = [];
    imp = { rows: selected, date: '${date}', reportId: '__new' };`);
  await run('commitImport()');
  assert.equal(run('closed'), false);
  assert.equal(run('imp.rows.length'), 1);
  assert.equal(run('labs.length'), 0);
  rejectLabWrite = false;
  await run('commitImport()');
  assert.equal(run('closed'), true);
  assert.deepEqual(writes.map(({ url }) => url), ['/api/reports', '/api/labs', '/api/labs']);
  assert.equal(writes[0].data[0].id, writes[2].data[0].reportId);
});

test('a bulk conflict keeps the submitted payload and requires an explicit refresh before another write', async (t) => {
  let version = 'revision-1';
  let profile = 'synthetic-member';
  const events = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === '/api/runtime') return Response.json({ workspace: { id: 'synthetic', connected: true } });
    const headers = new Headers(init?.headers);
    events.push({ url, version: headers.get('X-Health-Version'), profile: headers.get('X-Health-Profile'), body: init?.body });
    if (init?.method !== 'PUT') return Response.json({ labs: [], reports: [], snapshotVersion: version });
    if (version && headers.get('X-Health-Version') !== version) return Response.json({}, { status: 409 });
    if (version) version += '+';
    return Response.json({ ok: true, snapshotVersion: version });
  });
  const localStorage = { getItem: () => profile };
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { value: localStorage, configurable: true });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else delete globalThis.localStorage;
    setRuntimeStatus('checking');
    clearSnapshotConflict();
  });

  await loadRuntime(new AbortController().signal);
  loadActiveProfile();
  const initial = await api.getAll();
  const draft = [sample('draft', 'A')];
  const before = structuredClone(draft);
  version = 'revision-2';
  await assert.rejects(api.putTable('labs', draft, initial.snapshotVersion), SnapshotConflictError);
  await assert.rejects(api.putTable('labs', draft, initial.snapshotVersion), SnapshotConflictError);
  assert.deepEqual(draft, before);
  assert.deepEqual(events.map((entry) => entry.url), ['/api/all', '/api/labs']);

  const latest = await api.getAll();
  clearSnapshotConflict();
  const report = await api.putTable('reports', [{ id: 'A' }], latest.snapshotVersion);
  await api.putTable('labs', draft, nextSnapshotVersion(latest.snapshotVersion, report));
  assert.deepEqual(events.slice(-2).map((entry) => entry.version), ['revision-2', 'revision-2+']);
  assert.equal(events.at(-1).profile, 'synthetic-member');
  assert.deepEqual(JSON.parse(events.at(-1).body)[0].futureField, before[0].futureField);
  assert.throws(() => nextSnapshotVersion(version, { ok: true }), /未返回写入版本/);
  clearSnapshotConflict();

  version = undefined;
  profile = 'default';
  loadActiveProfile();
  const old = await api.getAll();
  await api.putTable('labs', draft, old.snapshotVersion);
  assert.equal(events.at(-1).version, null);
  assert.equal(events.at(-1).profile, null);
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
  const legacy = legacyFixture();
  legacy.context.input = input;
  const historic = legacy.run(`state = { weights: input.weights, body: input.body };
    dietDays = input.dietDays; sleepLogs = input.sleepLogs; dailyMeasurementRows()`);
  for (const projection of [modern, historic]) {
    assert.deepEqual(Array.from(projection.weights, (row) => row.id), ['w1', 'w2', 'diet-weight:d1']);
    assert.deepEqual(Array.from(projection.body, (row) => row.id), ['b-w1', 'b2', 'weight-waist:w2', 'diet-waist:d1']);
    assert.deepEqual(Array.from(projection.sleepLogs, (row) => row.id), ['s1', 'diet-sleep:d1']);
  }
  const charts = vm.createContext({});
  script(charts, 'frontend/public/assets/metrics.js');
  assert.equal(charts.HealthMetrics.collect(modern).find((group) => group.label === '体重').records.length, morningWeightPoints(modern.weights).length);
  const group = collectLabsStd([sample('a', 'A'), sample('b', 'B', { cmp: '=', value: 0 })])[0];
  assert.deepEqual(Array.from(charts.HealthMetrics.summary(group.records).numeric, (row) => row.id), ['b']);
  assert.deepEqual(input, original);
});
