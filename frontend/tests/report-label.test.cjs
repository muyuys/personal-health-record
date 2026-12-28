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
  buildReportLabels,
  countReportResults,
  reportIdentityKey,
  reportLabelMap,
  sortReportsForPicker,
} = require('../src/lib/reportLabel.ts');

const day = '2026-04-08';

test('same-day same-title reports from two hospitals are told apart by hospital, date, title and specimen', () => {
  const reports = [
    { id: 'h1', date: day, title: '血常规', hospital: '市一院', specimen: '全血', createdAt: 1 },
    { id: 'h2', date: day, title: '血常规', hospital: '市二院', specimen: '全血', createdAt: 2 },
    { id: 'h1-serum', date: day, title: '血常规', hospital: '市一院', specimen: '血清', createdAt: 3 },
  ];
  const labs = [
    { reportId: 'h1' }, { reportId: 'h1' },
    { reportId: 'h2' },
    { reportId: 'h1-serum' }, { reportId: 'h1-serum' }, { reportId: 'h1-serum' },
    { reportId: '' }, {},
  ];
  const entries = buildReportLabels(reports, labs);
  assert.deepEqual(entries.map((entry) => entry.id), ['h1', 'h2', 'h1-serum']);
  assert.deepEqual(entries.map((entry) => entry.resultCount), [2, 1, 3]);
  assert.deepEqual(entries.map((entry) => entry.duplicateTotal), [1, 1, 1]);
  assert.notEqual(entries[0].label, entries[1].label);
  assert.notEqual(entries[0].label, entries[2].label);
  for (const entry of entries) {
    const source = reports.find((report) => report.id === entry.id);
    assert.ok(entry.label.includes(day));
    assert.ok(entry.label.includes(source.title));
    assert.ok(entry.label.includes(source.hospital));
    assert.ok(entry.label.includes(source.specimen));
    assert.ok(entry.label.includes(`${entry.resultCount} 项结果`));
  }
  assert.ok(entries[0].label.includes('市一院'));
  assert.ok(entries[1].label.includes('市二院'));
  assert.ok(entries[0].label.includes('全血'));
  assert.ok(entries[2].label.includes('血清'));
});

test('identical date, title, hospital and specimen fall back to a stable sequence number and result count', () => {
  const reports = [
    { id: 'rep-a', date: day, title: '肝肾功能', hospital: '市一院', specimen: '血清', createdAt: 1 },
    { id: 'rep-b', date: day, title: '肝肾功能', hospital: '市一院', specimen: '血清', createdAt: 2 },
  ];
  const labs = [{ reportId: 'rep-a' }, { reportId: 'rep-a' }, { reportId: 'rep-b' }, { reportId: 'rep-b' }];
  const entries = buildReportLabels(reports, labs);
  assert.deepEqual(entries.map((entry) => [entry.id, entry.duplicateIndex, entry.duplicateTotal]), [
    ['rep-a', 1, 2],
    ['rep-b', 2, 2],
  ]);
  assert.ok(entries[0].label.includes('第 1/2 份'));
  assert.ok(entries[1].label.includes('第 2/2 份'));
  assert.ok(entries[0].label.includes('2 项结果'));
  assert.notEqual(entries[0].label, entries[1].label);
  assert.equal(entries[0].titleWithIndex, '肝肾功能（第 1/2 份）');
  assert.equal(entries[1].titleWithIndex, '肝肾功能（第 2/2 份）');

  const map = reportLabelMap(reports, labs);
  assert.equal(map.get('rep-b').id, 'rep-b');
  assert.equal(map.get('rep-b').duplicateIndex, 2);
});

test('labels keep report ids as binding and tolerate missing metadata', () => {
  const reports = [
    { id: 'id-1', date: '', title: '', hospital: '', specimen: '' },
    { id: 'id-2', date: '', title: '', hospital: '', specimen: '' },
  ];
  const entries = buildReportLabels(reports, []);
  assert.deepEqual(entries.map((entry) => entry.id), ['id-1', 'id-2']);
  assert.equal(entries[0].date, '日期待确认');
  assert.equal(entries[0].title, '未命名报告');
  assert.equal(entries[0].hospital, '医院未填');
  assert.equal(entries[0].specimen, '样本未填');
  assert.ok(entries[0].label.includes('0 项结果'));
  assert.ok(entries[0].label.includes('第 1/2 份'));
  assert.ok(entries[1].label.includes('第 2/2 份'));
  assert.equal(reportIdentityKey({ id: 'x', date: day, title: ' 血常规 ', hospital: '市一院', specimen: '全血' }),
    reportIdentityKey({ id: 'y', date: day, title: '血常规', hospital: '市一院', specimen: '全血 ' }));
});

test('picker sorting is stable and result counts only follow lab report ids', () => {
  const sorted = sortReportsForPicker([
    { id: 'old', date: '2026-01-01', createdAt: 5 },
    { id: 'new-b', date: day, createdAt: 2 },
    { id: 'new-a', date: day, createdAt: 2 },
    { id: 'undated', date: '', createdAt: 9 },
  ]);
  assert.deepEqual(sorted.map((report) => report.id), ['new-a', 'new-b', 'old', 'undated']);
  const counts = countReportResults([{ reportId: 'A' }, { reportId: 'A' }, { reportId: '' }, {}]);
  assert.equal(counts.get('A'), 2);
  assert.equal(counts.get(''), undefined);
  assert.equal(counts.size, 1);
});
