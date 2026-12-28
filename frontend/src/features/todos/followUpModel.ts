// 复查计划派生模型：纯 TypeScript，无第三方依赖，不访问 localStorage。
import type { Lab, Report, Visit } from '../../api/types';
import { todoDue, todayISO, type FlatTodo } from '../../lib/todos';

export type FollowUpStatus =
  | 'pending_confirm'
  | 'scheduled'
  | 'overdue'
  | 'completed'
  | 'skipped';

export interface FollowUpPlan {
  id: string;
  title: string;
  themeId?: string;
  followType: 'visit' | 'exam' | 'lab' | 'other';
  dueDate: string;
  intervalDays?: number;
  status: 'pending_confirm' | 'scheduled' | 'completed' | 'skipped';
  sourceVisitId?: string;
  completedVisitId?: string;
  completedReportId?: string;
  completedAt?: string;
  note?: string;
  createdAt: number;
}

export interface CalendarDayItem {
  id: string;
  kind: 'followup' | 'todo';
  title: string;
  date: string;
  status: string;
  overdue: boolean;
  followType: string;
  meta?: string;
}

export interface LabDeltaItem {
  name: string;
  unit: string;
  currentValue: number;
  currentDate: string;
  previousValue: number;
  previousDate: string;
  delta: number;
  direction: 'up' | 'down' | 'same';
  low: number | null;
  high: number | null;
}

const FOLLOW_TYPES: ReadonlyArray<FollowUpPlan['followType']> = [
  'visit',
  'exam',
  'lab',
  'other',
];
const PLAN_STATUSES: ReadonlyArray<FollowUpPlan['status']> = [
  'pending_confirm',
  'scheduled',
  'completed',
  'skipped',
];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function validISO(v: unknown): string {
  const s = typeof v === 'string' ? v.trim() : '';
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

function nonEmptyString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

export function parseFollowUpPlans(raw: unknown): FollowUpPlan[] {
  if (!Array.isArray(raw)) return [];
  const result: FollowUpPlan[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = nonEmptyString(item.id);
    if (!id) continue;
    const title = typeof item.title === 'string' ? item.title : '';
    const followType = FOLLOW_TYPES.includes(item.followType as FollowUpPlan['followType'])
      ? (item.followType as FollowUpPlan['followType'])
      : 'other';
    const status = PLAN_STATUSES.includes(item.status as FollowUpPlan['status'])
      ? (item.status as FollowUpPlan['status'])
      : 'scheduled';
    const plan: FollowUpPlan = {
      id,
      title,
      followType,
      dueDate: validISO(item.dueDate),
      status,
      createdAt: isFiniteNumber(item.createdAt) ? item.createdAt : 0,
    };
    if (isFiniteNumber(item.intervalDays) && item.intervalDays > 0) {
      plan.intervalDays = item.intervalDays;
    }
    const optionalKeys = [
      'themeId',
      'sourceVisitId',
      'completedVisitId',
      'completedReportId',
      'note',
    ] as const;
    for (const key of optionalKeys) {
      const value = nonEmptyString(item[key]);
      if (value) plan[key] = value;
    }
    const completedAt = validISO(item.completedAt);
    if (completedAt) plan.completedAt = completedAt;
    result.push(plan);
  }
  return result;
}

export function deriveFollowUpStatus(
  plan: FollowUpPlan,
  today: string = todayISO(),
): FollowUpStatus {
  if (plan.status === 'completed' || plan.status === 'skipped' || plan.status === 'pending_confirm') {
    return plan.status;
  }
  const due = validISO(plan.dueDate);
  if (due && due < today) return 'overdue';
  return 'scheduled';
}

export function addDaysISO(iso: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return '';
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (Number.isNaN(dt.getTime())) return '';
  dt.setUTCDate(dt.getUTCDate() + Math.round(days));
  const p = (n: number) => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${p(dt.getUTCMonth() + 1)}-${p(dt.getUTCDate())}`;
}

function makeNextPlan(plan: FollowUpPlan, dueDate: string): FollowUpPlan {
  const next: FollowUpPlan = {
    id: `${plan.id}-next-${dueDate}`,
    title: plan.title,
    followType: plan.followType,
    dueDate,
    status: 'scheduled',
    createdAt: Date.now(),
  };
  if (plan.themeId) next.themeId = plan.themeId;
  if (plan.intervalDays && plan.intervalDays > 0) next.intervalDays = plan.intervalDays;
  if (plan.sourceVisitId) next.sourceVisitId = plan.sourceVisitId;
  if (plan.note) next.note = plan.note;
  return next;
}

export function postponeFollowUp(
  plan: FollowUpPlan,
  days: number,
  today: string = todayISO(),
): FollowUpPlan {
  const base = validISO(plan.dueDate) || validISO(today);
  const nextDue = base ? addDaysISO(base, days) : '';
  return {
    ...plan,
    dueDate: nextDue || plan.dueDate,
    status: 'scheduled',
  };
}

export function skipFollowUp(
  plan: FollowUpPlan,
  today: string = todayISO(),
): { updated: FollowUpPlan; nextPlan?: FollowUpPlan } {
  const updated: FollowUpPlan = { ...plan, status: 'skipped' };
  const result: { updated: FollowUpPlan; nextPlan?: FollowUpPlan } = { updated };
  if (plan.intervalDays && plan.intervalDays > 0) {
    const base = validISO(plan.dueDate) || validISO(today);
    const nextDue = base ? addDaysISO(base, plan.intervalDays) : '';
    if (nextDue) result.nextPlan = makeNextPlan(plan, nextDue);
  }
  return result;
}

export function completeFollowUp(
  plan: FollowUpPlan,
  opts: { visitId?: string; reportId?: string; completedDate?: string } = {},
): { updated: FollowUpPlan; nextPlan?: FollowUpPlan } {
  const completedDate = validISO(opts.completedDate) || validISO(todayISO()) || todayISO();
  const updated: FollowUpPlan = {
    ...plan,
    status: 'completed',
    completedAt: completedDate,
  };
  const visitId = nonEmptyString(opts.visitId);
  if (visitId) updated.completedVisitId = visitId;
  const reportId = nonEmptyString(opts.reportId);
  if (reportId) updated.completedReportId = reportId;

  const result: { updated: FollowUpPlan; nextPlan?: FollowUpPlan } = { updated };
  if (plan.intervalDays && plan.intervalDays > 0) {
    const base = validISO(opts.completedDate) || validISO(plan.dueDate);
    const nextDue = base ? addDaysISO(base, plan.intervalDays) : '';
    if (nextDue) result.nextPlan = makeNextPlan(plan, nextDue);
  }
  return result;
}

function makeCalendarItem(
  id: string,
  kind: CalendarDayItem['kind'],
  title: string,
  date: string,
  status: string,
  overdue: boolean,
  followType: string,
  meta?: string,
): CalendarDayItem {
  const item: CalendarDayItem = { id, kind, title, date, status, overdue, followType };
  if (meta) item.meta = meta;
  return item;
}

export function buildCalendar30Days(
  plans: FollowUpPlan[],
  todos: FlatTodo[],
  done: Record<string, boolean>,
  today: string = todayISO(),
): { overdue: CalendarDayItem[]; days: { date: string; items: CalendarDayItem[] }[] } {
  const start = validISO(today) || todayISO();
  const end = addDaysISO(start, 29) || start;
  const overdue: CalendarDayItem[] = [];
  const dayMap = new Map<string, CalendarDayItem[]>();

  const pushDay = (item: CalendarDayItem) => {
    const list = dayMap.get(item.date);
    if (list) list.push(item);
    else dayMap.set(item.date, [item]);
  };

  for (const plan of plans) {
    if (plan.status === 'completed' || plan.status === 'skipped') continue;
    const due = validISO(plan.dueDate);
    if (!due) continue;
    const status = deriveFollowUpStatus(plan, start);
    const isOverdue = status === 'overdue';
    const item = makeCalendarItem(
      plan.id,
      'followup',
      plan.title,
      due,
      status,
      isOverdue,
      plan.followType,
      plan.note,
    );
    if (isOverdue) {
      overdue.push(item);
    } else if (due >= start && due <= end) {
      pushDay(item);
    }
  }

  for (const t of todos) {
    if (done[t.id]) continue;
    const due = todoDue(t);
    if (!due) continue;
    const isOverdue = due < start;
    const item = makeCalendarItem(
      t.id,
      'todo',
      t.text,
      due,
      isOverdue ? 'overdue' : 'open',
      isOverdue,
      t.followType || 'other',
      t.meta,
    );
    if (isOverdue) {
      overdue.push(item);
    } else if (due >= start && due <= end) {
      pushDay(item);
    }
  }

  overdue.sort((a, b) => a.date.localeCompare(b.date));
  const days = Array.from(dayMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, items]) => ({ date, items }));
  return { overdue, days };
}

export function compareReportWithPrevious(
  reportId: string,
  labs: Lab[],
  reports: Report[],
): LabDeltaItem[] {
  const report = reports.find((r) => r.id === reportId);
  if (!report) return [];
  const fallbackDate = validISO(report.date);
  const reportDateById = new Map<string, string>();
  for (const r of reports) {
    const d = validISO(r.date);
    if (d) reportDateById.set(r.id, d);
  }

  const currentItems = labs.filter(
    (l) => l.reportId === reportId && l.value !== null && Number.isFinite(l.value),
  );
  const result: LabDeltaItem[] = [];

  for (const cur of currentItems) {
    const curDate = validISO(cur.date) || fallbackDate;
    if (!curDate) continue;
    const curValue = cur.value as number;
    let prev: Lab | null = null;
    let prevDate = '';
    for (const l of labs) {
      if (l.id === cur.id) continue;
      if (l.name !== cur.name || l.unit !== cur.unit) continue;
      if (l.value === null || !Number.isFinite(l.value)) continue;
      const lDate = validISO(l.date) || reportDateById.get(l.reportId) || '';
      if (!lDate || lDate >= curDate) continue;
      if (!prev || lDate > prevDate) {
        prev = l;
        prevDate = lDate;
      }
    }
    if (!prev || prev.value === null) continue;
    const delta = Math.round((curValue - (prev.value as number)) * 1e6) / 1e6;
    const direction: LabDeltaItem['direction'] = delta > 0 ? 'up' : delta < 0 ? 'down' : 'same';
    result.push({
      name: cur.name,
      unit: cur.unit,
      currentValue: curValue,
      currentDate: curDate,
      previousValue: prev.value as number,
      previousDate: prevDate,
      delta,
      direction,
      low: cur.low,
      high: cur.high,
    });
  }
  return result;
}

function chineseToNumber(text: string): number | null {
  if (text === '半') return 0.5;
  const digits: Record<string, number> = {
    零: 0,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
  };
  if (text in digits) return digits[text];
  if (!text.includes('十')) return null;
  const [left, right] = text.split('十');
  const tens = left ? digits[left] : 1;
  const ones = right ? digits[right] : 0;
  if (tens === undefined || ones === undefined) return null;
  return tens * 10 + ones;
}

function parseQuantity(text: string): number | null {
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const n = Number(text);
    return Number.isFinite(n) ? n : null;
  }
  return chineseToNumber(text);
}

const FOLLOW_UP_RULES: { re: RegExp; toDays: (n: number) => number }[] = [
  { re: /(半)年\s*(?:后|之后|以后)\s*(复查|复诊)/g, toDays: () => 180 },
  {
    re: /(\d+(?:\.\d+)?|[一二两三四五六七八九十]+)\s*个?月\s*(?:后|之后|以后)\s*(复查|复诊)/g,
    toDays: (n) => Math.round(n * 30),
  },
  {
    re: /(\d+(?:\.\d+)?|[一二两三四五六七八九十]+)\s*(?:周|星期)\s*(?:后|之后|以后)\s*(复查|复诊)/g,
    toDays: (n) => Math.round(n * 7),
  },
  {
    re: /(\d+(?:\.\d+)?|[一二两三四五六七八九十]+)\s*年\s*(?:后|之后|以后)\s*(复查|复诊)/g,
    toDays: (n) => Math.round(n * 365),
  },
  {
    re: /(\d+(?:\.\d+)?|[一二两三四五六七八九十]+)\s*天\s*(?:后|之后|以后)\s*(复查|复诊)/g,
    toDays: (n) => Math.round(n),
  },
];

export function extractFollowUpCandidatesFromVisits(
  visits: Visit[],
  existingPlans: FollowUpPlan[],
): FollowUpPlan[] {
  const result: FollowUpPlan[] = [];
  const existingKeys = new Set(
    existingPlans.map((p) => `${p.sourceVisitId || ''}\u0000${p.title}`),
  );

  for (const visit of visits) {
    const visitDate = validISO(visit.date);
    if (!visitDate) continue;
    const text = [visit.summary, visit.note]
      .filter((s) => typeof s === 'string' && s.length > 0)
      .join('\n');
    if (!text) continue;
    const seenTitles = new Set<string>();
    let seq = 0;

    for (const rule of FOLLOW_UP_RULES) {
      rule.re.lastIndex = 0;
      for (let m = rule.re.exec(text); m !== null; m = rule.re.exec(text)) {
        const qtyRaw = m[1] || '';
        const action = m[2] || '复查';
        const qty = parseQuantity(qtyRaw);
        if (qty === null) continue;
        const intervalDays = rule.toDays(qty);
        if (!Number.isFinite(intervalDays) || intervalDays <= 0) continue;
        const fullTitle = m[0].replace(/\s+/g, '');
        if (seenTitles.has(fullTitle)) continue;
        const key = `${visit.id}\u0000${fullTitle}`;
        if (existingKeys.has(key)) continue;
        seenTitles.add(fullTitle);

        const dueDate = addDaysISO(visitDate, intervalDays);
        if (!dueDate) continue;
        seq += 1;
        const plan: FollowUpPlan = {
          id: `fu-${visit.id}-${seq}`,
          title: fullTitle,
          followType: action === '复诊' ? 'visit' : 'exam',
          dueDate,
          intervalDays,
          status: 'pending_confirm',
          sourceVisitId: visit.id,
          note: `自动识别自 ${visit.date} 就诊记录：${fullTitle}`,
          createdAt: visit.createdAt > 0 ? visit.createdAt : Date.now(),
        };
        result.push(plan);
      }
    }
  }
  return result;
}
