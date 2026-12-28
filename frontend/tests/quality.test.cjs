const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

// 与现有前端单测一致：直接加载 TypeScript 纯逻辑模块，不启动服务或数据库。
require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  module._compile(outputText, filename);
};

const {
  analyzeArchiveQuality,
  attachmentFindings,
  collectAttachmentTargets,
  inspectAttachmentRef,
  isValidISODate,
  resolveAttachmentUrl,
  runQualityCheck,
  verifyAttachments,
} = require('../src/features/settings/QualityCheck.ts');

const env = { origin: 'https://local.example', workspaceId: 'ws-demo', profileId: 'member-1' };

function snapshot(overrides = {}) {
  return {
    snapshotVersion: 'rev-demo-1',
    labs: [],
    reports: [],
    visits: [],
    ...overrides,
  };
}

function visit(id, date, overrides = {}) {
  return {
    id,
    date,
    visitType: '门诊',
    department: '内科',
    hospital: '示例医院',
    doctor: '',
    chief: '示例主诉',
    diagnosis: '',
    summary: '',
    note: '',
    reportId: '',
    createdAt: 1,
    ...overrides,
  };
}

function report(id, date, overrides = {}) {
  return {
    id,
    date,
    title: '血常规',
    panel: '血常规',
    specimen: '全血',
    hospital: '示例医院',
    note: '',
    createdAt: 1,
    ...overrides,
  };
}

function lab(id, date, name, overrides = {}) {
  return {
    id,
    date,
    category: '血常规',
    name,
    value: 10,
    unit: 'g/L',
    low: null,
    high: null,
    qualitative: '',
    flag: '',
    source: '',
    note: '',
    reportId: '',
    ...overrides,
  };
}

test('duplicate visits, reports and labs are reported with concrete records and cautious retest wording', () => {
  const data = snapshot({
    visits: [
      visit('v1', '2026-05-01'),
      visit('v2', '2026-05-01'),
      visit('v3', '2026-05-01', { department: '外科' }),
    ],
    reports: [
      report('r1', '2026-05-01'),
      report('r2', '2026-05-01'),
      report('r3', '2026-05-01', { hospital: '另一示例医院' }),
    ],
    labs: [
      lab('l1', '2026-05-01', '血红蛋白', { reportId: 'r1', value: 120 }),
      lab('l2', '2026-05-01', '血红蛋白', { reportId: 'r1', value: 120 }),
      lab('l3', '2026-05-01', '血红蛋白', { value: 120, observedAt: '2026-05-01T08:00:00+08:00' }),
      lab('l4', '2026-05-01', '血红蛋白', { value: 120, observedAt: '2026-05-01T10:00:00+08:00' }),
      lab('l5', '2026-05-01', '血红蛋白', { value: 118 }),
      lab('l6', '2026-05-01', '血红蛋白', { value: 121 }),
    ],
  });
  const before = JSON.stringify(data);
  const findings = analyzeArchiveQuality(data);
  assert.equal(JSON.stringify(data), before, 'quality analysis must not mutate the snapshot');

  const dupVisits = findings.filter((f) => f.category === 'duplicateVisit');
  assert.equal(dupVisits.length, 1);
  assert.match(dupVisits[0].title, /疑似重复就诊/);
  assert.deepEqual(dupVisits[0].records.map((r) => r.id), ['v1', 'v2']);
  assert.ok(dupVisits[0].records.every((r) => r.source.includes('visits[') && r.location.includes('就诊详情')));
  assert.equal(dupVisits[0].records[0].href, '#/visit/v1');
  assert.match(dupVisits[0].source, /visits/);
  assert.ok(!dupVisits[0].records.some((r) => r.id === 'v3'));

  const dupReports = findings.filter((f) => f.category === 'duplicateReport');
  assert.equal(dupReports.length, 1);
  assert.match(dupReports[0].title, /疑似重复报告/);
  assert.deepEqual(dupReports[0].records.map((r) => r.id), ['r1', 'r2']);
  assert.ok(dupReports[0].records[0].title.includes('第 1/2 份'));
  assert.ok(dupReports[0].records[1].title.includes('第 2/2 份'));
  assert.ok(dupReports[0].records.every((r) => r.source.includes('reports[') && r.href.startsWith('#/reports?')));
  assert.ok(!dupReports[0].records.some((r) => r.id === 'r3'));

  const dupLabs = findings.filter((f) => f.category === 'duplicateLab');
  const sameReport = dupLabs.find((f) => f.records.every((r) => ['l1', 'l2'].includes(r.id)));
  assert.ok(sameReport);
  assert.match(sameReport.title, /同一报告内疑似重复检验/);
  assert.equal(sameReport.severity, 'check');
  assert.match(sameReport.hint, /不会自动合并或修改/);
  assert.ok(sameReport.records.every((r) => r.href.startsWith('#/labs-all?name=')));

  const retest = dupLabs.find((f) => f.records.every((r) => ['l3', 'l4'].includes(r.id)));
  assert.ok(retest);
  assert.match(retest.title, /复测请核对/);
  assert.equal(retest.severity, 'notice');
  assert.match(retest.hint, /不判定为错误/);
  assert.match(retest.hint, /08:00、10:00/);
  assert.ok(!dupLabs.some((f) => f.records.some((r) => ['l5', 'l6'].includes(r.id))), 'different values are not duplicates');
});

test('unit inconsistency flags mixed units and unconverted units without false alarms for equivalent spellings', () => {
  const data = snapshot({
    labs: [
      lab('u1', '2026-05-02', '葡萄糖', { category: '生化', unit: 'mmol/L', value: 5 }),
      lab('u2', '2026-05-02', '葡萄糖', { category: '生化', unit: 'mg/dL', value: 90 }),
      lab('c1', '2026-05-02', '肌酐', { category: '生化', unit: 'µmol/L', value: 70 }),
      lab('c2', '2026-05-02', '肌酐', { category: '生化', unit: 'umol/L', value: 72 }),
      lab('x1', '2026-05-02', '某标准指标', {
        category: '生化',
        unit: 'mg/dL',
        value: 3,
        analyteId: 'analyte-demo',
        stdName: '某标准指标',
        baseUnit: 'g/L',
        stdStatus: 'unit_unconverted',
      }),
      lab('m1', '2026-05-02', '尿酸', { category: '生化', unit: '', value: 300 }),
      lab('m2', '2026-05-02', '尿酸', { category: '生化', unit: '—', value: 301 }),
    ],
  });
  const findings = analyzeArchiveQuality(data);
  const unitFindings = findings.filter((f) => f.category === 'unit');
  const glucose = unitFindings.find((f) => f.records.some((r) => r.id === 'u1'));
  assert.ok(glucose);
  assert.match(glucose.summary, /mmol\/L/);
  assert.match(glucose.summary, /mg\/dL/);
  assert.deepEqual(glucose.records.map((r) => r.id), ['u1', 'u2']);
  assert.ok(!unitFindings.some((f) => f.records.some((r) => r.id === 'c1')), 'µmol/L and umol/L are equivalent');

  const unconverted = unitFindings.find((f) => f.records.some((r) => r.id === 'x1'));
  assert.ok(unconverted);
  assert.match(unconverted.title, /未能换算/);
  assert.match(unconverted.summary, /g\/L/);

  const missing = findings.filter((f) => f.category === 'missing');
  assert.ok(missing.some((f) => f.records.some((r) => r.id === 'm1' || r.id === 'm2') && /单位/.test(f.summary)));
});

test('time conflicts cover observedAt mismatch, malformed time and linked record date differences', () => {
  const data = snapshot({
    visits: [visit('v-time', '2026-05-04', { reportIds: ['rp-late'], reportId: 'rp-late' })],
    reports: [
      report('rp-late', '2026-05-05'),
      report('rp-src', '2026-05-06', { title: '示例报告', hospital: '示例医院' }),
    ],
    labs: [
      lab('lt-ok', '2026-05-04', '示例项目', { observedAt: '2026-05-04T08:00:00+08:00' }),
      lab('lt-mismatch', '2026-05-04', '示例项目', { observedAt: '2026-05-03T08:00:00+08:00' }),
      lab('lt-bad', '2026-05-04', '示例项目', { observedAt: '2026-05-04T25:61' }),
      lab('lt-report', '2026-05-07', '示例项目', { reportId: 'rp-src' }),
    ],
  });
  const findings = analyzeArchiveQuality(data);
  const time = findings.filter((f) => f.category === 'time');
  assert.ok(!time.some((f) => f.records.some((r) => r.id === 'lt-ok')));
  const mismatch = time.find((f) => f.records.some((r) => r.id === 'lt-mismatch'));
  assert.ok(mismatch);
  assert.match(mismatch.title, /测量时间与记录日期不一致/);
  assert.match(mismatch.source, /observedAt/);
  const bad = time.find((f) => f.records.some((r) => r.id === 'lt-bad'));
  assert.ok(bad);
  assert.match(bad.title, /格式无效/);
  const visitReport = time.find((f) => f.id === 'time:visit-report:v-time');
  assert.ok(visitReport);
  assert.match(visitReport.summary, /2026-05-05/);
  assert.deepEqual(visitReport.records.map((r) => r.id), ['v-time', 'rp-late']);
  assert.equal(visitReport.href, '#/visit/v-time');
  const reportLab = time.find((f) => f.id === 'time:report-lab:rp-src');
  assert.ok(reportLab);
  assert.match(reportLab.summary, /2026-05-07/);
  assert.equal(reportLab.records[0].id, 'rp-src');
});

test('missing fields, invalid dates and dangling references are listed with locations', () => {
  assert.equal(isValidISODate('2026-02-28'), true);
  assert.equal(isValidISODate('2026-02-30'), false);
  const data = snapshot({
    visits: [
      visit('v-missing', '2026-05-01', { hospital: '', department: '', visitType: '' }),
      visit('v-dangling', '2026-05-02', { reportId: 'ghost-report' }),
    ],
    reports: [report('r-missing', '', { title: '', hospital: '' })],
    labs: [
      lab('l-missing', '2026-05-01', '', { value: null, qualitative: '', unit: '' }),
      lab('l-baddate', '2026-02-30', '示例项目'),
      lab('l-dangling', '2026-05-03', '示例项目', { reportId: 'ghost-report-2' }),
    ],
  });
  const findings = analyzeArchiveQuality(data);
  const missing = findings.filter((f) => f.category === 'missing');
  const vMissing = missing.find((f) => f.records.some((r) => r.id === 'v-missing'));
  assert.ok(vMissing);
  assert.match(vMissing.summary, /医院/);
  assert.match(vMissing.summary, /科室/);
  assert.match(vMissing.summary, /就诊类型/);
  assert.match(vMissing.hint, /不会自动/);
  const rMissing = missing.find((f) => f.id === 'missing:report:r-missing');
  assert.ok(rMissing);
  assert.match(rMissing.summary, /日期/);
  assert.match(rMissing.summary, /名称/);
  assert.match(rMissing.summary, /医院/);
  const lMissing = missing.find((f) => f.id === 'missing:lab:l-missing');
  assert.ok(lMissing);
  assert.match(lMissing.summary, /项目名称/);
  assert.match(lMissing.summary, /结果/);
  const lBadDate = missing.find((f) => f.id === 'missing:lab:l-baddate');
  assert.ok(lBadDate);
  assert.match(lBadDate.summary, /2026-02-30/);
  const vDangling = missing.find((f) => f.id === 'missing:visit-report-ref:v-dangling');
  assert.ok(vDangling);
  assert.match(vDangling.summary, /ghost-report/);
  assert.ok(vDangling.records.some((r) => r.id === 'ghost-report' && r.source.includes('visits[v-dangling]')));
  const lDangling = missing.find((f) => f.id === 'missing:lab-report-ref:ghost-report-2');
  assert.ok(lDangling);
  assert.equal(lDangling.records[0].title, '未找到的报告（ID ghost-report-2）');
  assert.match(lDangling.records[1].source, /reportId=ghost-report-2/);
});

test('attachment URL resolution accepts only same-origin /files/ with member path and classifies inline PDF/images', () => {
  assert.equal(resolveAttachmentUrl('/files/demo.png', env), '/files/demo.png?v=ws-demo&profile=member-1');
  assert.equal(
    resolveAttachmentUrl('/files/demo.pdf', { origin: 'https://local.example', workspaceId: 'ws-demo', profileId: 'default' }),
    '/files/demo.pdf?v=ws-demo',
  );
  assert.equal(resolveAttachmentUrl('https://elsewhere.example/files/demo.png', env), null);
  assert.equal(resolveAttachmentUrl('//elsewhere.example/files/demo.png', env), null);
  assert.equal(resolveAttachmentUrl('/files/../api/all', env), null);
  assert.equal(resolveAttachmentUrl('/files/%2e%2e/api/all', env), null);
  assert.equal(resolveAttachmentUrl('/files/', env), null);
  assert.equal(resolveAttachmentUrl('/other/demo.png', env), null);
  assert.equal(resolveAttachmentUrl('/files/a\\b.png', env), null);

  const external = inspectAttachmentRef('https://elsewhere.example/report.png', env);
  assert.equal(external.kind, 'external');
  assert.match(external.reason, /未请求/);
  assert.equal(inspectAttachmentRef('//elsewhere.example/report.png', env).kind, 'external');
  assert.equal(inspectAttachmentRef('/demo.png', env).kind, 'unsupported');
  assert.equal(inspectAttachmentRef('blob:https://local.example/x', env).kind, 'unsupported');
  assert.equal(inspectAttachmentRef('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', env).kind, 'inline');
  assert.equal(inspectAttachmentRef('data:application/pdf;base64,JVBERi0xLjQKJcfsj6IK', env).kind, 'inline');
  assert.equal(inspectAttachmentRef('data:text/html;base64,PHNjcmlwdD4=', env).kind, 'invalid');
  assert.equal(inspectAttachmentRef('data:image/svg+xml;base64,PHN2Zz4=', env).kind, 'invalid');
  assert.equal(inspectAttachmentRef('data:image/png;base64,@@@', env).kind, 'invalid');
  assert.equal(inspectAttachmentRef('/files/demo.pdf', env).kind, 'local');
});

test('attachment verification never requests external sites and reports broken/unverified locally', async () => {
  const inlinePdf = 'data:application/pdf;base64,JVBERi0xLjQKJcfsj6IKNSAwIG9iago=';
  const data = snapshot({
    snapshotVersion: 'rev-demo-2',
    reports: [
      report('r-ok-a', '2026-05-01', { title: '示例A', file: '/files/ok.png' }),
      report('r-ok-b', '2026-05-02', { title: '示例B', file: '/files/ok.png' }),
      report('r-missing', '2026-05-03', { title: '示例C', file: '/files/missing.pdf' }),
      report('r-error', '2026-05-04', { title: '示例D', file: '/files/error.png' }),
      report('r-net', '2026-05-05', { title: '示例E', file: '/files/net.png' }),
      report('r-inline-ok', '2026-05-06', { title: '示例F', file: inlinePdf }),
      report('r-inline-bad', '2026-05-07', { title: '示例G', file: 'data:image/png;base64,@@@' }),
      report('r-external', '2026-05-08', { title: '示例H', file: 'https://elsewhere.example/x.png' }),
      report('r-relative', '2026-05-09', { title: '示例I', file: 'images/x.png' }),
    ],
  });
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    if (url.startsWith('/files/missing.pdf')) return new Response('', { status: 404 });
    if (url.startsWith('/files/error.png')) return new Response('', { status: 503 });
    if (url.startsWith('/files/net.png')) throw new Error('synthetic network error');
    return new Response('binary', { status: 200 });
  };
  const before = JSON.stringify(data);
  const result = await runQualityCheck(data, env, {
    fetchImpl: fakeFetch,
    memberLabel: '示例成员',
    now: () => 1234567890,
  });
  assert.equal(JSON.stringify(data), before, 'quality check must remain read-only');
  assert.equal(result.checkedAt, 1234567890);
  assert.equal(result.snapshotVersion, 'rev-demo-2');
  assert.equal(result.memberLabel, '示例成员');

  const urls = calls.map((call) => call.url);
  assert.equal(urls.length, 4, 'shared /files/ url is requested once and skipped refs are never requested');
  assert.equal(urls.filter((u) => u.startsWith('/files/ok.png')).length, 1);
  assert.ok(urls.every((u) => u.startsWith('/files/') && !u.includes('elsewhere') && !u.includes('http')));
  assert.ok(urls.every((u) => u.includes('v=ws-demo') && u.includes('profile=member-1')));
  assert.ok(calls.every((call) => call.init.redirect === 'manual' && call.init.credentials === 'same-origin'));

  const byReport = new Map(result.attachments.map((item) => [item.reportId, item]));
  assert.equal(byReport.get('r-ok-a').state, 'ok');
  assert.equal(byReport.get('r-ok-b').state, 'ok');
  assert.equal(byReport.get('r-missing').state, 'broken');
  assert.match(byReport.get('r-missing').statusText, /404/);
  assert.equal(byReport.get('r-error').state, 'unverified');
  assert.equal(byReport.get('r-net').state, 'unverified');
  assert.equal(byReport.get('r-inline-ok').state, 'ok');
  assert.equal(byReport.get('r-inline-bad').state, 'broken');
  assert.equal(byReport.get('r-external').state, 'skipped');
  assert.equal(byReport.get('r-relative').state, 'skipped');

  const attachmentFindingsList = result.findings.filter((f) => f.category === 'attachment');
  assert.ok(attachmentFindingsList.some((f) => f.records.some((r) => r.id === 'r-missing') && /附件失效/.test(f.title)));
  assert.ok(attachmentFindingsList.some((f) => f.records.some((r) => r.id === 'r-inline-bad') && /路径或内容无效/.test(f.title)));
  assert.ok(attachmentFindingsList.some((f) => f.records.some((r) => r.id === 'r-error') && /暂时无法确认/.test(f.title)));
  assert.ok(!attachmentFindingsList.some((f) => f.records.some((r) => ['r-external', 'r-relative'].includes(r.id))));
  assert.equal(result.counts.attachment, attachmentFindingsList.length);
  assert.ok(attachmentFindingsList.every((f) => f.records[0].source.startsWith('reports[') && f.records[0].location.includes('报告')));
  assert.equal(result.counts.attachment, 4);
});

test('attachment helpers expose skipped refs without network and keep original order', async () => {
  const data = snapshot({
    reports: [
      report('r1', '2026-05-01', { file: 'https://elsewhere.example/x.png' }),
      report('r2', '2026-05-02', { file: '/files/demo.png' }),
    ],
  });
  const targets = collectAttachmentTargets(data, env);
  assert.deepEqual(targets.map((t) => t.kind), ['external', 'local']);
  assert.equal(targets[1].url, '/files/demo.png?v=ws-demo&profile=member-1');
  assert.ok(!targets[0].url);
  let calls = 0;
  const results = await verifyAttachments(targets, {
    fetchImpl: async () => {
      calls += 1;
      return new Response('', { status: 302, headers: { location: 'https://elsewhere.example/x.png' } });
    },
  });
  assert.equal(calls, 1);
  assert.equal(results[0].state, 'skipped');
  assert.equal(results[1].state, 'unverified');
  assert.match(results[1].statusText, /重定向/);
  assert.equal(attachmentFindings(results).length, 1);
});

test('settings general exposes quality check entry and backup copy mentions report images, PDF and attachment-free standard ZIP', () => {
  const settings = fs.readFileSync(path.join(__dirname, '../src/features/settings/SettingsView.tsx'), 'utf8');
  const about = fs.readFileSync(path.join(__dirname, '../src/features/about/AboutView.tsx'), 'utf8');
  assert.match(settings, /档案质量检查/);
  assert.match(settings, /QualityCheckPanel/);
  assert.match(settings, /报告图片与 PDF/);
  assert.match(settings, /标准 ZIP 不含附件/);
  assert.ok(!settings.includes('报告照片'), 'outdated report photo copy should be replaced by report images and PDF');
  assert.match(about, /档案质量检查/);
  assert.match(about, /quality=1/);
});
