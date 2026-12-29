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

const medLifecycle = require('../src/features/meds/medLifecycle.ts');
const aiQuickTasks = require('../src/features/assistant/aiQuickTasks.ts');
const draftMod = require('../src/features/daily/useMemoryDraft.ts');

test('统一用药状态判断：暂停药品被标记为 paused 且不计入当前在服', () => {
  const meds = [
    { id: 'm1', name: '阿司匹林', status: 'active', dose: '100mg' },
    { id: 'm2', name: '二甲双胍', status: 'active', dose: '500mg' },
    { id: 'm3', name: '已停药', status: 'stopped', dose: '10mg' },
  ];
  const events = [
    { id: 'e1', medId: 'm1', kind: 'pause', date: '2026-12-20' },
  ];
  assert.equal(medLifecycle.effectiveMedStatus(meds[0], events), 'paused');
  assert.equal(medLifecycle.effectiveMedStatusLabel(meds[0], events), '已暂停');
  assert.equal(medLifecycle.effectiveMedStatus(meds[1], events), 'active');
  assert.equal(medLifecycle.effectiveMedStatusLabel(meds[1], events), '在服');

  const active = medLifecycle.getActiveMedications(meds, events);
  assert.deepEqual(active.map((m) => m.id), ['m2']);
});

test('AI 复诊准备快捷任务：不再将暂停药品标为在服', () => {
  const snap = {
    visits: [],
    reports: [],
    labs: [],
    vitals: [],
    symptoms: [],
    weights: [],
    allergies: [],
    familyHistory: [],
    todoItems: [],
    done: {},
    medications: [
      { id: 'm-paused', name: '合成降压药A', status: 'active', dose: '5mg', frequency: '每日一次', startDate: '2026-01-01' },
    ],
    organizer: {
      medEvents: [
        { id: 'e-p1', medId: 'm-paused', kind: 'pause', date: '2026-12-10' },
      ],
    },
  };
  const payload = aiQuickTasks.buildQuickTaskPrompt('prep_visit', snap);
  assert.ok(payload.question.includes('已暂停'), '暂停药品应标注为已暂停');
  assert.ok(!payload.question.includes('合成降压药A 5mg 每日一次 在服'), '不应将暂停药品标为在服');
});

test('草稿写入超出 sessionStorage 配额时返回明确告警而非静默吞掉', () => {
  const prevWindow = global.window;
  global.window = {
    sessionStorage: {
      getItem: () => null,
      removeItem: () => {},
      setItem: () => {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      },
    },
  };
  try {
    const res = draftMod.writeMemoryDraft('import_big', { raw: 'x'.repeat(100) }, true);
    assert.equal(res.ok, false);
    assert.equal(res.quotaExceeded, true);
    assert.ok(typeof res.warning === 'string' && res.warning.includes('存储空间不足'));
  } finally {
    global.window = prevWindow;
  }
});
