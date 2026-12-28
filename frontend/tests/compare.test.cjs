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
  outOfRangeSide,
  filterByRange,
  buildCompareGroups,
  summarizeRange,
  collectOutOfRange,
  classifyMedEventKind,
  normalizeMedEvents,
  resolveMarkerBounds,
  placeMedEvents,
  formatMetricResult,
  formatRangeText,
} = require('../src/features/metrics/CompareModel.ts');

// 全部为虚构示例数据。
function row(id, date, value, props = {}) {
  return { id, date, value, low: null, high: null, note: '', createdAt: 0, ...props };
}

function metricGroup(key, props = {}) {
  return {
    key,
    kind: 'labs',
    label: key,
    unit: 'mmol/L',
    category: '糖代谢',
    detail: '血清',
    records: [],
    ...props,
  };
}

test('参考范围判断与明细表口径一致：标记 H/L 或精确值超出范围', () => {
  assert.equal(outOfRangeSide(row('a', '2026-01-01', 7, { low: 3, high: 6 })), 'high');
  assert.equal(outOfRangeSide(row('b', '2026-01-02', 2, { low: 3, high: 6 })), 'low');
  assert.equal(outOfRangeSide(row('c', '2026-01-03', 5.5, { low: 3, high: 6 })), null);
  assert.equal(outOfRangeSide(row('d', '2026-01-04', 7, { low: 3, high: 6, comparator: '<=' })), null);
  assert.equal(outOfRangeSide(row('e', '2026-01-05', 7, { flag: 'H' })), 'high');
  assert.equal(outOfRangeSide(row('f', '2026-01-06', 1, { flag: 'L' })), 'low');
  assert.equal(outOfRangeSide(row('g', '2026-01-07', null, { qualitative: '阳性' })), null);
  assert.equal(formatMetricResult(row('h', '2026-01-08', 7.25, { comparator: '<=' })), '<=7.25');
  assert.equal(formatRangeText(row('i', '2026-01-09', 7, { low: 3, high: 6 })), '3 – 6');
  assert.equal(formatRangeText(row('j', '2026-01-10', 7)), '未记录');
});

test('日期范围筛选包含两端，空边界表示不限制', () => {
  const rows = [
    row('a', '2026-01-01', 1),
    row('b', '2026-01-02', 2),
    row('c', '2026-01-03', 3),
    row('d', '', 4),
  ];
  assert.deepEqual(filterByRange(rows, '2026-01-02', '2026-01-03').map((r) => r.id), ['b', 'c']);
  assert.deepEqual(filterByRange(rows, '', '2026-01-02').map((r) => r.id), ['a', 'b']);
  assert.deepEqual(filterByRange(rows, '2026-01-02', '').map((r) => r.id), ['b', 'c']);
  assert.deepEqual(filterByRange(rows).map((r) => r.id), ['a', 'b', 'c']);
});

test('多指标对比按来源、单位、样本分组，不同单位或样本不共用数值轴', () => {
  const g1 = metricGroup('std:a', {
    label: '示例指标A',
    records: [
      row('a1', '2026-01-01', 5),
      row('a2', '2026-01-02', 6),
      row('a3', '2026-01-03', 7),
      row('a4', '2026-01-03', 8),
    ],
  });
  const g2 = metricGroup('std:b', {
    label: '示例指标B',
    records: [row('b1', '2026-01-01', 1), row('b2', '2026-01-02', 2)],
  });
  const g3 = metricGroup('std:c', {
    label: '示例指标C',
    unit: 'g/L',
    records: [row('c1', '2026-01-01', 40), row('c2', '2026-01-02', 42)],
  });
  const g4 = metricGroup('std:d', {
    label: '示例指标D',
    detail: '尿液',
    records: [row('d1', '2026-01-01', 1), row('d2', '2026-01-02', 2)],
  });
  const g5 = metricGroup('std:e', {
    label: '示例定性项',
    records: [row('e1', '2026-01-01', null, { qualitative: '阴性' })],
  });
  const g6 = metricGroup('std:f', {
    label: '示例范围外项',
    records: [row('f1', '2025-12-01', 1)],
  });

  const result = buildCompareGroups(
    [g1, g2, g3, g4, g5, g6],
    ['std:a', 'std:b', 'std:c', 'std:d', 'std:e', 'std:f', 'missing', 'std:a'],
    '2026-01-01',
    '2026-01-03',
  );

  assert.equal(result.groups.length, 3);
  const serumMmol = result.groups.find((g) => g.unit === 'mmol/L' && g.specimen === '血清');
  assert.equal(serumMmol.series.length, 2);
  assert.deepEqual(serumMmol.series.map((s) => s.key).sort(), ['std:a', 'std:b']);
  const seriesA = serumMmol.series.find((s) => s.key === 'std:a');
  assert.equal(seriesA.recordCount, 4);
  assert.deepEqual(seriesA.points, [
    { date: '2026-01-01', value: 5 },
    { date: '2026-01-02', value: 6 },
  ]);
  assert.equal(seriesA.omitted.length, 2);
  assert.equal(seriesA.omittedDayCount, 1);

  const gUnit = result.groups.find((g) => g.unit === 'g/L');
  assert.equal(gUnit.specimen, '血清');
  assert.equal(gUnit.series.length, 1);
  const urine = result.groups.find((g) => g.specimen === '尿液');
  assert.equal(urine.series.length, 1);

  assert.deepEqual(
    result.skipped.map((s) => s.key).sort(),
    ['std:e', 'std:f'],
  );
  assert.match(result.skipped.find((s) => s.key === 'std:e').reason, /定性/);
  assert.match(result.skipped.find((s) => s.key === 'std:f').reason, /没有记录/);
});

test('对比曲线复用同日规则：时刻可靠互异取最后一次，先后未确定整日不画', () => {
  const g = metricGroup('std:t', {
    label: '示例同日项',
    records: [
      row('t1', '2026-02-01', 1, { observedAt: '2026-02-01T08:00' }),
      row('t2', '2026-02-01', 2, { observedAt: '2026-02-01T09:30' }),
      row('t3', '2026-02-02', 3, { observedAt: '2026-02-02T08:00' }),
      row('t4', '2026-02-02', 4, { observedAt: '2026-02-02T08:00' }),
    ],
  });
  const result = buildCompareGroups([g], ['std:t']);
  assert.equal(result.groups.length, 1);
  const series = result.groups[0].series[0];
  assert.deepEqual(series.points, [{ date: '2026-02-01', value: 2 }]);
  assert.equal(series.omitted.length, 2);
  assert.equal(series.omittedDayCount, 1);
});

test('范围摘要与超参考范围追踪统计条数、日数、均值并按同日规则判断最近一条', () => {
  const rows = [
    row('r1', '2026-03-01', 10, { low: 0, high: 5 }),
    row('r2', '2026-03-02', 2, { low: 0, high: 5 }),
    row('r3', '2026-03-02', 1, { low: 1.5, high: 5 }),
    row('r4', '2026-03-01', null, { qualitative: '阴阳性示例', low: 0, high: 5 }),
  ];
  const all = summarizeRange(rows, 'labs');
  assert.equal(all.count, 4);
  assert.equal(all.dayCount, 2);
  assert.equal(all.numericCount, 3);
  assert.equal(all.min, 1);
  assert.equal(all.max, 10);
  assert.ok(Math.abs(all.mean - 13 / 3) < 1e-9);
  assert.equal(all.outOfRangeTotal, 2);
  assert.equal(all.outOfRangeHigh, 1);
  assert.equal(all.outOfRangeLow, 1);
  assert.equal(all.latest, null);
  assert.equal(all.latestCandidates.length, 2);
  assert.deepEqual(all.latestCandidates.map((r) => r.id), ['r2', 'r3']);

  const timed = [
    row('s1', '2026-03-02', 2, { observedAt: '2026-03-02T08:00' }),
    row('s2', '2026-03-02', 4, { observedAt: '2026-03-02T09:00' }),
  ];
  const latest = summarizeRange(timed, 'labs', '2026-03-02', '2026-03-02');
  assert.equal(latest.count, 2);
  assert.equal(latest.latest.id, 's2');
  assert.equal(latest.latestCandidates.length, 0);

  const out = collectOutOfRange(rows, 'labs');
  assert.deepEqual(out.map((item) => [item.record.id, item.side]), [
    ['r3', 'low'],
    ['r1', 'high'],
  ]);
  const outOnly = collectOutOfRange(
    [
      row('o1', '2026-03-02', 7, { high: 5 }),
      row('o2', '2026-03-02', 8, { high: 5 }),
      row('o3', '2026-03-01', 1, { low: 2 }),
    ],
    'labs',
  );
  assert.deepEqual(outOnly.map((item) => item.record.id), ['o1', 'o2', 'o3']);
});

test('用药事件规范化：识别开始/停止/剂量变化，同日保持输入顺序，忽略无效日期', () => {
  assert.equal(classifyMedEventKind('start'), 'start');
  assert.equal(classifyMedEventKind('开始'), 'start');
  assert.equal(classifyMedEventKind('stop'), 'stop');
  assert.equal(classifyMedEventKind('停药'), 'stop');
  assert.equal(classifyMedEventKind('dose'), 'dose');
  assert.equal(classifyMedEventKind('剂量调整'), 'dose');
  assert.equal(classifyMedEventKind('note-only'), 'other');

  const raw = [
    { id: 'e1', medId: 'm1', date: '2026-03-05', kind: 'start', dose: '5mg', note: '虚构记录1' },
    { id: 'e2', medId: 'm1', date: '2026-03-05', kind: 'dose', dose: '10mg', note: '' },
    { id: 'e3', medId: 'm2', date: '2026-03-01', kind: 'stop', dose: '', note: '虚构记录2' },
    { id: 'bad', medId: 'm1', date: '2026/03/01', kind: 'start' },
    { id: '', medId: 'm2', date: '2026-03-10', kind: 'dose', dose: '20mg' },
    { id: 'bad2', medId: 'm1', date: '2026-02-30', kind: 'start' },
  ];
  const events = normalizeMedEvents(raw, [
    { id: 'm1', name: '示例药A' },
    { id: 'm2', name: '示例药B' },
  ]);
  assert.deepEqual(events.map((e) => e.date), ['2026-03-01', '2026-03-05', '2026-03-05', '2026-03-10']);
  assert.deepEqual(events.map((e) => e.id).slice(1, 3), ['e1', 'e2']);
  assert.equal(events[0].medName, '示例药B');
  assert.equal(events[0].type, 'stop');
  assert.equal(events[1].medName, '示例药A');
  assert.equal(events[1].type, 'start');
  assert.equal(events[2].type, 'dose');
  assert.equal(events[2].dose, '10mg');
  assert.equal(events[3].medName, '示例药B');
  assert.equal(events[3].dose, '20mg');
  assert.equal(normalizeMedEvents(undefined).length, 0);
});

test('用药标记时间范围与位置：范围外事件单独提示，位置按日期比例计算', () => {
  const events = normalizeMedEvents([
    { id: 'e0', medId: 'm', date: '2026-02-20', kind: 'start' },
    { id: 'e1', medId: 'm', date: '2026-03-01', kind: 'stop' },
    { id: 'e2', medId: 'm', date: '2026-03-05', kind: 'dose', dose: '示例剂量' },
    { id: 'e3', medId: 'm', date: '2026-03-11', kind: 'start' },
  ]);
  const bounds = { start: '2026-03-01', end: '2026-03-11' };
  const placed = placeMedEvents(events, bounds);
  assert.deepEqual(placed.markers.map((m) => [m.event.id, m.pct]), [
    ['e1', 0],
    ['e2', 40],
    ['e3', 100],
  ]);
  assert.deepEqual(placed.outside.map((e) => e.id), ['e0']);

  const records = [row('x', '2026-03-03', 1), row('y', '2026-03-08', 1)];
  assert.deepEqual(resolveMarkerBounds(records), { start: '2026-03-03', end: '2026-03-08' });
  assert.deepEqual(resolveMarkerBounds(records, '2026-03-01', '2026-03-11'), {
    start: '2026-03-01',
    end: '2026-03-11',
  });
  assert.equal(resolveMarkerBounds([], '', ''), null);
  const noBounds = placeMedEvents(events, null);
  assert.equal(noBounds.markers.length, 0);
  assert.equal(noBounds.outside.length, events.length);
});
