// 检验指标序列分析与就诊/用药事件汇总（纯函数，无副作用）。
import type { Lab, Medication, Report, Visit } from '../../api/types';
import type { MedEvent } from '../meds/medEvents';

export interface DeltaSummary {
  delta: number;
  direction: 'up' | 'down' | 'same';
}

export interface ReferenceRangeRecord {
  hospital: string;
  low: number | null;
  high: number | null;
  firstDate: string;
  lastDate: string;
}

export interface RecoveryEvent {
  fromDate: string;
  recoveredDate: string;
  value: number;
}

export interface LabSeriesAnalytics {
  unit: string;
  specimen: string;
  count: number;
  latest: { date: string; value: number; abnormal: boolean };
  previous: { date: string; value: number } | null;
  first: { date: string; value: number };
  average: number;
  vsPrevious: DeltaSummary | null;
  vsFirst: DeltaSummary | null;
  vsAverage: DeltaSummary;
  consecutiveAbnormal: { count: number; sinceDate: string; durationDays: number };
  recoveryEvents: RecoveryEvent[];
  referenceRanges: ReferenceRangeRecord[];
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DELTA_EPSILON = 1e-9;

function isoDate(value: unknown): string {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  const match = ISO_DATE_RE.exec(text);
  if (!match) return '';
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return '';
  }
  return text;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function timespanDays(from: string, to: string): number {
  const toUtc = (date: string): number => {
    const match = ISO_DATE_RE.exec(date);
    if (!match) return 0;
    return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  };
  return Math.round((toUtc(to) - toUtc(from)) / 86400000);
}

function summarizeDelta(current: number, baseline: number): DeltaSummary {
  const raw = current - baseline;
  const delta = Math.abs(raw) < DELTA_EPSILON ? 0 : raw;
  return {
    delta,
    direction: delta > 0 ? 'up' : delta < 0 ? 'down' : 'same',
  };
}

function isAbnormalValue(
  value: number,
  flag: string,
  low: number | null,
  high: number | null,
): boolean {
  const normalizedFlag = flag.trim().toUpperCase();
  if (normalizedFlag === 'H' || normalizedFlag === 'L') return true;
  if (low !== null && value < low) return true;
  if (high !== null && value > high) return true;
  return false;
}

interface SeriesPoint {
  date: string;
  value: number;
  low: number | null;
  high: number | null;
  hospital: string;
  abnormal: boolean;
}

interface SeriesBucket {
  unit: string;
  specimen: string;
  points: SeriesPoint[];
}

export function analyzeLabSeries(
  labs: Lab[],
  reports: Report[],
  metricName: string,
): LabSeriesAnalytics[] {
  const target = typeof metricName === 'string' ? metricName.trim() : '';
  if (!target) return [];

  const reportById = new Map<string, Report>();
  for (const report of reports) {
    if (!report || typeof report.id !== 'string') continue;
    if (!reportById.has(report.id)) reportById.set(report.id, report);
  }

  const buckets = new Map<string, SeriesBucket>();

  for (const lab of labs) {
    if (!lab || typeof lab !== 'object') continue;
    const name = stringOf(lab.name).trim();
    const stdName = stringOf(lab.stdName).trim();
    if (name !== target && stdName !== target) continue;

    const date = isoDate(lab.date);
    if (!date) continue;
    const value = finiteOrNull(lab.value);
    if (value === null) continue;

    const report = typeof lab.reportId === 'string' ? reportById.get(lab.reportId) : undefined;
    const unit = stringOf(lab.unit);
    const specimen = (report ? stringOf(report.specimen) : '') || stringOf(lab.specimen);
    const hospital = (report ? stringOf(report.hospital) : '') || stringOf(lab.hospital);
    const low = finiteOrNull(lab.low);
    const high = finiteOrNull(lab.high);
    const flag = stringOf(lab.flag);
    const abnormal = isAbnormalValue(value, flag, low, high);

    const key = `${unit}\u0000${specimen}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { unit, specimen, points: [] };
      buckets.set(key, bucket);
    }
    bucket.points.push({ date, value, low, high, hospital, abnormal });
  }

  const result: LabSeriesAnalytics[] = [];

  for (const bucket of buckets.values()) {
    const points = bucket.points
      .map((point, index) => ({ point, index }))
      .sort((a, b) => a.point.date.localeCompare(b.point.date) || a.index - b.index)
      .map((item) => item.point);
    if (points.length === 0) continue;

    const firstPoint = points[0];
    const latestPoint = points[points.length - 1];
    const previousPoint = points.length >= 2 ? points[points.length - 2] : null;
    const average = points.reduce((sum, point) => sum + point.value, 0) / points.length;

    let abnormalRun = 0;
    let runStartDate = '';
    for (let i = points.length - 1; i >= 0; i -= 1) {
      if (!points[i].abnormal) break;
      abnormalRun += 1;
      runStartDate = points[i].date;
    }
    const consecutiveAbnormal =
      abnormalRun > 0
        ? {
            count: abnormalRun,
            sinceDate: runStartDate,
            durationDays: timespanDays(runStartDate, latestPoint.date) + 1,
          }
        : { count: 0, sinceDate: '', durationDays: 0 };

    const recoveryEvents: RecoveryEvent[] = [];
    for (let i = 1; i < points.length; i += 1) {
      const previous = points[i - 1];
      const current = points[i];
      if (previous.abnormal && !current.abnormal) {
        recoveryEvents.push({
          fromDate: previous.date,
          recoveredDate: current.date,
          value: current.value,
        });
      }
    }

    const referenceRanges: ReferenceRangeRecord[] = [];
    const latestRangeByHospital = new Map<string, ReferenceRangeRecord>();
    for (const point of points) {
      const existing = latestRangeByHospital.get(point.hospital);
      if (!existing) {
        const record: ReferenceRangeRecord = {
          hospital: point.hospital,
          low: point.low,
          high: point.high,
          firstDate: point.date,
          lastDate: point.date,
        };
        referenceRanges.push(record);
        latestRangeByHospital.set(point.hospital, record);
      } else if (existing.low === point.low && existing.high === point.high) {
        existing.lastDate = point.date;
      } else {
        const record: ReferenceRangeRecord = {
          hospital: point.hospital,
          low: point.low,
          high: point.high,
          firstDate: point.date,
          lastDate: point.date,
        };
        referenceRanges.push(record);
        latestRangeByHospital.set(point.hospital, record);
      }
    }

    result.push({
      unit: bucket.unit,
      specimen: bucket.specimen,
      count: points.length,
      latest: {
        date: latestPoint.date,
        value: latestPoint.value,
        abnormal: latestPoint.abnormal,
      },
      previous: previousPoint
        ? { date: previousPoint.date, value: previousPoint.value }
        : null,
      first: { date: firstPoint.date, value: firstPoint.value },
      average,
      vsPrevious: previousPoint ? summarizeDelta(latestPoint.value, previousPoint.value) : null,
      vsFirst: summarizeDelta(latestPoint.value, firstPoint.value),
      vsAverage: summarizeDelta(latestPoint.value, average),
      consecutiveAbnormal,
      recoveryEvents,
      referenceRanges,
    });
  }

  return result;
}

export interface OverlayEvent {
  date: string;
  kind: 'visit' | 'med';
  title: string;
  detail: string;
}

const MED_EVENT_TITLES: Record<MedEvent['kind'], string> = {
  start: '开始服用',
  stop: '停用',
  dose: '剂量调整',
  reaction: '不良反应',
  pause: '暂停',
  resume: '恢复',
};

function joinDetail(...parts: string[]): string {
  return parts
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join(' · ');
}

function inDateRange(date: string, from: string, to: string): boolean {
  if (from && date < from) return false;
  if (to && date > to) return false;
  return true;
}

export function collectOverlayEvents(
  visits: Visit[],
  meds: Medication[],
  medEvents: MedEvent[],
  fromDate?: string,
  toDate?: string,
): OverlayEvent[] {
  const from = isoDate(fromDate);
  const to = isoDate(toDate);
  const events: OverlayEvent[] = [];

  const medNameById = new Map<string, string>();
  for (const med of meds) {
    if (!med || typeof med.id !== 'string') continue;
    medNameById.set(med.id, stringOf(med.name).trim() || '用药');
  }

  for (const visit of visits) {
    if (!visit) continue;
    const date = isoDate(visit.date);
    if (!date || !inDateRange(date, from, to)) continue;
    const hospital = stringOf(visit.hospital).trim();
    const department = stringOf(visit.department).trim();
    const title = joinDetail(hospital, department) || '就诊';
    const detail =
      stringOf(visit.diagnosis).trim() ||
      stringOf(visit.chief).trim() ||
      stringOf(visit.summary).trim() ||
      stringOf(visit.visitType).trim() ||
      '就诊记录';
    events.push({ date, kind: 'visit', title, detail });
  }

  for (const med of meds) {
    if (!med) continue;
    const name = stringOf(med.name).trim() || '用药';
    const dose = stringOf(med.dose).trim();
    const frequency = stringOf(med.frequency).trim();
    const purpose = stringOf(med.purpose).trim();
    const note = stringOf(med.note).trim();

    const startDate = isoDate(med.startDate);
    if (startDate && inDateRange(startDate, from, to)) {
      events.push({
        date: startDate,
        kind: 'med',
        title: `开始服用 ${name}`,
        detail: joinDetail(dose, frequency, purpose, note) || '开始日期',
      });
    }

    const endDate = isoDate(med.endDate);
    if (endDate && inDateRange(endDate, from, to)) {
      events.push({
        date: endDate,
        kind: 'med',
        title: `停用 ${name}`,
        detail: joinDetail(dose, frequency, note) || '停药日期',
      });
    }
  }

  for (const event of medEvents) {
    if (!event) continue;
    const date = isoDate(event.date);
    if (!date || !inDateRange(date, from, to)) continue;
    const label = MED_EVENT_TITLES[event.kind] ?? '用药事件';
    const name = medNameById.get(event.medId) || '用药';
    const dose = stringOf(event.dose).trim();
    const note = stringOf(event.note).trim();
    events.push({
      date,
      kind: 'med',
      title: `${label} ${name}`,
      detail: joinDetail(dose ? `剂量 ${dose}` : '', note) || label,
    });
  }

  return events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => a.event.date.localeCompare(b.event.date) || a.index - b.index)
    .map((item) => item.event);
}
