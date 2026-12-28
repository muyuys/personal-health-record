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

const { filterEvents, recordCounts, recordEvents } = require('../src/features/records/recordsEvents.ts');

function snapshot(overrides = {}) {
  return {
    labs: [],
    reports: [],
    visits: [],
    medications: [],
    weights: [],
    vitals: [],
    symptoms: [],
    sleepLogs: [],
    ...overrides,
  };
}

function lab(id, date, name, reportId, unit = 'g/L') {
  return {
    id, date, category: '血常规', name, value: 1, unit, low: null, high: null,
    qualitative: '', flag: '', source: '', note: '', reportId,
  };
}

const query = (q, overrides = {}) => ({ t: 'all', q, from: '', to: '', p: 1, ...overrides });

test('records keyword finds reports by associated lab name and keeps hit items', () => {
  const data = snapshot({
    reports: [{ id: 'rep1', date: '2026-03-01', title: '生化全套', panel: '生化', specimen: '血清', hospital: '医院A', note: '' }],
    labs: [
      lab('l1', '2026-03-01', '血红蛋白', 'rep1'),
      lab('l2', '2026-03-01', '白细胞', 'rep1'),
      lab('l3', '2026-03-05', '尿蛋白', ''),
    ],
  });
  const raw = recordEvents(data, query(''));
  const reportBefore = raw.find((e) => e.kind === 'report');
  assert.equal('hits' in reportBefore, false);

  const q = query('血红蛋白', { t: 'report' });
  const list = filterEvents(recordEvents(data, q), q);
  assert.equal(list.length, 1);
  assert.equal(list[0].kind, 'report');
  assert.equal(list[0].id, 'rep1');
  assert.deepEqual(list[0].hits, ['血红蛋白']);
  assert.equal('hits' in reportBefore, false);
  assert.deepEqual(recordCounts(data, q), { all: 1, visit: 0, report: 1, med: 0 });
});

test('records keyword still returns unlinked lab results and respects date range', () => {
  const data = snapshot({
    reports: [{ id: 'rep1', date: '2026-03-01', title: '生化全套', panel: '生化', specimen: '血清', hospital: '医院A', note: '' }],
    labs: [
      lab('l1', '2026-03-01', '血红蛋白', 'rep1'),
      lab('l3', '2026-03-05', '尿蛋白', ''),
    ],
  });
  const q = query('尿蛋白');
  const list = filterEvents(recordEvents(data, q), q);
  assert.equal(list.length, 1);
  assert.equal(list[0].kind, 'lab');
  assert.equal(list[0].id, 'lab-2026-03-05');

  const qRange = query('血红蛋白', { from: '2026-03-02', to: '2026-03-31' });
  assert.equal(filterEvents(recordEvents(data, qRange), qRange).length, 0);
});

test('records report search accepts both standard and raw associated lab names', () => {
  const data = snapshot({
    reports: [{ id: 'rep2', date: '2026-03-02', title: '血常规', panel: '血常规', specimen: '全血', hospital: '医院B', note: '' }],
    labs: [{ ...lab('l4', '2026-03-02', 'HGB', 'rep2'), stdName: '血红蛋白' }],
  });
  const byStd = query('血红蛋白');
  assert.deepEqual(filterEvents(recordEvents(data, byStd), byStd)[0].hits, ['血红蛋白']);
  const byRaw = query('hgb');
  assert.deepEqual(filterEvents(recordEvents(data, byRaw), byRaw)[0].hits, ['HGB']);
});
