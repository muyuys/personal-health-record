// 就诊前准备派生逻辑（Task 040）：纯函数，只整理档案里已经记录的内容。
// 不生成诊断、不推测缺项、不访问网络；SummaryView 与单元测试共用。
import type { Allergy, Lab, Medication, Report, Symptom, TodoItem, Visit } from '../../api/types';
import { reportLabelMap, sortReportsForPicker } from '../../lib/reportLabel';
import { medStatusConflict, normalizeMedStatus } from '../meds/medEvents';
import { isPausedMedication } from '../meds/medLifecycle';

export const DEFAULT_RECENT_DAYS = 90;

export interface MedEvent {
  id?: string;
  medId?: string;
  date?: string;
  kind?: string;
  dose?: string;
  note?: string;
}

export interface PrepData {
  visits?: Visit[];
  labs?: Lab[];
  medications?: Medication[];
  reports?: Report[];
  symptoms?: Symptom[];
  allergies?: Allergy[];
  todoItems?: TodoItem[];
  done?: Record<string, boolean>;
  /** 用药事件在扩展字段 organizer.medEvents 中，kind=reaction 为不良反应 */
  organizer?: { medEvents?: MedEvent[] } | null;
}

export type PrepScope =
  | { mode: 'visit'; visit: Visit }
  | { mode: 'range'; from: string; to: string }
  | { mode: 'none' };

export interface ReportSourceRow {
  id: string;
  date: string;
  title: string;
  hospital: string;
  specimen: string;
  resultCount: number;
  label: string;
  linked: boolean;
  recent: boolean;
  relation: string;
}

export interface ReactionRow {
  id: string;
  date: string;
  medName: string;
  dose: string;
  note: string;
}

export interface SuggestedQuestion {
  id: string;
  text: string;
  source: string;
}

export interface PrepSummary {
  mode: 'visit' | 'range';
  visits: Visit[];
  recentDays: number;
  windowFrom: string;
  windowTo: string;
  anchorDate: string;
  linkedReportIds: string[];
  labs: Lab[];
  abnormalLabs: Lab[];
  currentMeds: Medication[];
  historyMeds: Medication[];
  /** 用药 id -> 状态与起止日期矛盾的原因；这些药不计入当前用药，需待核实 */
  medConflicts: Record<string, string>;
  symptoms: Symptom[];
  reactions: ReactionRow[];
  todos: TodoItem[];
  allergies: Allergy[];
  reports: ReportSourceRow[];
  suggestedQuestions: SuggestedQuestion[];
}

const clean = (value: unknown) => String(value ?? '').trim();

export function normISODate(value: unknown): string {
  const s = clean(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

/** 按 YYYY-MM-DD 平移天数，不依赖本地时区。 */
export function shiftISODate(iso: string, deltaDays: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (!Number.isFinite(d.getTime())) return iso;
  d.setUTCDate(d.getUTCDate() + deltaDays);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

export function isAbnormalLab(r: Lab): boolean {
  if (r.flag === 'H' || r.flag === 'L') return true;
  if (typeof r.value !== 'number' || !Number.isFinite(r.value)) return false;
  return (r.low !== null && r.low !== undefined && r.value < (r.low as number))
    || (r.high !== null && r.high !== undefined && r.value > (r.high as number));
}

/** 一次就诊关联的报告 id：兼容旧 reportId 与多报告 reportIds，保序去重。 */
export function visitLinkedReportIds(v: Visit): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...(v.reportIds || []), v.reportId || '']) {
    const id = clean(raw);
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/** 近 N 天窗口（含首尾，以 anchor 为最后一天）。 */
export function resolveRecentWindow(anchorDate: string, recentDays: number): { from: string; to: string } {
  const anchor = normISODate(anchorDate);
  const days = Number.isFinite(recentDays) && recentDays > 0 ? Math.floor(recentDays) : DEFAULT_RECENT_DAYS;
  if (!anchor) return { from: '', to: '' };
  return { from: shiftISODate(anchor, -(days - 1)), to: anchor };
}

function medOverlapsRange(m: Medication, from: string, to: string): boolean {
  const s0 = clean(m.startDate);
  const s1 = clean(m.endDate) || '9999-12-31';
  return (!to || s0 <= to) && (!from || s1 >= from);
}

function inBounds(date: string, from: string, to: string): boolean {
  return (!from || date >= from) && (!to || date <= to);
}

function buildSuggestedQuestions(input: {
  abnormalLabs: Lab[];
  allergies: Allergy[];
  reactions: ReactionRow[];
  currentMeds: Medication[];
  conflictedMeds: Medication[];
  medConflicts: Record<string, string>;
  symptoms: Symptom[];
  todos: TodoItem[];
}): SuggestedQuestion[] {
  const out: SuggestedQuestion[] = [];
  const push = (id: string, text: string, source: string) => {
    const trimmed = text.trim();
    if (!trimmed || out.some((q) => q.text === trimmed)) return;
    out.push({ id, text: trimmed, source });
  };

  // 只针对已记录的异常结果提问，不推断病名
  const seenLab = new Set<string>();
  for (const r of input.abnormalLabs) {
    const name = clean(r.name);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seenLab.has(key)) continue;
    seenLab.add(key);
    const datePart = clean(r.date) ? `（${clean(r.date)}）` : '';
    push(`q-lab-${clean(r.id) || seenLab.size}`, `检验「${name}」${datePart}结果异常，需要复查或进一步检查吗？`, '检验结果');
  }

  for (const a of input.allergies) {
    const name = clean(a.name);
    if (!name) continue;
    const reaction = clean(a.reaction);
    push(`q-alg-${clean(a.id) || name}`, `已记录对「${name}」过敏${reaction ? `（${reaction}）` : ''}，这次用药或检查需要注意什么？`, '过敏史');
  }

  for (const r of input.reactions) {
    if (!clean(r.medName)) continue;
    const datePart = clean(r.date) ? `（${clean(r.date)}）` : '';
    const note = clean(r.note);
    push(`q-adr-${clean(r.id) || out.length}`, `用药「${clean(r.medName)}」${datePart}出现${note ? `「${note}」` : '不良反应'}，是否需要调整用药？`, '不良反应');
  }

  const currentNames = input.currentMeds.map((m) => clean(m.name)).filter(Boolean);
  if (currentNames.length) {
    const shown = currentNames.slice(0, 8).join('、');
    const suffix = currentNames.length > 8 ? ` 等 ${currentNames.length} 种` : '';
    push('q-med-current', `目前在服 ${shown}${suffix}，本次诊疗是否需要调整？`, '当前用药');
  }

  // 状态与日期矛盾的存量记录只提示核实，不自动断言在服或已停
  for (const m of input.conflictedMeds) {
    const name = clean(m.name);
    if (!name) continue;
    const reason = input.medConflicts[m.id] || '状态与起止日期不一致';
    push(
      `q-med-conflict-${clean(m.id) || name}`,
      `用药「${name}」记录为正在服用，但${reason}，目前实际是否仍在服用？`,
      '用药状态待核实',
    );
  }

  if (input.symptoms.length) {
    const parts: string[] = [];
    for (const s of input.symptoms) {
      const part = clean(s.part);
      if (part && !parts.includes(part)) parts.push(part);
    }
    const partText = parts.length ? parts.slice(0, 5).map((p) => `「${p}」`).join('、') : '';
    const latest = clean(input.symptoms[0].date);
    const datePart = latest ? `（最近 ${latest}）` : '';
    push('q-sym-recent', `近期记录的${partText}症状${datePart}，需要注意什么或进一步检查？`, '近期症状');
  }

  if (input.todos.length) {
    const texts = input.todos.slice(0, 3).map((t) => `「${clean(t.text)}」`).filter((s) => s.length > 2).join('、');
    if (texts) {
      const suffix = input.todos.length > 3 ? ` 等 ${input.todos.length} 项` : '';
      push('q-todo-followup', `待复诊 / 待办事项：${texts}${suffix}，时间安排是否合适？`, '待复诊事项');
    }
  }

  return out;
}

export function buildPrep(
  data: PrepData | null | undefined,
  scope: PrepScope,
  recentDays: number,
  today: string,
): PrepSummary | null {
  if (!scope || scope.mode === 'none') return null;
  const d = data || {};
  const labsAll = d.labs || [];
  const medsAll = d.medications || [];
  const reportsAll = d.reports || [];
  const symptomsAll = d.symptoms || [];
  const allergiesAll = d.allergies || [];
  const todosAll = d.todoItems || [];
  const done = d.done || {};
  const medEvents = Array.isArray(d.organizer?.medEvents) ? d.organizer!.medEvents! : [];
  const todayISO = normISODate(today) || '9999-12-31';
  const days = Number.isFinite(recentDays) && recentDays > 0 ? Math.floor(recentDays) : DEFAULT_RECENT_DAYS;

  const isVisit = scope.mode === 'visit';
  let visit: Visit | null = null;
  let visits: Visit[] = [];
  let anchorDate = todayISO;
  let windowFrom = '';
  let windowTo = '';
  let linkedReportIds: string[] = [];
  let explicitFrom = '';
  let explicitTo = '';

  if (isVisit) {
    const wanted = scope.visit;
    visit = (d.visits || []).find((v) => v.id === wanted.id) || wanted;
    const visitDate = normISODate(visit.date);
    // 未来预约以今天为终点，历史就诊以就诊日为终点
    anchorDate = visitDate && visitDate <= todayISO ? visitDate : todayISO;
    const win = resolveRecentWindow(anchorDate, days);
    windowFrom = win.from;
    windowTo = win.to;
    linkedReportIds = visitLinkedReportIds(visit);
    visits = [visit];
  } else {
    explicitFrom = normISODate(scope.from);
    explicitTo = normISODate(scope.to);
    anchorDate = explicitTo || todayISO;
    windowFrom = explicitFrom;
    windowTo = explicitTo;
    visits = (d.visits || [])
      .filter((v) => inBounds(clean(v.date), explicitFrom, explicitTo))
      .slice()
      .sort((a, b) => clean(b.date).localeCompare(clean(a.date)));
  }

  const inVisitWindow = (dateValue: unknown): boolean => {
    const dt = normISODate(dateValue);
    return !!dt && !!windowFrom && dt >= windowFrom && dt <= windowTo;
  };

  // —— 真实检查：本次关联报告检验（保留原行为）+ 所选近期时段内已记录检验 ——
  const linkedSet = new Set(linkedReportIds);
  let selectedLabs: Lab[] = [];
  const recentReportIds = new Set<string>();
  if (isVisit) {
    const linkedLabs = labsAll.filter((r) => linkedSet.has(clean(r.reportId)));
    const recentLabs = labsAll.filter((r) => inVisitWindow(r.date));
    const seen = new Set<string>();
    selectedLabs = [];
    for (const r of [...linkedLabs, ...recentLabs]) {
      const id = clean(r.id);
      if (id) {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      selectedLabs.push(r);
    }
    for (const r of recentLabs) {
      const rid = clean(r.reportId);
      if (rid) recentReportIds.add(rid);
    }
  } else {
    selectedLabs = labsAll.filter((r) => inBounds(clean(r.date), explicitFrom, explicitTo));
    for (const r of selectedLabs) {
      const rid = clean(r.reportId);
      if (rid) recentReportIds.add(rid);
    }
  }
  selectedLabs.sort((a, b) =>
    (isAbnormalLab(b) ? 1 : 0) - (isAbnormalLab(a) ? 1 : 0)
    || clean(b.date).localeCompare(clean(a.date))
    || clean(a.name).localeCompare(clean(b.name)));

  // —— 报告来源：用统一标签区分同日同名报告 ——
  const sortedReports = sortReportsForPicker(reportsAll);
  const labelMap = reportLabelMap(sortedReports, labsAll);
  const reportRows: ReportSourceRow[] = [];
  for (const r of sortedReports) {
    const linked = linkedSet.has(r.id);
    const recent = recentReportIds.has(r.id);
    if (!linked && !recent) continue;
    const entry = labelMap.get(r.id);
    const relation = isVisit
      ? linked && recent
        ? '本次关联 · 近期检查'
        : linked ? '本次关联报告' : '近期检查来源'
      : '所选时段检查来源';
    reportRows.push({
      id: r.id,
      date: entry?.date || clean(r.date) || '日期待确认',
      title: entry?.titleWithIndex || clean(r.title) || '未命名报告',
      hospital: entry?.hospital || clean(r.hospital) || '医院未填',
      specimen: entry?.specimen || clean(r.specimen) || '样本未填',
      resultCount: entry?.resultCount ?? labsAll.filter((l) => clean(l.reportId) === r.id).length,
      label: entry?.label || clean(r.title) || '未命名报告',
      linked,
      recent,
      relation,
    });
  }

  // —— 当前用药与历史用药分开；状态在服但已暂停（pause 事件）或起止日期矛盾的不计入当前在服 ——
  const currentMeds: Medication[] = [];
  const pausedIds = new Set<string>();
  const conflictedMeds: Medication[] = [];
  const medConflicts: Record<string, string> = {};
  for (const m of medsAll) {
    if (normalizeMedStatus(m.status) !== 'active') continue;
    if (isPausedMedication(m, medEvents)) {
      pausedIds.add(m.id);
      continue;
    }
    const conflict = medStatusConflict(m, todayISO);
    if (conflict) {
      conflictedMeds.push(m);
      medConflicts[m.id] = conflict;
    } else {
      currentMeds.push(m);
    }
  }
  const conflictIds = new Set(conflictedMeds.map((m) => m.id));
  const historyMeds = medsAll.filter((m) => {
    if (conflictIds.has(m.id) || pausedIds.has(m.id)) return true;
    if (normalizeMedStatus(m.status) === 'active') return false;
    return isVisit
      ? m.visitId === visit!.id || medOverlapsRange(m, windowFrom, windowTo)
      : medOverlapsRange(m, explicitFrom, explicitTo);
  });

  // —— 近期症状 ——
  const symptoms = symptomsAll
    .filter((s) => (isVisit ? inVisitWindow(s.date) : inBounds(clean(s.date), explicitFrom, explicitTo)))
    .slice()
    .sort((a, b) => clean(b.date).localeCompare(clean(a.date)) || (b.createdAt || 0) - (a.createdAt || 0));

  // —— 不良反应：取 organizer.medEvents 中 kind=reaction 的事件 ——
  const medMap = new Map(medsAll.map((m) => [m.id, m]));
  const relevantMedIds = new Set([...currentMeds, ...historyMeds].map((m) => m.id));
  const reactions: ReactionRow[] = medEvents
    .filter((e) => {
      if (clean(e.kind).toLowerCase() !== 'reaction') return false;
      const dt = normISODate(e.date);
      if (dt) return isVisit ? inVisitWindow(dt) : inBounds(dt, explicitFrom, explicitTo);
      return relevantMedIds.has(clean(e.medId));
    })
    .map((e, i) => {
      const med = medMap.get(clean(e.medId));
      return {
        id: clean(e.id) || `adr-${i}`,
        date: clean(e.date),
        medName: clean(med?.name) || '未匹配到药物记录',
        dose: clean(e.dose),
        note: clean(e.note),
      };
    })
    .sort((a, b) => clean(b.date).localeCompare(clean(a.date)));

  const todos = todosAll.filter((t) => !done[t.id]);
  const allergies = allergiesAll.slice();
  const abnormalLabs = selectedLabs.filter(isAbnormalLab);

  const suggestedQuestions = buildSuggestedQuestions({
    abnormalLabs,
    allergies,
    reactions,
    currentMeds,
    conflictedMeds,
    medConflicts,
    symptoms,
    todos,
  });

  return {
    mode: isVisit ? 'visit' : 'range',
    visits,
    recentDays: days,
    windowFrom,
    windowTo,
    anchorDate,
    linkedReportIds,
    labs: selectedLabs,
    abnormalLabs,
    currentMeds,
    historyMeds,
    medConflicts,
    symptoms,
    reactions,
    todos,
    allergies,
    reports: reportRows,
    suggestedQuestions,
  };
}
