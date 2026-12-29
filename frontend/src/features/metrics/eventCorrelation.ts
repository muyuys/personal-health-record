// 健康事件关联分析：仅客观呈现记录之间的时间先后关系与数值变化，不推断疗效或因果关系。
import type { Lab, Medication, Report, Snapshot, Symptom, Visit } from '../../api/types';
import { medEventsFromOrganizer, medEventLabel } from '../meds/medEvents';
import { readCustomThemes } from '../themes/themesModel';

export const NON_CAUSAL_DISCLAIMER =
  '注：以下仅客观展示档案记录之间的时间先后关系与数值变化，不自动推断疗效或因果关系；解读请以医生意见为准。';

export interface MetricBeforeAfterResult {
  eventDate: string;
  eventLabel: string;
  metricName: string;
  unit: string;
  windowDays: number;
  beforeCount: number;
  beforeAvg: number | null;
  beforeLatest: { date: string; value: number } | null;
  afterCount: number;
  afterAvg: number | null;
  afterLatest: { date: string; value: number } | null;
  deltaAvg: number | null;
  deltaLatest: number | null;
  disclaimer: string;
}

export interface VisitSymptomCompareResult {
  visitId: string;
  visitDate: string;
  visitLabel: string;
  windowDays: number;
  beforeCount: number;
  beforeAvgSeverity: number | null;
  beforeItems: Symptom[];
  afterCount: number;
  afterAvgSeverity: number | null;
  afterItems: Symptom[];
  disclaimer: string;
}

export interface AbnormalPeriodEvent {
  date: string;
  kind: 'visit' | 'med_event' | 'symptom';
  title: string;
  detail: string;
}

export interface AbnormalPeriodCorrelation {
  metricName: string;
  abnormalCount: number;
  firstAbnormalDate: string;
  lastAbnormalDate: string;
  relatedEvents: AbnormalPeriodEvent[];
  disclaimer: string;
}

export interface PeriodMetricsSummary {
  from: string;
  to: string;
  metricCount: number;
  metricAvg: number | null;
  metricMin: number | null;
  metricMax: number | null;
  abnormalCount: number;
  visitCount: number;
  symptomCount: number;
}

export interface CustomPeriodCompareResult {
  metricName: string;
  unit: string;
  periodA: PeriodMetricsSummary;
  periodB: PeriodMetricsSummary;
  deltaAvg: number | null;
  disclaimer: string;
}

function clean(v: unknown): string {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

function parseDateMs(date: string | undefined): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(clean(date));
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function avg(nums: number[]): number | null {
  if (!nums.length) return null;
  return round2(nums.reduce((s, n) => s + n, 0) / nums.length);
}

function isAbnormalLab(l: Lab): boolean {
  const f = clean(l.flag).toLowerCase();
  if (f && !['n', 'normal', '正常', '阴性', '-', '—'].includes(f)) return true;
  if (typeof l.value === 'number' && Number.isFinite(l.value)) {
    if (typeof l.low === 'number' && Number.isFinite(l.low) && l.value < l.low) return true;
    if (typeof l.high === 'number' && Number.isFinite(l.high) && l.value > l.high) return true;
  }
  return false;
}

const DAY_MS = 86400 * 1000;

/** 1. 用药调整前后的检验指标对比（仅对比同指标且同单位的数值记录）。 */
export function compareMetricAroundMedEvent(
  labs: readonly Lab[],
  metricName: string,
  unit: string,
  eventDate: string,
  eventLabel: string,
  windowDays = 90,
): MetricBeforeAfterResult {
  const pivot = parseDateMs(eventDate);
  const targetName = clean(metricName).toLowerCase();
  const targetUnit = clean(unit).toLowerCase();

  const matched = (labs || [])
    .filter((l) => {
      const n = (clean(l.stdName) || clean(l.name)).toLowerCase();
      const u = clean(l.unit).toLowerCase();
      return n === targetName && (!targetUnit || u === targetUnit) && typeof l.value === 'number' && Number.isFinite(l.value);
    })
    .map((l) => ({ date: clean(l.date).slice(0, 10), ts: parseDateMs(l.date), value: l.value as number }))
    .filter((x): x is { date: string; ts: number; value: number } => x.ts !== null)
    .sort((a, b) => a.ts - b.ts);

  const before = pivot === null
    ? []
    : matched.filter((x) => x.ts < pivot && pivot - x.ts <= windowDays * DAY_MS);
  const after = pivot === null
    ? []
    : matched.filter((x) => x.ts >= pivot && x.ts - pivot <= windowDays * DAY_MS);

  const beforeAvg = avg(before.map((x) => x.value));
  const afterAvg = avg(after.map((x) => x.value));
  const beforeLatest = before.length ? { date: before[before.length - 1].date, value: before[before.length - 1].value } : null;
  const afterLatest = after.length ? { date: after[after.length - 1].date, value: after[after.length - 1].value } : null;

  return {
    eventDate,
    eventLabel,
    metricName,
    unit,
    windowDays,
    beforeCount: before.length,
    beforeAvg,
    beforeLatest,
    afterCount: after.length,
    afterAvg,
    afterLatest,
    deltaAvg: beforeAvg !== null && afterAvg !== null ? round2(afterAvg - beforeAvg) : null,
    deltaLatest: beforeLatest && afterLatest ? round2(afterLatest.value - beforeLatest.value) : null,
    disclaimer: NON_CAUSAL_DISCLAIMER,
  };
}

/** 2. 某次就诊前后的症状变化对比。 */
export function compareSymptomsAroundVisit(
  symptoms: readonly Symptom[],
  visit: Visit,
  windowDays = 30,
): VisitSymptomCompareResult {
  const pivot = parseDateMs(visit.date);
  const beforeItems: Symptom[] = [];
  const afterItems: Symptom[] = [];
  if (pivot !== null) {
    for (const s of symptoms || []) {
      const ts = parseDateMs(s.date);
      if (ts === null) continue;
      if (ts < pivot && pivot - ts <= windowDays * DAY_MS) beforeItems.push(s);
      else if (ts >= pivot && ts - pivot <= windowDays * DAY_MS) afterItems.push(s);
    }
  }
  const sevs = (items: Symptom[]) =>
    items
      .map((s) => (s.severity === null || s.severity === undefined || s.severity === '' ? NaN : Number(s.severity)))
      .filter((v) => Number.isFinite(v));

  return {
    visitId: visit.id,
    visitDate: clean(visit.date),
    visitLabel: [clean(visit.date), clean(visit.hospital), clean(visit.department), clean(visit.diagnosis)].filter(Boolean).join(' · '),
    windowDays,
    beforeCount: beforeItems.length,
    beforeAvgSeverity: avg(sevs(beforeItems)),
    beforeItems,
    afterCount: afterItems.length,
    afterAvgSeverity: avg(sevs(afterItems)),
    afterItems,
    disclaimer: NON_CAUSAL_DISCLAIMER,
  };
}

/** 3. 某项指标异常期间（前后 14 天内）的相关就诊、用药调整与症状事件。 */
export function eventsDuringAbnormalPeriod(
  data: Snapshot,
  metricName: string,
  marginDays = 14,
): AbnormalPeriodCorrelation {
  const targetName = clean(metricName).toLowerCase();
  const abnormals = (data.labs ?? [])
    .filter((l) => (clean(l.stdName) || clean(l.name)).toLowerCase() === targetName && isAbnormalLab(l))
    .map((l) => ({ date: clean(l.date).slice(0, 10), ts: parseDateMs(l.date) }))
    .filter((x): x is { date: string; ts: number } => x.ts !== null)
    .sort((a, b) => a.ts - b.ts);

  if (!abnormals.length) {
    return {
      metricName,
      abnormalCount: 0,
      firstAbnormalDate: '',
      lastAbnormalDate: '',
      relatedEvents: [],
      disclaimer: NON_CAUSAL_DISCLAIMER,
    };
  }

  const nearAbnormal = (ts: number | null) =>
    ts !== null && abnormals.some((a) => Math.abs(ts - a.ts) <= marginDays * DAY_MS);

  const events: AbnormalPeriodEvent[] = [];
  for (const v of data.visits ?? []) {
    if (nearAbnormal(parseDateMs(v.date))) {
      events.push({
        date: clean(v.date),
        kind: 'visit',
        title: `就诊：${[clean(v.hospital), clean(v.department)].filter(Boolean).join(' ') || '门诊'}`,
        detail: clean(v.diagnosis) || clean(v.chief) || '未记录诊断',
      });
    }
  }
  const medById = new Map<string, Medication>((data.medications ?? []).map((m) => [m.id, m]));
  for (const ev of medEventsFromOrganizer(data.organizer)) {
    if (nearAbnormal(parseDateMs(ev.date))) {
      const m = medById.get(ev.medId);
      events.push({
        date: clean(ev.date),
        kind: 'med_event',
        title: `用药${medEventLabel(ev.kind)}：${clean(m?.name) || ev.medId}`,
        detail: clean(ev.note) || clean(ev.dose) || '未填写备注',
      });
    }
  }
  for (const s of data.symptoms ?? []) {
    if (nearAbnormal(parseDateMs(s.date))) {
      events.push({
        date: clean(s.date),
        kind: 'symptom',
        title: `症状：${clean(s.part) || '不适'}${s.severity != null ? `（程度 ${s.severity}/10）` : ''}`,
        detail: clean(s.note) || '无补充说明',
      });
    }
  }
  events.sort((a, b) => b.date.localeCompare(a.date));

  return {
    metricName,
    abnormalCount: abnormals.length,
    firstAbnormalDate: abnormals[0].date,
    lastAbnormalDate: abnormals[abnormals.length - 1].date,
    relatedEvents: events,
    disclaimer: NON_CAUSAL_DISCLAIMER,
  };
}

/** 4. 同一健康主题下的长期变化时间序列汇总。 */
export function themeLongTermSummary(data: Snapshot, themeId: string) {
  const themes = readCustomThemes(data);
  const theme = themes.find((t) => t.id === themeId) || themes[0] || null;
  if (!theme) return null;

  const visitSet = new Set(theme.links.visits || []);
  const reportSet = new Set(theme.links.reports || []);
  const labSet = new Set(theme.links.labs || []);
  const medSet = new Set(theme.links.medications || []);

  const visits = (data.visits ?? []).filter((v) => visitSet.has(v.id)).sort((a, b) => clean(a.date).localeCompare(clean(b.date)));
  const reports: Report[] = (data.reports ?? []).filter((r) => reportSet.has(r.id)).sort((a, b) => clean(a.date).localeCompare(clean(b.date)));
  const labs = (data.labs ?? []).filter((l) => labSet.has(l.id) || (l.reportId && reportSet.has(l.reportId)));
  const abnormalLabs = labs.filter(isAbnormalLab);
  const meds = (data.medications ?? []).filter((m) => medSet.has(m.id));

  return {
    theme,
    visitCount: visits.length,
    reportCount: reports.length,
    labCount: labs.length,
    abnormalCount: abnormalLabs.length,
    medCount: meds.length,
    visits,
    reports,
    abnormalLabs,
    meds,
    disclaimer: NON_CAUSAL_DISCLAIMER,
  };
}

/** 5. 自定义两个时间段横向对比。 */
export function compareCustomPeriods(
  data: Snapshot,
  metricName: string,
  unit: string,
  aFrom: string,
  aTo: string,
  bFrom: string,
  bTo: string,
): CustomPeriodCompareResult {
  const targetName = clean(metricName).toLowerCase();
  const targetUnit = clean(unit).toLowerCase();

  const summarize = (from: string, to: string): PeriodMetricsSummary => {
    const inRange = (d: string | undefined) => {
      const s = clean(d).slice(0, 10);
      if (!s) return false;
      if (from && s < from) return false;
      if (to && s > to) return false;
      return true;
    };
    const matchedLabs = (data.labs ?? []).filter((l) => {
      if (!inRange(l.date)) return false;
      const n = (clean(l.stdName) || clean(l.name)).toLowerCase();
      const u = clean(l.unit).toLowerCase();
      return n === targetName && (!targetUnit || u === targetUnit);
    });
    const nums = matchedLabs
      .map((l) => l.value)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    return {
      from,
      to,
      metricCount: matchedLabs.length,
      metricAvg: avg(nums),
      metricMin: nums.length ? Math.min(...nums) : null,
      metricMax: nums.length ? Math.max(...nums) : null,
      abnormalCount: matchedLabs.filter(isAbnormalLab).length,
      visitCount: (data.visits ?? []).filter((v) => inRange(v.date)).length,
      symptomCount: (data.symptoms ?? []).filter((s) => inRange(s.date)).length,
    };
  };

  const periodA = summarize(aFrom, aTo);
  const periodB = summarize(bFrom, bTo);
  const deltaAvg =
    periodA.metricAvg !== null && periodB.metricAvg !== null
      ? round2(periodB.metricAvg - periodA.metricAvg)
      : null;

  return {
    metricName,
    unit,
    periodA,
    periodB,
    deltaAvg,
    disclaimer: NON_CAUSAL_DISCLAIMER,
  };
}
