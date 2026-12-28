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

const { registerLeaveGuard, hasUnsavedDraft, leaveWithConfirm } = require('../src/lib/leaveGuard.ts');

test('leave guard allows navigation immediately without a guard or with a clean guard', () => {
  let calls = 0;
  assert.equal(hasUnsavedDraft(), false);
  assert.equal(leaveWithConfirm(() => { calls += 1; }), true);
  assert.equal(calls, 1);

  const unregister = registerLeaveGuard({
    isDirty: () => false,
    requestLeave: () => { throw new Error('clean guard must not ask'); },
  });
  assert.equal(hasUnsavedDraft(), false);
  assert.equal(leaveWithConfirm(() => { calls += 1; }), true);
  assert.equal(calls, 2);
  unregister();
  assert.equal(hasUnsavedDraft(), false);
});

test('dirty guard defers navigation until explicit discard and unregisters cleanly', () => {
  let calls = 0;
  let pending = null;
  let asks = 0;
  const unregister = registerLeaveGuard({
    isDirty: () => true,
    requestLeave: (proceed) => {
      asks += 1;
      pending = proceed;
    },
  });

  assert.equal(hasUnsavedDraft(), true);
  assert.equal(leaveWithConfirm(() => { calls += 1; }), false);
  assert.equal(calls, 0);
  assert.equal(asks, 1);
  assert.equal(typeof pending, 'function');

  pending();
  assert.equal(calls, 1);

  unregister();
  assert.equal(hasUnsavedDraft(), false);
  leaveWithConfirm(() => { calls += 1; });
  assert.equal(calls, 2);
  assert.equal(asks, 1);
});

test('switching member waits for explicit discard and keeps active member unchanged on cancel', async (t) => {
  const storage = new Map();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  let reloads = 0;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => { storage.set(key, String(value)); },
    },
  });
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { reload: () => { reloads += 1; } },
  });
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, '/api/runtime');
    return Response.json({ workspace: { id: 'synthetic', connected: true } });
  });

  const { loadRuntime, setRuntimeStatus } = require('../src/api/runtime.ts');
  const { loadActiveProfile, getActiveProfile, switchProfile } = require('../src/api/profile.ts');
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else delete globalThis.localStorage;
    if (originalLocation) Object.defineProperty(globalThis, 'location', originalLocation);
    else delete globalThis.location;
    setRuntimeStatus('checking');
  });

  await loadRuntime(new AbortController().signal);
  loadActiveProfile();
  assert.equal(getActiveProfile(), 'default');

  let pending = null;
  const unregister = registerLeaveGuard({
    isDirty: () => true,
    requestLeave: (proceed) => { pending = proceed; },
  });
  t.after(unregister);

  switchProfile('member-2');
  assert.equal(reloads, 0);
  assert.equal(storage.has('health-active-profile-v2:synthetic'), false);
  assert.equal(getActiveProfile(), 'default');
  assert.equal(typeof pending, 'function');

  // 明确放弃后才写入活动成员并重载
  pending();
  assert.equal(reloads, 1);
  assert.equal(storage.get('health-active-profile-v2:synthetic'), 'member-2');

  // 无守卫时直接切换
  unregister();
  switchProfile('member-3');
  assert.equal(reloads, 2);
  assert.equal(storage.get('health-active-profile-v2:synthetic'), 'member-3');
});
