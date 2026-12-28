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
  deriveFollowUpStatus,
  postponeFollowUp,
  skipFollowUp,
  completeFollowUp,
  buildCalendar30Days,
  compareReportWithPrevious,
  extractFollowUpCandidatesFromVisits,
} = require('../src/features/todos/followUpModel.ts');

const {
  buildTodayAttention,
  buildRecentLabChanges,
} = require('../src/features/home/HomeDashboardModel.ts');

test('follow-up plan lifecycle: overdue, postpone, skip, and periodic completion', () => {
  const plan = {
    id: 'fu-1',
    title: '复查甲功五项',
    followType: 'lab',
    dueDate: '2026-12-20',
    intervalDays: 90,
    status: 'scheduled',
    createdAt: 1000,
  };
  assert.equal(deriveFollowUpStatus(plan, '2026-12-29'), 'overdue');
  assert.equal(deriveFollowUpStatus(plan, '2026-12-15'), 'scheduled');

  const postponed = postponeFollowUp(plan, 15, '2026-12-29');
  assert.equal(postponed.dueDate, '2027-01-04');
  assert.equal(deriveFollowUpStatus(postponed, '2026-12-29'), 'scheduled');

  const skipped = skipFollowUp(plan, '2026-12-29');
  assert.equal(skipped.updated.status, 'skipped');
  assert.equal(skipped.nextPlan.dueDate, '2027-03-20');

  const completed = completeFollowUp(plan, { visitId: 'vis-9', reportId: 'rep-9', completedDate: '2026-12-29' });
  assert.equal(completed.updated.status, 'completed');
  assert.equal(completed.updated.completedVisitId, 'vis-9');
  assert.equal(completed.updated.completedReportId, 'rep-9');
  assert.equal(completed.nextPlan.dueDate, '2027-03-29');
});

test('extractFollowUpCandidatesFromVisits parses Chinese and Arabic intervals without duplicating', () => {
  const visits = [
    {
      id: 'vis-1',
      date: '2026-12-01',
      summary: '建议3个月后复查血脂，半年后复诊心内科',
      note: '',
      createdAt: 100,
    },
  ];
  const candidates = extractFollowUpCandidatesFromVisits(visits, []);
  assert.equal(candidates.length, 2);
  assert.ok(candidates.some((c) => c.dueDate === '2027-03-01' && c.status === 'pending_confirm'));
  assert.ok(candidates.some((c) => c.dueDate === '2027-05-30' && c.status === 'pending_confirm'));
  // Already accepted candidate should not be suggested again
  const secondPass = extractFollowUpCandidatesFromVisits(visits, [candidates[0]]);
  assert.equal(secondPass.length, 1);
});

test('buildCalendar30Days groups overdue and next-30-day items cleanly', () => {
  const plans = [
    { id: 'f1', title: '逾期复查', followType: 'lab', dueDate: '2026-12-25', status: 'scheduled', createdAt: 1 },
    { id: 'f2', title: '下周复诊', followType: 'visit', dueDate: '2027-01-05', status: 'scheduled', createdAt: 2 },
    { id: 'f3', title: '两月后复查', followType: 'exam', dueDate: '2027-03-01', status: 'scheduled', createdAt: 3 },
  ];
  const todos = [
    { id: 't1', text: '预约B超', meta: '', followType: 'exam', group: '我新增的待办', dueDate: '2027-01-05' },
  ];
  const cal = buildCalendar30Days(plans, todos, {}, '2026-12-29');
  assert.equal(cal.overdue.length, 1);
  assert.equal(cal.days.length, 1);
  assert.equal(cal.days[0].date, '2027-01-05');
  assert.equal(cal.days[0].items.length, 2);
});

test('compareReportWithPrevious and buildRecentLabChanges compute same-unit deltas', () => {
  const reports = [
    { id: 'rep-old', date: '2026-09-01', title: '体检', createdAt: 1 },
    { id: 'rep-new', date: '2026-12-20', title: '复查', createdAt: 2 },
  ];
  const labs = [
    { id: 'l1', reportId: 'rep-old', date: '2026-09-01', name: '尿酸', value: 460, unit: 'μmol/L', low: 208, high: 428 },
    { id: 'l2', reportId: 'rep-new', date: '2026-12-20', name: '尿酸', value: 410, unit: 'μmol/L', low: 208, high: 428 },
    { id: 'l3', reportId: 'rep-new', date: '2026-12-20', name: '肌酐', value: 80, unit: 'μmol/L', low: 57, high: 97 },
  ];
  const deltas = compareReportWithPrevious('rep-new', labs, reports);
  assert.equal(deltas.length, 1);
  assert.equal(deltas[0].name, '尿酸');
  assert.equal(deltas[0].delta, -50);
  assert.equal(deltas[0].direction, 'down');

  const recent = buildRecentLabChanges(labs, reports, 4);
  assert.equal(recent.length, 1);
  assert.equal(recent[0].currentValue, 410);
});

test('buildTodayAttention counts scheduled/overdue, pending_confirm, and open todos', () => {
  const snap = {
    todoItems: [{ id: 't1', text: '复查', groupName: '', meta: '', followType: 'lab', dueDate: '2027-01-02' }],
    done: {},
    organizer: {
      followUps: [
        { id: 'f1', title: 'A', followType: 'lab', dueDate: '2026-12-20', status: 'scheduled', createdAt: 1 },
        { id: 'f2', title: 'B', followType: 'visit', dueDate: '2027-01-10', status: 'scheduled', createdAt: 2 },
        { id: 'f3', title: 'C', followType: 'exam', dueDate: '2027-02-01', status: 'pending_confirm', createdAt: 3 },
      ],
    },
  };
  const att = buildTodayAttention(snap, '2026-12-29');
  assert.equal(att.pendingFollowUps, 2);
  assert.equal(att.overdueFollowUps, 1);
  assert.equal(att.pendingConfirmCount, 1);
  assert.ok(att.openTodoCount >= 1);
});
