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
  MED_STATUS,
  appendMedEvent,
  createMedEvent,
  isCurrentMedication,
  medEventsFor,
  medStatusConflict,
  medStatusLabel,
  normalizeMedEvents,
  normalizeMedStatus,
  removeMedEvent,
} = require('../src/features/meds/medEvents.ts');
const { visitDisplayLabels } = require('../src/features/meds/medVisit.ts');
const { medicalStream, recordCounts } = require('../src/features/records/recordsEvents.ts');

test('四种用药状态明确区分，历史处方与空白都不视为当前用药', () => {
  assert.deepEqual(
    MED_STATUS.map(([value]) => value),
    ['active', 'stopped', 'historical', 'unknown'],
  );
  assert.equal(medStatusLabel('active'), '正在服用');
  assert.equal(medStatusLabel('stopped'), '已停用');
  assert.equal(medStatusLabel('historical'), '历史处方');
  assert.equal(medStatusLabel(''), '不确定');
  assert.equal(normalizeMedStatus('history'), 'historical');
  assert.equal(isCurrentMedication({ status: 'active' }), true);
  assert.equal(isCurrentMedication({ status: 'historical' }), false);
  assert.equal(isCurrentMedication({ status: 'history' }), false);
  assert.equal(isCurrentMedication({ status: '' }), false);
});

test('事件按药品 id 隔离，非法数据忽略且不改写药品当前剂量', () => {
  const medications = [
    { id: 'med-a', name: '示例药A', dose: '5mg', status: 'active' },
    { id: 'med-b', name: '示例药B', dose: '10mg', status: 'historical' },
  ];
  const snapshot = {
    medications,
    organizer: {
      medEvents: [
        { id: 'e1', medId: 'med-a', date: '2026-03-01', kind: 'dose', dose: '10mg', note: '示例调整' },
        { id: 'e2', medId: 'med-b', date: '2026-02-01', kind: 'start', dose: '10mg', note: '' },
        { id: 'e3', medId: 'med-a', date: '2026-03-05', kind: 'reaction', dose: '', note: '示例反应' },
        { id: 'bad', medId: 'med-a', date: '2026-03-06', kind: 'other', dose: '', note: '' },
        { id: 'e4', medId: '', date: '2026-03-06', kind: 'stop', dose: '', note: '' },
      ],
    },
  };
  assert.deepEqual(
    medEventsFor(snapshot, 'med-a').map((event) => [event.id, event.kind]),
    [['e3', 'reaction'], ['e1', 'dose']],
  );
  assert.deepEqual(medEventsFor(snapshot, 'med-b').map((event) => event.id), ['e2']);
  assert.equal(normalizeMedEvents({ not: 'array' }).length, 0);
  assert.equal(medications[0].dose, '5mg');
});

test('追加与删除事件返回新数组，并按当前快照隔离其他成员与药品', () => {
  const snapshot = {
    organizer: {
      medEvents: [{ id: 'old', medId: 'med-a', date: '2026-03-01', kind: 'start', dose: '', note: '' }],
      other: { keep: true },
    },
  };
  const before = structuredClone(snapshot);
  const created = createMedEvent({ id: 'new', medId: 'med-a', date: '2026-03-02', kind: 'stop', note: '示例停药' });
  const added = appendMedEvent(snapshot, created);
  assert.deepEqual(added.map((event) => event.id), ['old', 'new']);
  assert.deepEqual(snapshot, before);

  const anotherMember = { organizer: { medEvents: [{ id: 'm2', medId: 'med-a', date: '2026-03-03', kind: 'dose', dose: '2mg', note: '' }] } };
  const removed = removeMedEvent(anotherMember, 'med-a', 'old');
  assert.deepEqual(removed.map((event) => event.id), ['m2']);
  const isolated = removeMedEvent(snapshot, 'med-b', 'old');
  assert.deepEqual(isolated.map((event) => event.id), ['old']);
});

test('same-day visits are distinguishable by hospital, department, known time or fallback summary/id', () => {
  const labels = visitDisplayLabels([
    { id: 'v-a', date: '2026-12-26', visitType: '门诊', hospital: '示例甲医院', department: '内科', time: '09:20' },
    { id: 'v-b', date: '2026-12-26', visitType: '门诊', hospital: '示例乙医院', department: '骨科' },
    { id: 'v-c', date: '2026-12-27', visitType: '门诊', hospital: '', department: '', chief: '复诊看结果' },
    { id: 'visit-abcd1234', date: '2026-12-28', visitType: '门诊' },
  ]);
  assert.match(labels.get('v-a'), /示例甲医院/);
  assert.match(labels.get('v-a'), /内科/);
  assert.match(labels.get('v-a'), /09:20/);
  assert.match(labels.get('v-a'), /同日第 1\/2 条/);
  assert.match(labels.get('v-b'), /示例乙医院/);
  assert.match(labels.get('v-b'), /骨科/);
  assert.match(labels.get('v-b'), /同日第 2\/2 条/);
  assert.notEqual(labels.get('v-a'), labels.get('v-b'));
  assert.match(labels.get('v-c'), /复诊看结果/);
  assert.match(labels.get('visit-abcd1234'), /1234/);
});

test('active medication with a past stop date or inverted dates reports a contradiction', () => {
  assert.equal(medStatusConflict({ status: 'active', startDate: '2026-12-01', endDate: '' }, '2026-12-28'), '');
  assert.match(
    medStatusConflict({ status: 'active', startDate: '2026-12-01', endDate: '2026-12-15' }, '2026-12-28'),
    /早于今天 2026-12-28/,
  );
  assert.match(
    medStatusConflict({ status: 'active', startDate: '2026-12-20', endDate: '2026-12-15' }, '2026-12-28'),
    /早于开始日期/,
  );
  assert.equal(
    medStatusConflict({ status: 'stopped', startDate: '2026-12-01', endDate: '2026-12-15' }, '2026-12-28'),
    '',
  );
});

test('时间线保留药品条目并显示新的状态分类，不把历史处方当作在服', () => {
  const data = {
    labs: [], reports: [], visits: [], weights: [], vitals: [], symptoms: [], sleepLogs: [],
    medications: [
      { id: 'med-a', name: '示例药A', dose: '5mg', status: 'historical', startDate: '2025-01-01', createdAt: 1 },
      { id: 'med-b', name: '示例药B', dose: '2mg', status: '', startDate: '2026-01-01', createdAt: 2 },
    ],
  };
  const stream = medicalStream(data).filter((event) => event.kind === 'med');
  assert.equal(stream.length, 2);
  assert.match(stream[0].meta, /历史处方/);
  assert.doesNotMatch(stream[0].meta, /正在服用/);
  assert.match(stream[1].meta, /不确定/);
  assert.equal(recordCounts(data, { t: 'med', q: '', from: '', to: '', p: 1 }).med, 2);
});
