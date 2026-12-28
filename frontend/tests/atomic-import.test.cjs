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
  importedLab,
  analyzeImportDiff,
  mergeReportLabsWithStrategy,
} = require('../src/features/metrics/labImport.ts');
const {
  readMemoryDraft,
  writeMemoryDraft,
  clearMemoryDraft,
} = require('../src/features/daily/useMemoryDraft.ts');

function makeLab(id, reportId, overrides = {}) {
  return importedLab({
    date: '2026-12-20',
    category: '血常规',
    name: '白细胞',
    value: 6.5,
    qualitative: '',
    unit: '10^9/L',
    low: 3.5,
    high: 9.5,
    flag: '',
    ...overrides,
  }, id, reportId, '');
}

test('analyzeImportDiff classifies added, exact duplicate, and same-item conflict', () => {
  const existing = [
    makeLab('lab-1', 'rep-1', { name: '白细胞', value: 6.5 }),
    makeLab('lab-2', 'rep-1', { name: '血红蛋白', value: 140, unit: 'g/L', low: 130, high: 175 }),
  ];
  const incoming = [
    makeLab('new-1', 'rep-1', { name: '白细胞', value: 6.5 }), // exact duplicate
    makeLab('new-2', 'rep-1', { name: '血红蛋白', value: 135, unit: 'g/L', low: 130, high: 175 }), // conflict
    makeLab('new-3', 'rep-1', { name: '血小板', value: 220, unit: '10^9/L', low: 125, high: 350 }), // added
    makeLab('new-4', '', { name: '白细胞', value: 6.5 }), // unlinked -> always added
  ];
  const diff = analyzeImportDiff(existing, incoming);
  assert.equal(diff.duplicates.length, 1);
  assert.equal(diff.conflicts.length, 1);
  assert.equal(diff.added.length, 2);
  assert.match(diff.conflicts[0].reason, /value/);
});

test('mergeReportLabsWithStrategy handles skip, update, and keep_both', () => {
  const existing = [makeLab('lab-1', 'rep-1', { name: '白细胞', value: 6.5 })];
  const incoming = [
    makeLab('new-1', 'rep-1', { name: '白细胞', value: 7.2 }),
    makeLab('new-2', 'rep-1', { name: '血小板', value: 210 }),
  ];

  const skipped = mergeReportLabsWithStrategy(existing, incoming, 'skip_conflicts');
  assert.equal(skipped.added, 1);
  assert.equal(skipped.updated, 0);
  assert.equal(skipped.conflicts, 1);
  assert.equal(skipped.rows.length, 2);
  assert.equal(skipped.rows[0].value, 6.5);

  const updated = mergeReportLabsWithStrategy(existing, incoming, 'update_conflicts');
  assert.equal(updated.added, 1);
  assert.equal(updated.updated, 1);
  assert.equal(updated.rows.length, 2);
  assert.equal(updated.rows[0].id, 'lab-1');
  assert.equal(updated.rows[0].value, 7.2);

  const kept = mergeReportLabsWithStrategy(existing, incoming, 'keep_both');
  assert.equal(kept.added, 2);
  assert.equal(kept.updated, 0);
  assert.equal(kept.rows.length, 3);
});

test('useMemoryDraft supports optional sessionStorage persistence across reloads without localStorage', () => {
  const store = new Map();
  const prevWindow = globalThis.window;
  globalThis.window = {
    sessionStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  };
  try {
    writeMemoryDraft('test-import-draft', { raw: '尿酸 420' }, true);
    assert.equal(store.size, 1);
    // Simulate reload by clearing in-memory map? clearMemoryDraft removes both; test direct read from sessionStorage
    const key = Array.from(store.keys())[0];
    clearMemoryDraft('test-import-draft', false);
    // Re-seed only sessionStorage to simulate fresh page load
    store.set(key, JSON.stringify({ raw: '尿酸 450' }));
    const restored = readMemoryDraft('test-import-draft', true);
    assert.deepEqual(restored, { raw: '尿酸 450' });
    clearMemoryDraft('test-import-draft', true);
    assert.equal(store.size, 0);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});
