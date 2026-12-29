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

const cardMod = require('../src/features/me/healthCardModel.ts');
const privacyMod = require('../src/features/common/privacyMode.ts');

test('个人健康概览卡：聚合全部模块并排除已暂停药品，支持按需隐藏模块渲染打印 HTML', () => {
  const snap = {
    profileOverrides: { '姓名／称呼': '合成用户A', '出生日期': '1990-01-01' },
    visits: [{ id: 'v1', date: '2026-06-01', hospital: '仁济医院', diagnosis: '高血压' }],
    allergies: [{ id: 'a1', name: '青霉素', severity: 'critical', reaction: '皮疹' }],
    surgeries: [{ id: 's1', date: '2020-05-01', name: '阑尾切除术', hospital: '协和医院' }],
    medications: [
      { id: 'm1', name: '氨氯地平', status: 'active', dose: '5mg', frequency: '每日一次' },
      { id: 'm2', name: '暂停药品X', status: 'active', dose: '10mg' },
    ],
    weights: [{ id: 'w1', date: '2026-12-01', kg: 70 }],
    organizer: {
      medEvents: [{ id: 'e1', medId: 'm2', kind: 'pause', date: '2026-12-10' }],
      healthCard: {
        bloodType: 'O型',
        precautions: '青霉素禁忌',
        emergencyContacts: [{ name: '家属A', relation: '配偶', phone: '13800000000' }],
      },
    },
  };

  const card = cardMod.buildHealthOverviewCard(snap, '合成用户A');
  assert.deepEqual(card.medications.map((m) => m.name), ['氨氯地平']);
  assert.equal(card.conditions[0], '高血压');
  assert.equal(card.allergies[0].severity, '危急');
  assert.equal(card.emergencyContacts.length, 1);

  const html = cardMod.renderHealthCardHtml(card, { ...cardMod.DEFAULT_CARD_SECTIONS, emergency: false });
  assert.ok(html.includes('氨氯地平'));
  assert.ok(!html.includes('13800000000'), '关闭紧急联系人模块时打印 HTML 不应包含电话');
});

test('隐私保护模式：口令锁定/解锁、导出脱敏、合成演示数据隔离', () => {
  privacyMod.setSessionPin('2468');
  privacyMod.lockSession();
  assert.equal(privacyMod.getPrivacyState().locked, true);
  assert.equal(privacyMod.unlockSession('0000'), false);
  assert.equal(privacyMod.getPrivacyState().locked, true);
  assert.equal(privacyMod.unlockSession('2468'), true);
  assert.equal(privacyMod.getPrivacyState().locked, false);

  const rawSnap = {
    profileOverrides: { '姓名／称呼': '真实姓名', '出生日期': '1988-08-08' },
    visits: [{ id: 'v1', date: '2026-01-01', hospital: '真实医院', doctor: '张医生', note: '私密备注' }],
    reports: [{ id: 'r1', date: '2026-01-01', hospital: '真实医院', note: '报告备注' }],
    organizer: { healthCard: { emergencyContacts: [{ name: '家人', phone: '13911112222' }] } },
  };
  const masked = privacyMod.desensitizeSnapshotForExport(rawSnap, {
    maskName: true,
    maskHospital: true,
    maskDoctor: true,
    maskNotes: true,
    maskEmergency: true,
  });
  assert.equal(masked.profileOverrides['姓名／称呼'], '已脱敏');
  assert.equal(masked.visits[0].hospital, '某医院（已脱敏）');
  assert.equal(masked.visits[0].doctor, '某医生（已脱敏）');
  assert.equal(masked.visits[0].note, '（备注已脱敏）');
  assert.deepEqual(masked.organizer.healthCard.emergencyContacts, []);
  // 原对象未被修改
  assert.equal(rawSnap.profileOverrides['姓名／称呼'], '真实姓名');

  const demo = privacyMod.buildSyntheticDemoSnapshot();
  assert.ok(demo.visits.length > 0 && demo.labs.length > 0);
});
