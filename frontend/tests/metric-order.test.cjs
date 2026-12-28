const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

// Load the same TypeScript modules Vite bundles, with no service or database.
require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  module._compile(outputText, filename);
};

const {
  compareMeasurements,
  reliableMeasurementTime,
  sortMeasurements,
  pickLatestMeasurement,
  unambiguousDailySeries,
  uncertainSameDayLabIds,
} = require('../src/lib/measurementOrder.ts');
const { collectLabsStd } = require('../src/features/metrics/labsStd.ts');

function loadHealthMetrics() {
  const source = fs.readFileSync(path.join(__dirname, '../public/assets/metrics.js'), 'utf8');
  const sandbox = { module: { exports: {} } };
  vm.runInNewContext(source, sandbox, { filename: 'metrics.js' });
  return sandbox.module.exports;
}
const HealthMetrics = loadHealthMetrics();

const DATE = '2026-03-17';

function labRow(id, props = {}) {
  return {
    id,
    date: DATE,
    category: '糖代谢',
    name: '葡萄糖',
    value: 10.1,
    unit: 'mmol/L',
    low: null,
    high: null,
    qualitative: '',
    flag: '',
    source: '合成来源A',
    note: '',
    reportId: '',
    ...props,
  };
}

function mapped(id, props = {}) {
  const value = props.value === undefined ? 10.1 : props.value;
  return labRow(id, {
    analyteId: 'glucose',
    stdStatus: 'ok',
    stdName: '葡萄糖',
    stdCategory: '糖代谢',
    baseUnit: 'mmol/L',
    valueStd: typeof value === 'number' ? value : null,
    effLowStd: null,
    effHighStd: null,
    ...props,
  });
}

test('same-day labs without reliable time stay side by side and never pick one or a delta', () => {
  const labs = [
    mapped('z-first', { value: 10.1, observedAt: DATE, createdAt: 100, source: '合成来源A' }),
    mapped('a-second', { value: 8.3, observedAt: DATE, createdAt: 999, source: '合成来源B' }),
  ];
  const group = collectLabsStd(labs, [])[0];
  assert.equal(group.label, '葡萄糖');
  assert.equal(group.records.length, 2);
  assert.deepEqual(Array.from(group.records, (r) => r.value), [10.1, 8.3]);
  assert.deepEqual(Array.from(group.records, (r) => r.source), ['合成来源A', '合成来源B']);
  assert.equal(group.records[0].rawUnit, 'mmol/L');

  // 列表/索引/汇总都不能任选一条作为「最近」，两条同日并列。
  const pick = pickLatestMeasurement(group.records, 'labs');
  assert.equal(pick.latest, null);
  assert.deepEqual(Array.from(pick.candidates, (r) => r.value), [10.1, 8.3]);

  const sum = HealthMetrics.summary(group.records);
  assert.equal(sum.latest, null);
  assert.equal(sum.previous, null);
  assert.equal(sum.delta, null);
  assert.deepEqual(Array.from(sum.latestCandidates, (r) => r.value), [10.1, 8.3]);
  assert.deepEqual([sum.min, sum.max], [8.3, 10.1]);

  // 搜索结果排序同样两条都保留，且不借 id / createdAt 重排同日无时刻记录。
  const searchOrder = sortMeasurements(labs, 'desc', 'labs');
  assert.deepEqual(Array.from(searchOrder, (r) => r.value), [10.1, 8.3]);
  assert.deepEqual(new Set(Array.from(searchOrder, (r) => r.id)), new Set(['z-first', 'a-second']));
  assert.equal(compareMeasurements(labs[0], labs[1], 'labs'), 0);
});

test('reliable unequal observedAt times sort and compare; equal or invalid times stay unknown', () => {
  const timedLabs = [
    mapped('late', { value: 8.3, observedAt: DATE + 'T09:20:00+08:00' }),
    mapped('early', { value: 10.1, observedAt: DATE + 'T07:05:10+08:00' }),
  ];
  const group = collectLabsStd(timedLabs, [])[0];
  assert.deepEqual(Array.from(group.records, (r) => [r.id, r.value, r.observedAt]), [
    ['early', 10.1, DATE + 'T07:05:10+08:00'],
    ['late', 8.3, DATE + 'T09:20:00+08:00'],
  ]);
  assert.equal(reliableMeasurementTime(group.records[0], 'labs'), '07:05');
  assert.equal(reliableMeasurementTime(group.records[1], 'labs'), '09:20');

  const sum = HealthMetrics.summary(group.records);
  assert.equal(sum.latest.id, 'late');
  assert.equal(sum.latestCandidates.length, 0);
  assert.equal(sum.previous.id, 'early');
  assert.equal(sum.delta, -1.8);
  assert.deepEqual(Array.from(sortMeasurements(timedLabs, 'desc', 'labs'), (r) => r.id), ['late', 'early']);

  // 同一分钟（08:00）不算「可靠不相等时分」，仍为并列。
  const equal = collectLabsStd([
    mapped('e1', { value: 10.1, observedAt: DATE + 'T08:00:00+08:00' }),
    mapped('e2', { value: 8.3, observedAt: DATE + 'T08:00:30+08:00' }),
  ], [])[0];
  const equalSum = HealthMetrics.summary(equal.records);
  assert.equal(equalSum.latest, null);
  assert.equal(equalSum.delta, null);
  assert.equal(equalSum.latestCandidates.length, 2);

  // 仅日期、日期不一致或非法 HH:mm 都不能冒充采样时刻。
  assert.equal(reliableMeasurementTime({ date: DATE, observedAt: DATE }, 'labs'), null);
  assert.equal(reliableMeasurementTime({ date: DATE, observedAt: '2026-03-18T08:00:00+08:00' }, 'labs'), null);
  assert.equal(reliableMeasurementTime({ date: DATE, measuredTime: '08:05' }, 'vitals'), '08:05');
  assert.equal(reliableMeasurementTime({ date: DATE, measuredTime: '8:05' }, 'vitals'), null);
  assert.equal(reliableMeasurementTime({ date: DATE, measuredTime: '24:00' }, 'vitals'), null);
  assert.equal(reliableMeasurementTime({ date: DATE, measuredTime: '08:05', createdAt: 5 }, 'weights'), null);
});

test('metrics.js uses Vital.measuredTime for vitals, keeps zero/comparator/qualitative/unit, ignores id and createdAt', () => {
  const data = {
    vitals: [
      {
        id: 'zz-late', date: DATE, systolic: 120, diastolic: null, pulse: null, temperature: null,
        spo2: null, glucose: null, glucoseTag: '', measuredTime: '09:30', createdAt: 1, note: '复测',
      },
      {
        id: 'aa-early', date: DATE, systolic: 130, diastolic: null, pulse: null, temperature: null,
        spo2: null, glucose: 0, glucoseTag: 'fasting', measuredTime: '08:15', createdAt: 999, note: '',
      },
    ],
    weights: [
      { id: 'z-weight', date: DATE, kg: 70, createdAt: 1 },
      { id: 'a-weight', date: DATE, kg: 72, createdAt: 999 },
    ],
    labs: [
      {
        id: 'l0', date: DATE, category: '其他', name: '空腹血糖', value: 0, unit: 'mmol/L',
        low: 0, high: 6, qualitative: '', flag: '', comparator: '<=', note: '', source: '合成检验', reportId: '',
      },
      {
        id: 'lq', date: DATE, category: '其他', name: '隐血', value: null, unit: '', low: null, high: null,
        qualitative: '阴性', flag: '', note: '', source: '合成检验', reportId: '',
      },
    ],
  };
  const groups = HealthMetrics.collect(data);
  const find = (label) => groups.find((g) => g.label === label);

  const bp = find('收缩压');
  assert.deepEqual(Array.from(bp.records, (r) => [r.value, r.measuredTime]), [[130, '08:15'], [120, '09:30']]);
  const bpSum = HealthMetrics.summary(bp.records);
  assert.equal(bpSum.latest.value, 120);
  assert.equal(bpSum.latest.measuredTime, '09:30');
  assert.equal(bpSum.previous.value, 130);
  assert.equal(bpSum.delta, -10);

  const glucose = find('血糖');
  assert.equal(glucose.detail, '空腹');
  assert.equal(glucose.records.length, 1);
  assert.equal(glucose.records[0].value, 0);
  const glucoseSum = HealthMetrics.summary(glucose.records);
  assert.equal(glucoseSum.latest.value, 0);
  assert.equal(glucoseSum.min, 0);
  assert.equal(glucoseSum.max, 0);

  const weight = find('体重');
  assert.deepEqual(Array.from(weight.records, (r) => r.value), [70, 72]);
  const weightSum = HealthMetrics.summary(weight.records);
  assert.equal(weightSum.latest, null);
  assert.equal(weightSum.delta, null);
  assert.deepEqual(Array.from(weightSum.latestCandidates, (r) => r.value), [70, 72]);

  const labZero = find('空腹血糖');
  assert.equal(labZero.unit, 'mmol/L');
  assert.equal(labZero.records[0].value, 0);
  assert.equal(labZero.records[0].comparator, '<=');
  assert.equal(labZero.records[0].qualitative, '');

  const labQual = find('隐血');
  assert.equal(labQual.records[0].value, null);
  assert.equal(labQual.records[0].qualitative, '阴性');

  // 非法 measuredTime 不能按字符串冒充时刻；两条仍并列。
  const invalidTimes = HealthMetrics.collect({
    vitals: [
      { id: 'z', date: DATE, systolic: 100, measuredTime: '25:00', createdAt: 1 },
      { id: 'a', date: DATE, systolic: 110, measuredTime: '10:00', createdAt: 999 },
    ],
  }).find((g) => g.label === '收缩压');
  const invalidSum = HealthMetrics.summary(invalidTimes.records);
  assert.deepEqual(Array.from(invalidTimes.records, (r) => r.value), [100, 110]);
  assert.equal(invalidSum.latest, null);
  assert.equal(invalidSum.delta, null);
});

test('labsStd retains comparator, numeric zero, qualitative and unit', () => {
  const groups = collectLabsStd([
    mapped('zero', { value: 0, comparator: '<=', observedAt: DATE }),
    mapped('greater', { value: 5, comparator: '>', observedAt: DATE + 'T10:00:00' }),
    labRow('qual', {
      analyteId: '', stdStatus: '', stdName: '', stdCategory: '', name: '隐血',
      category: '其他', value: null, valueStd: null, qualitative: '阴性', unit: '',
    }),
  ], []);
  const glucose = groups.find((g) => g.label === '葡萄糖');
  assert.equal(glucose.unit, 'mmol/L');
  assert.deepEqual(Array.from(glucose.records, (r) => [r.id, r.value, r.comparator, r.rawUnit]), [
    ['zero', 0, '<=', 'mmol/L'],
    ['greater', 5, '>', 'mmol/L'],
  ]);
  const occult = groups.find((g) => g.label === '隐血');
  assert.equal(occult.records[0].value, null);
  assert.equal(occult.records[0].qualitative, '阴性');
});

test('daily chart takes the last reliable distinct same-day value and omits uncertain or repeated-time days', () => {
  const series = unambiguousDailySeries([
    { id: 'd1-a', date: '2026-03-17', value: 10.1, observedAt: DATE + 'T08:00' },
    { id: 'd1-b', date: '2026-03-17', value: 8.3, observedAt: DATE + 'T09:00' },
    { id: 'd2', date: '2026-03-18', value: 9.0 },
    { id: 'd3-a', date: '2026-03-19', value: 7.0 },
    { id: 'd3-b', date: '2026-03-19', value: 7.5 },
    { id: 'd4-a', date: '2026-03-20', value: 6.0, observedAt: '2026-03-20T07:00' },
    { id: 'd4-b', date: '2026-03-20', value: 6.5, observedAt: '2026-03-20T07:00' },
  ], (r) => r.value, 'labs');
  assert.deepEqual(series.points, [
    { date: '2026-03-17', value: 8.3 },
    { date: '2026-03-18', value: 9.0 },
  ]);
  assert.deepEqual(
    Array.from(series.omitted, (r) => r.id).sort(),
    ['d3-a', 'd3-b', 'd4-a', 'd4-b'],
  );
});

test('lab search marks same test/unit/day records as uncertain only when order is unknown', () => {
  const labs = [
    labRow('a', { stdName: '白细胞', name: '白细胞', unit: '10^9/L', observedAt: DATE, source: '来源A' }),
    labRow('b', { stdName: '白细胞', name: '白细胞', unit: '10^9/L', observedAt: DATE, source: '来源B' }),
    labRow('other-unit', { stdName: '白细胞', name: '白细胞', unit: '/uL', observedAt: DATE }),
    labRow('c', { stdName: '白细胞', name: '白细胞', unit: '10^9/L', date: '2026-03-18', observedAt: '2026-03-18T08:00:00' }),
    labRow('d', { stdName: '白细胞', name: '白细胞', unit: '10^9/L', date: '2026-03-18', observedAt: '2026-03-18T09:00:00' }),
  ];
  assert.deepEqual(Array.from(uncertainSameDayLabIds(labs)).sort(), ['a', 'b']);
});
