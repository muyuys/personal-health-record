// 用药生命周期辅助：库存元信息、打卡清单、方案分类与复诊用药文本。
import type { Medication } from '../../api/types';
import { normalizeMedStatus } from './medEvents';
import type { MedEvent, MedEventKind } from './medEvents';

export interface MedMeta {
  spec?: string;
  stockCount?: number;
  dailyUnits?: number;
  stockUpdatedAt?: string;
  checkinEnabled?: boolean;
}

function clean(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return null;
    const n = Number(text);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function unwrapRecord(raw: unknown, key: string): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const inner = rec[key];
  if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
    return inner as Record<string, unknown>;
  }
  return rec;
}

export function parseMedMeta(raw: unknown): Record<string, MedMeta> {
  const out: Record<string, MedMeta> = {};
  const source = unwrapRecord(raw, 'medMeta');
  if (!source) return out;
  for (const [key, value] of Object.entries(source)) {
    const medId = key.trim();
    if (!medId) continue;
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const row = value as Record<string, unknown>;
    const meta: MedMeta = {};
    const spec = clean(row.spec);
    if (spec) meta.spec = spec;
    const stockCount = toFiniteNumber(row.stockCount);
    if (stockCount !== null && stockCount >= 0) meta.stockCount = stockCount;
    const dailyUnits = toFiniteNumber(row.dailyUnits);
    if (dailyUnits !== null && dailyUnits > 0) meta.dailyUnits = dailyUnits;
    const stockUpdatedAt = clean(row.stockUpdatedAt);
    if (stockUpdatedAt) meta.stockUpdatedAt = stockUpdatedAt;
    if (typeof row.checkinEnabled === 'boolean') meta.checkinEnabled = row.checkinEnabled;
    if (Object.keys(meta).length > 0) out[medId] = meta;
  }
  return out;
}

export function parseMedCheckins(raw: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const source = unwrapRecord(raw, 'medCheckins');
  if (!source) return out;
  for (const [key, value] of Object.entries(source)) {
    const medId = key.trim();
    if (!medId || !Array.isArray(value)) continue;
    const dates: string[] = [];
    for (const item of value) {
      if (typeof item !== 'string') continue;
      const date = item.trim();
      if (date && !dates.includes(date)) dates.push(date);
    }
    if (dates.length > 0) out[medId] = dates;
  }
  return out;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function parseUtcDate(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const time = Date.UTC(year, month - 1, day);
  const date = new Date(time);
  if (
    date.getUTCFullYear() !== year
    || date.getUTCMonth() !== month - 1
    || date.getUTCDate() !== day
  ) {
    return null;
  }
  return time;
}

function formatUtcDate(time: number): string {
  const date = new Date(time);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

function normalizeToday(today?: string): string {
  const text = clean(today);
  return parseUtcDate(text) !== null ? text : todayIso();
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function estimateRunOutDate(
  meta: MedMeta | undefined,
  today?: string,
): { remainingDays: number; runOutDate: string; lowStock: boolean } | null {
  if (!meta) return null;
  const stockCount = toFiniteNumber(meta.stockCount);
  const dailyUnits = toFiniteNumber(meta.dailyUnits);
  if (stockCount === null || stockCount < 0) return null;
  if (dailyUnits === null || dailyUnits <= 0) return null;

  const todayDate = normalizeToday(today);
  const todayTime = parseUtcDate(todayDate);
  if (todayTime === null) return null;

  const totalDays = Math.floor(stockCount / dailyUnits);
  const updatedAt = clean(meta.stockUpdatedAt);
  const updatedTime = parseUtcDate(updatedAt);
  let elapsed = 0;
  if (updatedTime !== null && todayTime > updatedTime) {
    elapsed = Math.floor((todayTime - updatedTime) / DAY_MS);
  }
  const remainingDays = Math.max(0, totalDays - elapsed);
  const runOutDate = formatUtcDate(todayTime + remainingDays * DAY_MS);
  return {
    remainingDays,
    runOutDate,
    lowStock: remainingDays <= 7,
  };
}

export function toggleMedCheckin(
  checkins: Record<string, string[]>,
  date: string,
  medId: string,
): Record<string, string[]> {
  const day = clean(date);
  const id = clean(medId);
  const base: Record<string, string[]> = checkins && typeof checkins === 'object' ? checkins : {};
  if (!day || !id) return { ...base };
  const current = Array.isArray(base[id]) ? base[id] : [];
  const next = current.includes(day)
    ? current.filter((item) => item !== day)
    : [...current, day];
  return { ...base, [id]: next };
}

const LIFECYCLE_EVENT_KINDS: readonly MedEventKind[] = ['start', 'pause', 'resume', 'stop'];

function lastLifecycleEvent(
  medId: string,
  medEvents: readonly { medId?: string; kind?: string; date?: string }[] | undefined,
): { medId?: string; kind?: string; date?: string } | null {
  const id = clean(medId);
  if (!id || !Array.isArray(medEvents)) return null;
  let last: { medId?: string; kind?: string; date?: string } | null = null;
  let lastDate = '';
  for (const event of medEvents) {
    if (!event || clean(event.medId) !== id) continue;
    if (!LIFECYCLE_EVENT_KINDS.includes(event.kind as MedEventKind)) continue;
    const date = clean(event.date);
    if (!last || date >= lastDate) {
      last = event;
      lastDate = date;
    }
  }
  return last;
}

export type EffectiveMedStatus = 'active' | 'paused' | 'stopped' | 'unknown';

export function isPausedMedication(
  med: Pick<Medication, 'id' | 'status'> | null | undefined,
  medEvents?: readonly { medId?: string; kind?: string; date?: string }[],
): boolean {
  if (!med || normalizeMedStatus(med.status) !== 'active') return false;
  const last = lastLifecycleEvent(med.id, medEvents);
  return !!last && last.kind === 'pause';
}

/** 统一用药有效状态：结合药品基础状态与最近一次暂停/恢复事件，供全站各模块共用。 */
export function effectiveMedStatus(
  med: Pick<Medication, 'id' | 'status'> | null | undefined,
  medEvents?: readonly { medId?: string; kind?: string; date?: string }[],
): EffectiveMedStatus {
  const status = normalizeMedStatus(med?.status);
  if (status === 'active') {
    return isPausedMedication(med, medEvents) ? 'paused' : 'active';
  }
  if (status === 'historical' || status === 'stopped') return 'stopped';
  return 'unknown';
}

export function effectiveMedStatusLabel(
  med: Pick<Medication, 'id' | 'status'> | null | undefined,
  medEvents?: readonly { medId?: string; kind?: string; date?: string }[],
): string {
  const eff = effectiveMedStatus(med, medEvents);
  if (eff === 'active') return '在服';
  if (eff === 'paused') return '已暂停';
  if (eff === 'stopped') return '已停';
  return '待确认';
}

/** 统一获取当前实际在服药品（排除已停、待确认以及已暂停的药品）。 */
export function getActiveMedications<T extends Pick<Medication, 'id' | 'status'>>(
  meds: readonly T[] | null | undefined,
  medEvents?: readonly { medId?: string; kind?: string; date?: string }[],
): T[] {
  if (!Array.isArray(meds)) return [];
  return meds.filter((med) => effectiveMedStatus(med, medEvents) === 'active');
}

export function compareMedPlans(meds: Medication[], medEvents?: MedEvent[]): {
  current: Medication[];
  history: Medication[];
  unknown: Medication[];
  paused: Medication[];
} {
  const current: Medication[] = [];
  const history: Medication[] = [];
  const unknown: Medication[] = [];
  const paused: Medication[] = [];
  const list = Array.isArray(meds) ? meds : [];
  for (const med of list) {
    const status = normalizeMedStatus(med?.status);
    if (status === 'active') {
      if (isPausedMedication(med, medEvents)) paused.push(med);
      else current.push(med);
    } else if (status === 'historical' || status === 'stopped') history.push(med);
    else unknown.push(med);
  }
  return { current, history, unknown, paused };
}

export function formatVisitMedList(
  meds: Medication[],
  metaMap?: Record<string, MedMeta>,
  medEvents?: MedEvent[],
): string {
  const list = Array.isArray(meds) ? meds : [];
  const lines = list
    .filter(
      (med) =>
        normalizeMedStatus(med?.status) === 'active' && !isPausedMedication(med, medEvents),
    )
    .map((med) => {
      const meta = metaMap ? metaMap[med.id] : undefined;
      return [
        `名称：${clean(med.name) || '未填写'}`,
        `规格：${clean(meta?.spec) || '未填写'}`,
        `剂量：${clean(med.dose) || '未填写'}`,
        `频次：${clean(med.frequency) || '未填写'}`,
        `途径：${clean(med.route) || '未填写'}`,
        `用途：${clean(med.purpose) || '未填写'}`,
        `起服日期：${clean(med.startDate) || '未填写'}`,
      ].join('；');
    });
  return lines.join('\n');
}
