const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const ts = require('typescript');

// 与 task-037 相同：直接用 TypeScript 编译纯逻辑模块，不启动服务或浏览器。
require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  module._compile(outputText, filename);
};
const {
  latestVital,
  latestVitalForMetric,
  normalizeMeasuredTime,
  orderVitals,
  vitalDayInfo,
  vitalTrend,
  vitalValue,
} = require('../src/features/daily/vitalsOrder.ts');

const day = '2026-03-17';

function vital(props = {}) {
  return {
    id: '', date: day, systolic: null, diastolic: null, pulse: null,
    temperature: null, spo2: null, glucose: null, glucoseTag: 'fasting',
    note: '', createdAt: 0, ...props,
  };
}

test('same-day records entered 116/75 then 124/78 pick 124/78 even when server order is reversed', () => {
  const raw = [
    vital({ id: 'new', createdAt: 200, systolic: 124, diastolic: 78 }),
    vital({ id: 'old', createdAt: 100, systolic: 116, diastolic: 75 }),
  ];
  assert.deepEqual(Array.from(orderVitals(raw), (v) => v.id), ['old', 'new']);

  const latest = latestVital(raw, (v) => vitalValue(v, 'systolic') !== null || vitalValue(v, 'diastolic') !== null);
  assert.equal(latest.record.id, 'new');
  assert.equal(latest.record.systolic, 124);
  assert.equal(latest.record.diastolic, 78);
  assert.equal(latest.dateCount, 2);
  assert.equal(latest.timesComplete, false);
  assert.equal(latest.marker, 'last-entered');

  const info = vitalDayInfo(raw).get(day);
  assert.deepEqual(
    { count: info.count, timesComplete: info.timesComplete, lastEnteredId: info.lastEnteredId },
    { count: 2, timesComplete: false, lastEnteredId: 'new' },
  );
});

test('same-day records with complete measured times sort by actual clock time, not entry order', () => {
  const raw = [
    vital({ id: 'entered-later-morning', createdAt: 300, measuredTime: '08:00', pulse: 60 }),
    vital({ id: 'entered-earlier-evening', createdAt: 100, measuredTime: '20:00', pulse: 80 }),
  ];
  assert.deepEqual(Array.from(orderVitals(raw), (v) => v.id), ['entered-later-morning', 'entered-earlier-evening']);
  const latest = latestVitalForMetric(raw, 'pulse');
  assert.equal(latest.record.id, 'entered-earlier-evening');
  assert.equal(latest.record.pulse, 80);
  assert.equal(latest.dateCount, 2);
  assert.equal(latest.timesComplete, true);
  assert.equal(latest.marker, 'time');
  assert.equal(latest.tiedLatestTime, false);
});

test('missing time keeps entry order and never turns createdAt into a measurement time', () => {
  const raw = [
    vital({ id: 'untimed-late-entry', createdAt: 200, pulse: 90 }),
    vital({ id: 'timed-earlier-entry', createdAt: 100, measuredTime: '08:00', pulse: 70 }),
  ];
  assert.deepEqual(Array.from(orderVitals(raw), (v) => v.id), ['timed-earlier-entry', 'untimed-late-entry']);
  const latest = latestVitalForMetric(raw, 'pulse');
  assert.equal(latest.record.id, 'untimed-late-entry');
  assert.equal(latest.timesComplete, false);
  assert.equal(latest.marker, 'last-entered');
  const info = vitalDayInfo(raw).get(day);
  assert.equal(info.timesComplete, false);
  assert.equal(info.lastEnteredId, 'untimed-late-entry');
});

test('measuredTime accepts HH:mm only and duplicate times tie-break by entry order', () => {
  assert.equal(normalizeMeasuredTime('8:05'), '08:05');
  assert.equal(normalizeMeasuredTime(' 08:05:30 '), '08:05');
  assert.equal(normalizeMeasuredTime('23:59'), '23:59');
  for (const bad of ['', '  ', undefined, null, '24:00', '08:60', '8', '08:5', 'abc']) {
    assert.equal(normalizeMeasuredTime(bad), undefined);
  }

  const dup = [
    vital({ id: 'dup-second', date: '2026-03-18', createdAt: 200, measuredTime: '08:00', systolic: 124, diastolic: 78 }),
    vital({ id: 'dup-first', date: '2026-03-18', createdAt: 100, measuredTime: '08:00', systolic: 116, diastolic: 75 }),
  ];
  assert.deepEqual(Array.from(orderVitals(dup), (v) => v.id), ['dup-first', 'dup-second']);
  const latest = latestVitalForMetric(dup, 'systolic');
  assert.equal(latest.record.id, 'dup-second');
  assert.equal(latest.record.systolic, 124);
  assert.equal(latest.dateCount, 2);
  assert.equal(latest.marker, 'last-entered');
  assert.equal(latest.tiedLatestTime, true);
});

test('trend counts days and records separately and supports partial fields', () => {
  const raw = [
    vital({ id: 'd1-bp', date: '2026-03-17', createdAt: 100, measuredTime: '08:00', systolic: 120 }),
    vital({ id: 'd1-pulse-only', date: '2026-03-17', createdAt: 200, measuredTime: '20:00', pulse: 72 }),
    vital({ id: 'd2-bp', date: '2026-03-18', createdAt: 50, systolic: 118 }),
  ];

  const sys = vitalTrend(raw, 'systolic');
  assert.equal(sys.recordCount, 2);
  assert.equal(sys.dayCount, 2);
  assert.deepEqual(sys.points, [
    { date: '2026-03-17', value: 120 },
    { date: '2026-03-18', value: 118 },
  ]);

  const pulse = vitalTrend(raw, 'pulse');
  assert.equal(pulse.recordCount, 1);
  assert.equal(pulse.dayCount, 1);
  assert.deepEqual(pulse.points, [{ date: '2026-03-17', value: 72 }]);

  const glucose = vitalTrend(raw, 'glucose');
  assert.equal(glucose.recordCount, 0);
  assert.equal(glucose.dayCount, 0);
  assert.deepEqual(glucose.points, []);
});

test('multiple records on one day collapse to one trend point and do not draw intraday variation', () => {
  const single = [
    vital({ id: 's1', date: '2026-04-01', createdAt: 100, systolic: 116, diastolic: 75 }),
    vital({ id: 's2', date: '2026-04-01', createdAt: 200, systolic: 124, diastolic: 78 }),
  ];
  const oneDay = vitalTrend(single, 'systolic');
  assert.equal(oneDay.dayCount, 1);
  assert.equal(oneDay.recordCount, 2);
  assert.deepEqual(oneDay.points, [{ date: '2026-04-01', value: 124 }]);

  const multi = [
    vital({ id: 'm1', date: '2026-04-01', createdAt: 100, systolic: 120 }),
    vital({ id: 'm2', date: '2026-04-02', createdAt: 100, measuredTime: '20:00', systolic: 126 }),
    vital({ id: 'm3', date: '2026-04-02', createdAt: 300, measuredTime: '08:00', systolic: 118 }),
  ];
  const twoDays = vitalTrend(multi, 'systolic');
  assert.equal(twoDays.dayCount, 2);
  assert.equal(twoDays.recordCount, 3);
  assert.deepEqual(twoDays.points, [
    { date: '2026-04-01', value: 120 },
    { date: '2026-04-02', value: 126 },
  ]);
});
