const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  module._compile(outputText, filename);
};

const { AI_QUICK_TASKS, buildQuickTaskPrompt } = require('../src/features/assistant/aiQuickTasks.ts');
const {
  availableReportYears,
  buildAnnualHealthReport,
  formatAnnualReportMarkdown,
} = require('../src/features/assistant/annualReportModel.ts');

test('AI quick tasks expose 6 entries and generate source-traceable prompts', () => {
  assert.equal(AI_QUICK_TASKS.length, 6);
  const snap = {
    visits: [{ id: 'v1', date: '2026-12-20', hospital: '协和', department: '内科', diagnosis: '复查', summary: '正常' }],
    reports: [{ id: 'r1', date: '2026-12-20', title: '血常规', hospital: '协和', file: '' }],
    labs: [{ id: 'l1', reportId: 'r1', date: '2026-12-20', name: '尿酸', value: 450, unit: 'μmol/L', low: 208, high: 428, flag: 'H' }],
    medications: [{ id: 'm1', name: '非布司他', status: 'active', startDate: '2026-01-01' }],
    symptoms: [],
    vitals: [],
    weights: [],
    sleepLogs: [],
    todoItems: [],
    organizer: {},
  };

  for (const task of AI_QUICK_TASKS) {
    const payload = buildQuickTaskPrompt(task.id, snap, { year: '2026' });
    assert.ok(payload.question.length > 10);
    assert.match(payload.question, /来源|确认/);
    assert.ok(Array.isArray(payload.refs));
  }
});

test('annualReportModel aggregates yearly stats, abnormal labs, missing originals, and formats markdown', () => {
  const snap = {
    visits: [
      { id: 'v1', date: '2026-05-01', hospital: '协和', department: '心内科', diagnosis: '高血压' },
      { id: 'v2', date: '2025-05-01', hospital: '协和', department: '内科', diagnosis: '体检' },
    ],
    reports: [
      { id: 'r1', date: '2026-05-01', title: '血生化', hospital: '协和', file: '' },
      { id: 'r2', date: '2026-11-01', title: '年度体检', hospital: '协和', file: '/files/r2.pdf' },
    ],
    labs: [
      { id: 'l1', reportId: 'r1', date: '2026-05-01', name: '尿酸', value: 470, unit: 'μmol/L', low: 208, high: 428, flag: 'H' },
    ],
    medications: [
      { id: 'm1', name: '氨氯地平', status: 'active', startDate: '2026-01-10', endDate: '' },
    ],
  };

  assert.deepEqual(availableReportYears(snap), ['2026', '2025']);
  const rep = buildAnnualHealthReport(snap, '2026');
  assert.equal(rep.visitCount, 1);
  assert.equal(rep.reportCount, 2);
  assert.equal(rep.labCount, 1);
  assert.equal(rep.abnormalLabs.length, 1);
  assert.equal(rep.missingOriginalReports.length, 1);

  const md = formatAnnualReportMarkdown(rep);
  assert.match(md, /2026/);
  assert.match(md, /尿酸/);
  assert.match(md, /μmol\/L/);
});

test('PWA manifest.webmanifest is valid JSON with standalone display and icons', () => {
  const manifestPath = path.join(__dirname, '..', 'public', 'manifest.webmanifest');
  const raw = fs.readFileSync(manifestPath, 'utf8');
  const parsed = JSON.parse(raw);
  assert.equal(parsed.display, 'standalone');
  assert.ok(parsed.name);
  assert.ok(Array.isArray(parsed.icons) && parsed.icons.length > 0);
});
