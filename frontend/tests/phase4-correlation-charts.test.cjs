const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  module._compile(outputText, filename);
};

const corr = require('../src/features/metrics/eventCorrelation.ts');

test('事件关联分析：用药前后指标对比、就诊前后症状变化、异常期间事件与两时段对比均带非因果声明', () => {
  const snap = {
    labs: [
      { id: 'l1', date: '2026-01-10', name: '低密度脂蛋白', value: 4.2, unit: 'mmol/L', high: 3.4, flag: 'H' },
      { id: 'l2', date: '2026-03-15', name: '低密度脂蛋白', value: 2.8, unit: 'mmol/L', high: 3.4, flag: 'N' },
      { id: 'l3', date: '2026-01-12', name: '低密度脂蛋白', value: 160, unit: 'mg/dL', flag: 'H' }, // 不同单位应被排除
    ],
    visits: [
      { id: 'v1', date: '2026-01-15', hospital: '仁济医院', department: '心内科', diagnosis: '血脂异常' },
    ],
    medications: [
      { id: 'm1', name: '他汀A', status: 'active', startDate: '2026-01-15' },
    ],
    symptoms: [
      { id: 's1', date: '2026-01-10', part: '头晕', severity: 6, note: '偶发' },
      { id: 's2', date: '2026-01-25', part: '头晕', severity: 2, note: '明显减轻' },
    ],
    organizer: {
      medEvents: [{ id: 'e1', medId: 'm1', kind: 'start', date: '2026-01-15', note: '开始服药' }],
    },
  };

  // 1. 用药前后同单位对比（不混入 mg/dL）
  const medRes = corr.compareMetricAroundMedEvent(snap.labs, '低密度脂蛋白', 'mmol/L', '2026-01-15', '开始他汀A', 90);
  assert.equal(medRes.beforeCount, 1);
  assert.equal(medRes.beforeAvg, 4.2);
  assert.equal(medRes.afterCount, 1);
  assert.equal(medRes.afterAvg, 2.8);
  assert.equal(medRes.deltaAvg, -1.4);
  assert.ok(medRes.disclaimer.includes('不自动推断疗效或因果关系'));

  // 2. 就诊前后症状变化
  const visitRes = corr.compareSymptomsAroundVisit(snap.symptoms, snap.visits[0], 30);
  assert.equal(visitRes.beforeCount, 1);
  assert.equal(visitRes.beforeAvgSeverity, 6);
  assert.equal(visitRes.afterCount, 1);
  assert.equal(visitRes.afterAvgSeverity, 2);

  // 3. 异常期间相关事件
  const abnRes = corr.eventsDuringAbnormalPeriod(snap, '低密度脂蛋白', 14);
  assert.equal(abnRes.abnormalCount, 2);
  assert.ok(abnRes.relatedEvents.some((e) => e.kind === 'visit'));
  assert.ok(abnRes.relatedEvents.some((e) => e.kind === 'med_event'));
  assert.ok(abnRes.relatedEvents.some((e) => e.kind === 'symptom'));

  // 4. 自定义两时段对比
  const perRes = corr.compareCustomPeriods(snap, '低密度脂蛋白', 'mmol/L', '2026-01-01', '2026-01-31', '2026-03-01', '2026-03-31');
  assert.equal(perRes.periodA.metricAvg, 4.2);
  assert.equal(perRes.periodB.metricAvg, 2.8);
  assert.equal(perRes.deltaAvg, -1.4);
});
