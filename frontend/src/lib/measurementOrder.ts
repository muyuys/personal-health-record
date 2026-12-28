// 测量记录的展示顺序与「最近一条」判断。
// 规则：
//   - 日期不同按日期排序；
//   - 同一天只有在两条记录都有可靠且不相等的时刻时，才按时刻排序/比较；
//   - 同一天缺时刻、时刻无效或时刻相同 → 先后未确定（比较返回 0，并列保留输入顺序）；
//   - 永不使用 id / createdAt 冒充采样时刻。
export interface MeasurementTiming {
  date?: unknown;
  observedAt?: unknown;
  measuredTime?: unknown;
}

export interface LatestPick<T> {
  latest: T | null;
  candidates: T[];
}

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const OBSERVED_AT_RE = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i;

/** Vital.measuredTime：仅接受严格 HH:mm（00:00–23:59）。 */
export function parseMeasuredTime(value: unknown): string | null {
  const s = String(value ?? '').trim();
  return HHMM_RE.test(s) ? s : null;
}

/** Lab.observedAt：仅当日期与记录 date 一致且能解析出时分时，才视为可靠时刻。 */
export function observedAtTime(observedAt: unknown, date: unknown): string | null {
  const raw = String(observedAt ?? '').trim();
  if (!raw) return null;
  const direct = parseMeasuredTime(raw);
  if (direct) return direct;
  const timeOnly = /^(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(raw);
  if (timeOnly) return parseMeasuredTime(`${timeOnly[1]}:${timeOnly[2]}`);
  const m = OBSERVED_AT_RE.exec(raw);
  if (!m) return null;
  const day = String(date ?? '').trim();
  if (!day || m[1] !== day) return null;
  return parseMeasuredTime(`${m[2]}:${m[3]}`);
}

/** 读取一条记录的可靠 HH:mm；检验用 observedAt，体征用 measuredTime，其他类型没有日内时刻。 */
export function reliableMeasurementTime(
  record: MeasurementTiming | null | undefined,
  kind?: string,
): string | null {
  if (!record) return null;
  if (kind === 'labs') return observedAtTime(record.observedAt, record.date);
  if (kind === 'vitals') return parseMeasuredTime(record.measuredTime);
  if (kind) return null;
  const measured = String(record.measuredTime ?? '').trim();
  if (measured) return parseMeasuredTime(measured);
  return observedAtTime(record.observedAt, record.date);
}

/** 升序比较：日期优先，同日仅在双方都有可靠且不相等的时刻时按时分比较，否则返回 0（并列）。 */
export function compareMeasurements<T extends MeasurementTiming>(
  a: T,
  b: T,
  kind?: string,
): -1 | 0 | 1 {
  const da = String(a.date ?? '').trim();
  const db = String(b.date ?? '').trim();
  if (da !== db) return da < db ? -1 : 1;
  const ta = reliableMeasurementTime(a, kind);
  const tb = reliableMeasurementTime(b, kind);
  if (ta && tb && ta !== tb) return ta < tb ? -1 : 1;
  return 0;
}

/** 稳定排序：并列（同日且先后未确定）保持传入顺序，不借助 id 或 createdAt。 */
export function sortMeasurements<T extends MeasurementTiming>(
  records: readonly T[],
  direction: 'asc' | 'desc' = 'asc',
  kind?: string,
): T[] {
  const dir = direction === 'desc' ? -1 : 1;
  return records
    .map((record, index) => ({ record, index }))
    .sort((a, b) => dir * compareMeasurements(a.record, b.record, kind) || a.index - b.index)
    .map((item) => item.record);
}

/**
 * 找出最近一条记录。
 * 最近日期只有一条，或同日多条均有可靠且互不相同的时刻时，返回唯一的 latest；
 * 否则 latest 为 null，candidates 为无法区分先后的并列候选。
 */
export function pickLatestMeasurement<T extends MeasurementTiming>(
  records: readonly T[],
  kind?: string,
): LatestPick<T> {
  if (!records.length) return { latest: null, candidates: [] };
  const dateOf = (record: T) => String(record.date ?? '').trim();
  let lastDate = dateOf(records[0]);
  for (const record of records) {
    const day = dateOf(record);
    if (day > lastDate) lastDate = day;
  }
  const dayRecords = records.filter((record) => dateOf(record) === lastDate);
  if (dayRecords.length === 1) return { latest: dayRecords[0], candidates: [] };

  const timed = dayRecords.map((record) => ({
    record,
    time: reliableMeasurementTime(record, kind),
  }));
  if (timed.every((item) => item.time)) {
    let maxTime = timed[0].time as string;
    for (const item of timed) {
      const time = item.time as string;
      if (time > maxTime) maxTime = time;
    }
    const top = timed.filter((item) => item.time === maxTime).map((item) => item.record);
    if (top.length === 1) return { latest: top[0], candidates: [] };
    return { latest: null, candidates: sortMeasurements(top, 'asc', kind) };
  }
  return { latest: null, candidates: sortMeasurements(dayRecords, 'asc', kind) };
}

/** 同一天（或一组同日记录）的先后是否无法确定：存在缺失/无效时刻，或时刻重复。 */
export function hasUncertainSameDayOrder<T extends MeasurementTiming>(
  records: readonly T[],
  kind?: string,
): boolean {
  if (records.length < 2) return false;
  const seen = new Set<string>();
  for (const record of records) {
    const time = reliableMeasurementTime(record, kind);
    if (!time || seen.has(time)) return true;
    seen.add(time);
  }
  return false;
}

export interface LabDayIdentity extends MeasurementTiming {
  id?: unknown;
  name?: unknown;
  stdName?: unknown;
  unit?: unknown;
}

/**
 * 找出「同一检验（标准名优先，否则原名）+ 同单位 + 同日」多条且先后未确定的记录 id。
 * 用于搜索结果给这些记录加「当日多条 · 先后未确定」说明，同时保留每条记录及其来源。
 */
export function uncertainSameDayLabIds(records: readonly LabDayIdentity[]): Set<string> {
  const byKey = new Map<string, LabDayIdentity[]>();
  for (const record of records) {
    const name = String(record.stdName ?? '').trim() || String(record.name ?? '').trim();
    const unit = String(record.unit ?? '').trim();
    const day = String(record.date ?? '').trim();
    const key = [name, unit, day].join('\u0001');
    const list = byKey.get(key);
    if (list) list.push(record);
    else byKey.set(key, [record]);
  }
  const ids = new Set<string>();
  for (const group of byKey.values()) {
    if (!hasUncertainSameDayOrder(group, 'labs')) continue;
    for (const record of group) {
      const id = String(record.id ?? '').trim();
      if (id) ids.add(id);
    }
  }
  return ids;
}

/**
 * 生成日粒度趋势点：
 *   - 同一天只有一条数值记录时直接取该记录；
 *   - 同一天有多条数值记录，且各自都有可靠且互不相同的时刻时，取当天最后一次作为该日曲线点；
 *   - 同一天有多条数值记录但缺可靠时刻、时刻无效或时刻重复时，整日不绘制，避免画出虚假的先后次序。
 * 返回未绘制的原始记录，供页面提示并引导查看逐次记录。
 */
export function unambiguousDailySeries<T extends MeasurementTiming>(
  records: readonly T[],
  valueOf: (record: T) => number | null | undefined,
  kind?: string,
): { points: { date: string; value: number }[]; omitted: T[] } {
  const sorted = sortMeasurements(records, 'asc', kind);
  const byDate = new Map<string, T[]>();
  for (const record of sorted) {
    const value = valueOf(record);
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    const day = String(record.date ?? '').trim();
    if (!byDate.has(day)) byDate.set(day, []);
    byDate.get(day)!.push(record);
  }
  const points: { date: string; value: number }[] = [];
  const omitted: T[] = [];
  for (const [day, dayRecords] of byDate) {
    if (dayRecords.length === 1) {
      points.push({ date: day, value: valueOf(dayRecords[0]) as number });
    } else if (!hasUncertainSameDayOrder(dayRecords, kind)) {
      let last = dayRecords[0];
      let lastTime = reliableMeasurementTime(last, kind) as string;
      for (const record of dayRecords) {
        const time = reliableMeasurementTime(record, kind) as string;
        if (time > lastTime) {
          last = record;
          lastTime = time;
        }
      }
      points.push({ date: day, value: valueOf(last) as number });
    } else {
      omitted.push(...dayRecords);
    }
  }
  points.sort((a, b) => a.date.localeCompare(b.date));
  return { points, omitted };
}
