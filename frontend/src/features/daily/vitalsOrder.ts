// 体征同日排序与趋势聚合（Task 039）。
// 约定：measuredTime 是实际测量时分，不是录入时间；createdAt 只用于判断「最后录入」及同分次序，绝不展示为测量时间。
import type { Vital } from '../../api/types';

export type VitalMetric = 'systolic' | 'diastolic' | 'pulse' | 'temperature' | 'spo2' | 'glucose';

const TIME_RE = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

/** 规范化实际测量时分：仅接受 24 小时制 HH:mm（容忍 H:mm / HH:mm:ss），空值或非法值视为未知。 */
export function normalizeMeasuredTime(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const m = TIME_RE.exec(raw.trim());
  if (!m) return undefined;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const sec = m[3] === undefined ? 0 : Number(m[3]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || !Number.isInteger(sec)) return undefined;
  if (h < 0 || h > 23 || min < 0 || min > 59 || sec < 0 || sec > 59) return undefined;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

export function vitalMeasuredTime(v: Vital): string | undefined {
  return normalizeMeasuredTime(v.measuredTime);
}

export function vitalValue(v: Vital, key: VitalMetric): number | null {
  const raw = v[key];
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

interface IndexedVital {
  v: Vital;
  i: number;
  t: string | undefined;
}

function createdAt(v: Vital): number {
  return typeof v.createdAt === 'number' && Number.isFinite(v.createdAt) ? v.createdAt : 0;
}

/** 录入先后：createdAt 在前；同毫秒（或旧数据无 createdAt）退回原始数组顺序。 */
function compareEntry(a: IndexedVital, b: IndexedVital): number {
  return createdAt(a.v) - createdAt(b.v) || a.i - b.i;
}

/**
 * 同日组排序：
 * - 该组每条都有合法测量时分 → 按实际时分升序，同分再按录入先后；
 * - 否则该日无明确测量先后 → 按录入先后（只用于确定「最后录入」，不当作测量时间）。
 */
function orderDayGroup(items: IndexedVital[]): IndexedVital[] {
  if (items.length > 1 && items.every((x) => Boolean(x.t))) {
    return items.slice().sort((a, b) => {
      const ta = a.t as string;
      const tb = b.t as string;
      return (ta < tb ? -1 : ta > tb ? 1 : 0) || compareEntry(a, b);
    });
  }
  return items.slice().sort(compareEntry);
}

function groupByDate(items: IndexedVital[]): Map<string, IndexedVital[]> {
  const groups = new Map<string, IndexedVital[]>();
  items.forEach((item) => {
    const arr = groups.get(item.v.date);
    if (arr) arr.push(item);
    else groups.set(item.v.date, [item]);
  });
  return groups;
}

/** 全量体征明细排序：日期升序；同日按上述规则，结果不再依赖后端返回顺序。 */
export function orderVitals(list: Vital[]): Vital[] {
  const groups = groupByDate(list.map((v, i) => ({ v, i, t: vitalMeasuredTime(v) })));
  const out: Vital[] = [];
  Array.from(groups.keys())
    .sort((a, b) => a.localeCompare(b))
    .forEach((date) => {
      orderDayGroup(groups.get(date) as IndexedVital[]).forEach((x) => out.push(x.v));
    });
  return out;
}

export interface VitalDayInfo {
  count: number;
  /** 该日全部记录都有合法 HH:mm 测量时间 */
  timesComplete: boolean;
  /** 按录入先后（createdAt，再原始顺序）最后录入的一条 */
  lastEnteredId: string;
  /** 测量时间完整，但最新时刻有多条重复记录 */
  tiedLatestTime: boolean;
}

/** 按原始列表汇总每一天的条数、时间完整性与最后录入者。 */
export function vitalDayInfo(list: Vital[]): Map<string, VitalDayInfo> {
  const groups = groupByDate(list.map((v, i) => ({ v, i, t: vitalMeasuredTime(v) })));
  const out = new Map<string, VitalDayInfo>();
  groups.forEach((items, date) => {
    const timesComplete = items.every((x) => Boolean(x.t));
    const byEntry = items.slice().sort(compareEntry);
    const lastEnteredId = byEntry[byEntry.length - 1].v.id;
    let tiedLatestTime = false;
    if (timesComplete) {
      const ordered = orderDayGroup(items);
      tiedLatestTime = ordered.length > 1
        && ordered[ordered.length - 2].t === ordered[ordered.length - 1].t;
    }
    out.set(date, { count: items.length, timesComplete, lastEnteredId, tiedLatestTime });
  });
  return out;
}

export interface VitalLatest {
  record: Vital;
  /** 该指标在最近一天的记录条数（只统计有该指标值的记录） */
  dateCount: number;
  timesComplete: boolean;
  /**
   * time：按实际测量时分得到最近一条；
   * last-entered：同日无明确先后（缺时间或最新时刻重复），仅表示「最后录入」。
   */
  marker: 'time' | 'last-entered';
  tiedLatestTime: boolean;
}

/** 在满足 hasValue 的记录中取最近一次：先看日期，同日按测量时分或录入先后。 */
export function latestVital(list: Vital[], hasValue: (v: Vital) => boolean): VitalLatest | null {
  const matching: IndexedVital[] = [];
  list.forEach((v, i) => {
    if (hasValue(v)) matching.push({ v, i, t: vitalMeasuredTime(v) });
  });
  if (!matching.length) return null;
  const groups = groupByDate(matching);
  const dates = Array.from(groups.keys()).sort((a, b) => a.localeCompare(b));
  const items = groups.get(dates[dates.length - 1]) as IndexedVital[];
  const ordered = orderDayGroup(items);
  const last = ordered[ordered.length - 1];
  const timesComplete = items.every((x) => Boolean(x.t));
  const tiedLatestTime = timesComplete && ordered.length > 1
    && ordered[ordered.length - 2].t === last.t;
  const marker: VitalLatest['marker'] = items.length > 1 && (!timesComplete || tiedLatestTime)
    ? 'last-entered'
    : 'time';
  return { record: last.v, dateCount: items.length, timesComplete, marker, tiedLatestTime };
}

export function latestVitalForMetric(list: Vital[], metric: VitalMetric): VitalLatest | null {
  return latestVital(list, (v) => vitalValue(v, metric) !== null);
}

export interface VitalTrend {
  /** 每个有记录的自然日一个点，同日多条不展开成日内折线 */
  points: { date: string; value: number }[];
  dayCount: number;
  recordCount: number;
}

/**
 * 趋势点：只按自然日聚合，每日取该指标按同日规则排最后的一条。
 * 单日多条只保留一个点；缺失该字段的记录不参与该指标；重复时分按录入先后取后者。
 */
export function vitalTrend(list: Vital[], metric: VitalMetric): VitalTrend {
  const groups = new Map<string, IndexedVital[]>();
  let recordCount = 0;
  list.forEach((v, i) => {
    if (vitalValue(v, metric) === null) return;
    recordCount += 1;
    const item: IndexedVital = { v, i, t: vitalMeasuredTime(v) };
    const arr = groups.get(v.date);
    if (arr) arr.push(item);
    else groups.set(v.date, [item]);
  });
  const points: { date: string; value: number }[] = [];
  Array.from(groups.keys())
    .sort((a, b) => a.localeCompare(b))
    .forEach((date) => {
      const ordered = orderDayGroup(groups.get(date) as IndexedVital[]);
      const last = ordered[ordered.length - 1];
      const value = vitalValue(last.v, metric);
      if (value !== null) points.push({ date, value });
    });
  return { points, dayCount: points.length, recordCount };
}
