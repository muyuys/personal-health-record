// 指标对比、时间范围对照、超参考范围追踪与用药事件标记的纯逻辑。
// 不依赖 DOM，便于单测；同日先后规则统一复用 measurementOrder。
import { pickLatestMeasurement, sortMeasurements, unambiguousDailySeries } from '../../lib/measurementOrder';
import type { WindowMetricGroup, WindowMetricsRecord } from '../../lib/globals.d';

export type OutOfRangeSide = 'high' | 'low';

const finiteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const text = (v: unknown) => String(v ?? '').trim();

export function formatMetricNumber(v: number | null | undefined): string {
  return v === null || v === undefined || !Number.isFinite(v) ? '—' : String(Number(Number(v).toPrecision(10)));
}

export function formatMetricResult(row: WindowMetricsRecord): string {
  return row.value === null ? row.qualitative || '—' : (row.comparator || '') + formatMetricNumber(row.value);
}

export function formatRangeText(row: WindowMetricsRecord): string {
  if (row.low === null && row.high === null) return '未记录';
  return `${row.low === null ? '—' : formatMetricNumber(row.low)} – ${row.high === null ? '—' : formatMetricNumber(row.high)}`;
}

/** 与明细表一致：标记 H/L，或精确比较符下超出记录自带参考范围。 */
export function outOfRangeSide(row: WindowMetricsRecord): OutOfRangeSide | null {
  const exact = !row.comparator || row.comparator === '=';
  if (row.flag === 'H' || (exact && row.value !== null && row.high !== null && row.value > row.high)) return 'high';
  if (row.flag === 'L' || (exact && row.value !== null && row.low !== null && row.value < row.low)) return 'low';
  return null;
}

/** 日期闭区间筛选；from/to 为空表示不设该侧边界。 */
export function filterByRange(
  records: readonly WindowMetricsRecord[],
  from = '',
  to = '',
): WindowMetricsRecord[] {
  const f = text(from);
  const t = text(to);
  return records.filter((record) => {
    const day = text(record.date);
    if (!day) return false;
    if (f && day < f) return false;
    if (t && day > t) return false;
    return true;
  });
}

export interface CompareSeries {
  key: string;
  label: string;
  unit: string;
  specimen: string;
  kind: string;
  recordCount: number;
  points: { date: string; value: number }[];
  omitted: WindowMetricsRecord[];
  omittedDayCount: number;
}

export interface CompareChartGroup {
  key: string;
  unit: string;
  specimen: string;
  kind: string;
  series: CompareSeries[];
}

export interface CompareSkipped {
  key: string;
  label: string;
  reason: string;
}

/**
 * 多指标对比分组：按「来源类型 + 单位 + 样本」分组，不同单位或样本不共用数值轴。
 * 每条曲线沿用 unambiguousDailySeries（同日先后不确定或时刻重复的日期不绘制）。
 */
export function buildCompareGroups(
  groups: readonly WindowMetricGroup[],
  selectedKeys: readonly string[],
  from = '',
  to = '',
): { groups: CompareChartGroup[]; skipped: CompareSkipped[] } {
  const byKey = new Map(groups.map((g) => [g.key, g]));
  const chartGroups = new Map<string, CompareChartGroup>();
  const skipped: CompareSkipped[] = [];
  const seen = new Set<string>();

  for (const key of selectedKeys) {
    if (seen.has(key)) continue;
    seen.add(key);
    const g = byKey.get(key);
    if (!g) continue;

    const records = filterByRange(g.records, from, to);
    if (!records.length) {
      skipped.push({ key: g.key, label: g.label, reason: '当前时间范围没有记录' });
      continue;
    }
    const numeric = records.filter((r) => finiteNumber(r.value));
    if (!numeric.length) {
      skipped.push({ key: g.key, label: g.label, reason: '定性结果，不转换为数值曲线' });
      continue;
    }

    const unit = text(g.unit) || '无单位';
    const specimen = g.kind === 'labs' ? text(g.detail) || '样本未记录' : '';
    const groupKey = [g.kind, unit, specimen].join('\u0001');
    let chartGroup = chartGroups.get(groupKey);
    if (!chartGroup) {
      chartGroup = { key: groupKey, unit, specimen, kind: g.kind, series: [] };
      chartGroups.set(groupKey, chartGroup);
    }

    const daily = unambiguousDailySeries(
      numeric,
      (r) => (finiteNumber(r.value) ? r.value : null),
      g.kind,
    );
    if (!daily.points.length) {
      skipped.push({ key: g.key, label: g.label, reason: '同日多条结果先后未确定或时刻重复，未能绘制曲线' });
      continue;
    }
    const omittedDays = new Set(daily.omitted.map((r) => text(r.date)).filter(Boolean));
    chartGroup.series.push({
      key: g.key,
      label: g.label,
      unit,
      specimen,
      kind: g.kind,
      recordCount: records.length,
      points: daily.points,
      omitted: daily.omitted,
      omittedDayCount: omittedDays.size,
    });
  }

  const outGroups = [...chartGroups.values()]
    .filter((group) => group.series.length > 0)
    .map((group) => ({
      ...group,
      series: group.series.slice().sort((a, b) => a.label.localeCompare(b.label, 'zh')),
    }))
    .sort(
      (a, b) =>
        a.unit.localeCompare(b.unit, 'zh') ||
        a.specimen.localeCompare(b.specimen, 'zh') ||
        a.kind.localeCompare(b.kind),
    );
  return { groups: outGroups, skipped };
}

export interface RangeSummary {
  from: string;
  to: string;
  count: number;
  dayCount: number;
  numericCount: number;
  mean: number | null;
  min: number | null;
  max: number | null;
  latest: WindowMetricsRecord | null;
  latestCandidates: WindowMetricsRecord[];
  outOfRangeTotal: number;
  outOfRangeHigh: number;
  outOfRangeLow: number;
}

/** 单个时间范围内的记录对照摘要；最近一条复用 pickLatestMeasurement 的同日规则。 */
export function summarizeRange(
  records: readonly WindowMetricsRecord[],
  kind: string,
  from = '',
  to = '',
): RangeSummary {
  const rows = filterByRange(records, from, to);
  const numeric = rows.filter((r) => finiteNumber(r.value));
  const values = numeric.map((r) => r.value as number);
  const pick = pickLatestMeasurement(rows, kind);
  const days = new Set(rows.map((r) => text(r.date)).filter(Boolean));
  let high = 0;
  let low = 0;
  for (const row of rows) {
    const side = outOfRangeSide(row);
    if (side === 'high') high += 1;
    else if (side === 'low') low += 1;
  }
  return {
    from: text(from),
    to: text(to),
    count: rows.length,
    dayCount: days.size,
    numericCount: numeric.length,
    mean: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null,
    min: values.length ? Math.min(...values) : null,
    max: values.length ? Math.max(...values) : null,
    latest: pick.latest,
    latestCandidates: pick.candidates,
    outOfRangeTotal: high + low,
    outOfRangeHigh: high,
    outOfRangeLow: low,
  };
}

export interface OutOfRangeEntry {
  record: WindowMetricsRecord;
  side: OutOfRangeSide;
}

/** 超出参考范围的记录，按现有逐次记录同日规则倒序。 */
export function collectOutOfRange(
  records: readonly WindowMetricsRecord[],
  kind: string,
): OutOfRangeEntry[] {
  const ordered = sortMeasurements(records, 'desc', kind);
  const out: OutOfRangeEntry[] = [];
  for (const record of ordered) {
    const side = outOfRangeSide(record);
    if (side) out.push({ record, side });
  }
  return out;
}

export type MedEventType = 'start' | 'stop' | 'dose' | 'other';

export interface RawMedEvent {
  id?: unknown;
  medId?: unknown;
  date?: unknown;
  kind?: unknown;
  dose?: unknown;
  note?: unknown;
}

export interface MedEventRecord {
  id: string;
  medId: string;
  date: string;
  rawKind: string;
  type: MedEventType;
  dose: string;
  note: string;
  medName: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidDate(v: unknown): v is string {
  const s = text(v);
  if (!DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function classifyMedEventKind(raw: unknown): MedEventType {
  const s = text(raw).toLowerCase();
  if (!s) return 'other';
  if (/start|begin|开始|启用|新增|initiat/.test(s)) return 'start';
  if (/stop|end|停止|停用|停药|结束|discontinu/.test(s)) return 'stop';
  if (/dose|剂量|调整|change|titrat/.test(s)) return 'dose';
  return 'other';
}

export function medEventTypeLabel(type: MedEventType): string {
  if (type === 'start') return '开始用药';
  if (type === 'stop') return '停止用药';
  if (type === 'dose') return '剂量变化';
  return '用药记录';
}

export function medEventTypeColor(type: MedEventType): string {
  if (type === 'start') return '#2F6B57';
  if (type === 'stop') return '#B4553F';
  if (type === 'dose') return '#A9752F';
  return '#5B7DA8';
}

/** 规范化 (data as any).organizer?.medEvents；同日事件保持输入顺序，不推断时刻先后。 */
export function normalizeMedEvents(
  rawEvents: unknown,
  medications: readonly { id?: unknown; name?: unknown }[] = [],
): MedEventRecord[] {
  if (!Array.isArray(rawEvents)) return [];
  const names = new Map<string, string>();
  for (const med of medications) {
    const id = text(med?.id);
    const name = text(med?.name);
    if (id && name) names.set(id, name);
  }
  const out: MedEventRecord[] = [];
  rawEvents.forEach((item, index) => {
    if (!item || typeof item !== 'object') return;
    const ev = item as RawMedEvent;
    if (!isValidDate(ev.date)) return;
    const medId = text(ev.medId);
    const rawKind = text(ev.kind);
    out.push({
      id: text(ev.id) || `med-event-${index}`,
      medId,
      date: ev.date,
      rawKind,
      type: classifyMedEventKind(rawKind),
      dose: text(ev.dose),
      note: text(ev.note),
      medName: names.get(medId) || medId || '未命名用药',
    });
  });
  return out
    .map((event, index) => ({ event, index }))
    .sort((a, b) => (a.event.date < b.event.date ? -1 : a.event.date > b.event.date ? 1 : 0) || a.index - b.index)
    .map((item) => item.event);
}

const DAY_MS = 864e5;
const dayNumber = (date: string) => Math.floor(Date.parse(date + 'T00:00:00Z') / DAY_MS);

export interface MarkerBounds {
  start: string;
  end: string;
}

/** 用药标记的时间范围：优先 from/to，否则取当前记录的最早/最晚日期。 */
export function resolveMarkerBounds(
  records: readonly WindowMetricsRecord[],
  from = '',
  to = '',
): MarkerBounds | null {
  const dates = records.map((r) => text(r.date)).filter(isValidDate).sort();
  const f = isValidDate(from) ? text(from) : '';
  const t = isValidDate(to) ? text(to) : '';
  const start = f || (dates.length ? dates[0] : '');
  const end = t || (dates.length ? dates[dates.length - 1] : '');
  if (!isValidDate(start) || !isValidDate(end) || start > end) return null;
  return { start, end };
}

export interface MedMarker {
  event: MedEventRecord;
  pct: number;
}

/** 将事件放到 0–100% 时间位置；范围外事件单独返回，用于提示未显示数量。 */
export function placeMedEvents(
  events: readonly MedEventRecord[],
  bounds: MarkerBounds | null,
): { markers: MedMarker[]; outside: MedEventRecord[] } {
  if (!bounds) return { markers: [], outside: events.slice() };
  const start = dayNumber(bounds.start);
  const end = dayNumber(bounds.end);
  const span = end - start;
  const markers: MedMarker[] = [];
  const outside: MedEventRecord[] = [];
  for (const event of events) {
    if (event.date < bounds.start || event.date > bounds.end) {
      outside.push(event);
      continue;
    }
    const pct = span <= 0 ? 50 : Math.max(0, Math.min(100, ((dayNumber(event.date) - start) / span) * 100));
    markers.push({ event, pct });
  }
  return { markers, outside };
}
