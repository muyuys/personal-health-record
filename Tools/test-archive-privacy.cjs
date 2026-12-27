// node Tools/test-archive-privacy.cjs
// 检查默认档案本身，避免把个人信息写入测试的黑名单。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

for (const file of ['assets/data.js', 'frontend/public/assets/data.js']) {
  const source = fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');
  const context = { window: {} };
  const archive = vm.runInNewContext(source + '\nARCHIVE', context, { filename: file });
  if (file.startsWith('frontend/')) assert.equal(context.window.ARCHIVE, archive);
  const { profile, weight, statuses, medInfo, ...records } = JSON.parse(JSON.stringify(archive));
  assert.deepEqual(records, {
    updated: '', issues: [], timeline: [], todos: [],
    meds: { current: [], history: [], note: '' }
  }, file);
  assert.ok(profile.fields.length && statuses.pending, file);
  for (const field of profile.fields) {
    assert.deepEqual(field, { k: field.k, v: '未记录', ok: false }, file);
  }
  for (const [key, value] of Object.entries(profile)) {
    if (key !== 'fields') assert.ok(value === '' || value === null, file + ' profile.' + key);
  }
  const { rules, ...goals } = weight;
  assert.deepEqual(goals, { start: null, target: null, startDate: '', stageTarget: '', kcal: '' }, file);
  console.log('PASS', file);
}
