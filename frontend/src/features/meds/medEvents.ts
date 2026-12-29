// 用药生命周期：状态分类 + 独立事件（organizer.medEvents）。
// 状态仍保存在原有 medications 表；事件只记录当时情况，不改写当前剂量、状态或药品记录。
import type { Medication } from '../../api/types';

export type MedStatus = 'active' | 'stopped' | 'historical' | 'unknown';

export const MED_STATUS: [MedStatus, string][] = [
  ['active', '正在服用'],
  ['stopped', '已停用'],
  ['historical', '历史处方'],
  ['unknown', '不确定'],
];

const STATUS_ALIASES: Record<string, MedStatus> = {
  active: 'active',
  current: 'active',
  在服: 'active',
  正在服用: 'active',
  stopped: 'stopped',
  已停: 'stopped',
  已停用: 'stopped',
  historical: 'historical',
  history: 'historical',
  历史处方: 'historical',
  历史用药: 'historical',
  unknown: 'unknown',
  待确认: 'unknown',
  不确定: 'unknown',
};

/** 归一化药品状态：空白或旧值一律不视为在服，历史处方只归为历史处方。 */
export function normalizeMedStatus(status: unknown): MedStatus {
  const raw = String(status ?? '').trim();
  if (!raw) return 'unknown';
  return STATUS_ALIASES[raw] || STATUS_ALIASES[raw.toLowerCase()] || 'unknown';
}

export function medStatusLabel(status: unknown): string {
  const key = normalizeMedStatus(status);
  const hit = MED_STATUS.find((item) => item[0] === key);
  return hit ? hit[1] : '';
}

/** 只有明确标记为在服才算当前用药，历史处方、已停用与不确定都不算。 */
export function isCurrentMedication(m: Pick<Medication, 'status'> | null | undefined): boolean {
  return !!m && normalizeMedStatus(m.status) === 'active';
}

const isoDateOnly = (value: unknown): string => {
  const s = String(value ?? '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
};

/** 记录为「正在服用」但起止日期矛盾时返回原因，否则返回空串。 */
export function medStatusConflict(
  m: Pick<Medication, 'status' | 'startDate' | 'endDate'>,
  today: string,
): string {
  if (normalizeMedStatus(m.status) !== 'active') return '';
  const todayISO = isoDateOnly(today);
  const start = isoDateOnly(m.startDate);
  const end = isoDateOnly(m.endDate);
  if (start && end && end < start) return `停止日期 ${end} 早于开始日期 ${start}`;
  if (todayISO && end && end < todayISO) {
    return `记录为正在服用，但已填停止日期 ${end}（早于今天 ${todayISO}）`;
  }
  if (todayISO && start && start > todayISO) {
    return `记录为正在服用，但开始日期 ${start} 晚于今天 ${todayISO}`;
  }
  return '';
}

export type MedEventKind = 'dose' | 'reaction' | 'stop' | 'start' | 'pause' | 'resume';

export interface MedEvent {
  id: string;
  medId: string;
  date: string;
  kind: MedEventKind;
  dose: string;
  note: string;
}

export const MED_EVENT_KINDS: [MedEventKind, string][] = [
  ['dose', '剂量调整'],
  ['reaction', '不良反应'],
  ['pause', '暂停'],
  ['resume', '恢复'],
  ['stop', '停药'],
  ['start', '开始服用'],
];

export function isMedEventKind(value: unknown): value is MedEventKind {
  return value === 'dose' || value === 'reaction' || value === 'stop' || value === 'start' || value === 'pause' || value === 'resume';
}

export function medEventLabel(kind: unknown): string {
  const hit = MED_EVENT_KINDS.find((item) => item[0] === kind);
  return hit ? hit[1] : '';
}

const eventUid = () => 'mev' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const textOf = (value: unknown): string => (value === null || value === undefined ? '' : String(value));

export interface MedEventInput {
  id?: string;
  medId: string;
  date: string;
  kind: MedEventKind;
  dose?: string;
  note?: string;
}

export function createMedEvent(input: MedEventInput): MedEvent {
  const id = String(input.id || '').trim();
  return {
    id: id || eventUid(),
    medId: String(input.medId || '').trim(),
    date: String(input.date || '').trim(),
    kind: input.kind,
    dose: String(input.dose || '').trim(),
    note: String(input.note || '').trim(),
  };
}

/** 仅接受四种事件类型；丢弃缺少药品 id / 事件 id 或格式不合法的旧数据。 */
export function normalizeMedEvents(raw: unknown): MedEvent[] {
  if (!Array.isArray(raw)) return [];
  const out: MedEvent[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const id = textOf(row.id);
    const medId = textOf(row.medId);
    if (!id.trim() || !medId.trim() || !isMedEventKind(row.kind) || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      medId,
      date: textOf(row.date),
      kind: row.kind,
      dose: textOf(row.dose),
      note: textOf(row.note),
    });
  }
  return out;
}

function organizerRecord(source: unknown): Record<string, unknown> | null {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  const rec = source as Record<string, unknown>;
  const organizer = rec.organizer;
  if (organizer && typeof organizer === 'object' && !Array.isArray(organizer)) {
    return organizer as Record<string, unknown>;
  }
  return rec;
}

/** 读取 organizer.medEvents；也接受直接传入 organizer 对象。 */
export function readMedEvents(source: unknown): MedEvent[] {
  const organizer = organizerRecord(source);
  if (!organizer) return [];
  return normalizeMedEvents(organizer.medEvents);
}

/** 只取 data.organizer 下的 medEvents，不触碰其他顶层键。 */
export function medEventsFromOrganizer(organizer: unknown): MedEvent[] {
  if (!organizer || typeof organizer !== 'object' || Array.isArray(organizer)) return [];
  return normalizeMedEvents((organizer as Record<string, unknown>).medEvents);
}

/** 当前成员快照内按药品 id 隔离，按日期倒序回看；不改动原数组。 */
export function medEventsFor(source: unknown, medId: string): MedEvent[] {
  const target = String(medId || '');
  if (!target) return [];
  return readMedEvents(source)
    .filter((event) => event.medId === target)
    .sort((a, b) => b.date.localeCompare(a.date));
}

export const medEventsOf = medEventsFor;

/** 追加事件返回新数组；不修改传入快照或事件。 */
export function appendMedEvent(source: unknown, event: MedEvent): MedEvent[] {
  return [...readMedEvents(source).filter((item) => item.id !== event.id), event];
}

/** 按药品 id + 事件 id 删除，避免误删其他药品或成员的事件。 */
export function removeMedEvent(source: unknown, medId: string, eventId: string): MedEvent[] {
  return readMedEvents(source).filter(
    (event) => !(event.medId === medId && event.id === eventId),
  );
}
