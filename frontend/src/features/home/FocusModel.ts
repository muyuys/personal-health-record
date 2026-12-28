// 首页偏好（当前成员）：板块顺序、重点指标与快捷区顺序。
// 重点指标按「检验名称 + 单位 + 样本」分开，先后判断复用 measurementOrder。
import type { Lab, Report } from '../../api/types';
import { labComparator } from '../metrics/labImport';
import {
  pickLatestMeasurement,
  reliableMeasurementTime,
  sortMeasurements,
} from '../../lib/measurementOrder';

export type HomeSectionId = 'tasks' | 'recent' | 'focus';

export interface HomePreferences {
  focus: string[];
  sections: HomeSectionId[];
  quick: string[];
}

export const DEFAULT_HOME_SECTIONS: HomeSectionId[] = ['tasks', 'focus', 'recent'];
const HOME_SECTION_IDS: readonly HomeSectionId[] = ['tasks', 'recent', 'focus'];

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const text = (value: unknown) => String(value ?? '').trim();

function cleanList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const value = item.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

/** 读取偏好；sections 只接受 tasks / recent / focus，缺失或为空时用默认顺序。 */
export function parseHomePreferences(raw: unknown): HomePreferences {
  const prefs = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  const sections: HomeSectionId[] = [];
  if (Array.isArray(prefs.sections)) {
    const seen = new Set<HomeSectionId>();
    for (const item of prefs.sections) {
      if (typeof item !== 'string') continue;
      const id = item.trim() as HomeSectionId;
      if (!HOME_SECTION_IDS.includes(id) || seen.has(id)) continue;
      seen.add(id);
      sections.push(id);
    }
  }
  return {
    focus: cleanList(prefs.focus),
    sections: sections.length ? sections : [...DEFAULT_HOME_SECTIONS],
    quick: cleanList(prefs.quick),
  };
}

/** 按 quick 中的先后调整快捷项顺序，不隐去任何一项；未识别的值保持原有顺序。 */
export function orderByQuickPreference<T>(
  items: readonly T[],
  quick: readonly string[],
  keysOf: (item: T) => readonly string[],
): T[] {
  const ranks = new Map<string, number>();
  quick.forEach((key, index) => {
    const normalized = key.trim().toLowerCase();
    if (normalized && !ranks.has(normalized)) ranks.set(normalized, index);
  });
  if (!ranks.size) return [...items];
  return items
    .map((item, index) => {
      const ranksOfItem = keysOf(item)
        .map((key) => ranks.get(key.trim().toLowerCase()))
        .filter((rank): rank is number => rank !== undefined)
        .sort((a, b) => a - b);
      return { item, index, rank: ranksOfItem.length ? ranksOfItem[0] : Number.MAX_SAFE_INTEGER };
    })
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.item);
}

export type FocusAbnormalKind = 'high' | 'low' | 'abnormal';

export interface FocusFlag {
  kind: FocusAbnormalKind;
  label: string;
}

export interface FocusRecord {
  id: string;
  date: string;
  time: string | null;
  value: number | null;
  valueText: string;
  unit: string;
  flag: FocusFlag | null;
}

export interface FocusSeries {
  key: string;
  unit: string;
  specimen: string;
  latest: FocusRecord | null;
  candidates: FocusRecord[];
  previous: FocusRecord | null;
  previousUncertain: boolean;
  delta: number | null;
  latestDate: string;
}

export interface FocusItem {
  name: string;
  series: FocusSeries[];
}

export function formatFocusNumber(value: number): string {
  return String(Number(value.toPrecision(10)));
}

function validDate(value: unknown): boolean {
  const day = text(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const date = new Date(day + 'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

function specimenOf(lab: Lab, reports: Map<string, Report>): string {
  const direct = text((lab as unknown as { specimen?: unknown }).specimen);
  if (direct) return direct;
  const report = lab.reportId ? reports.get(lab.reportId) : undefined;
  return text(report?.specimen) || '样本未记录';
}

function abnormalFlag(lab: Lab): FocusFlag | null {
  const raw = text(lab.flag);
  const flag = raw.toUpperCase();
  const numeric = finite(lab.value);
  if (['H', 'HIGH', '↑', '偏高', '高'].includes(flag)) {
    return numeric ? { kind: 'high', label: '偏高' } : { kind: 'abnormal', label: '异常' };
  }
  if (['L', 'LOW', '↓', '偏低', '低'].includes(flag)) {
    return numeric ? { kind: 'low', label: '偏低' } : { kind: 'abnormal', label: '异常' };
  }
  if (raw && !['N', 'NORMAL', '正常', 'OK', '-', '·'].includes(flag)) {
    return { kind: 'abnormal', label: '异常' };
  }
  if (!numeric) return null;
  const value = lab.value as number;
  const comparator = labComparator(lab);
  if (comparator && comparator !== '=') return null;
  const low = finite(lab.low) ? lab.low : null;
  const high = finite(lab.high) ? lab.high : null;
  if (high !== null && value > high) return { kind: 'high', label: '偏高' };
  if (low !== null && value < low) return { kind: 'low', label: '偏低' };
  return null;
}

function toFocusRecord(lab: Lab, unit: string, index = 0): FocusRecord {
  const value = finite(lab.value) ? lab.value : null;
  const comparator = labComparator(lab);
  const valueText = value !== null
    ? `${comparator}${formatFocusNumber(value)}`
    : text(lab.qualitative) || '—';
  return {
    id: text(lab.id) || `${text(lab.date)}#${index}:${valueText}`,
    date: text(lab.date),
    time: reliableMeasurementTime(lab, 'labs'),
    value,
    valueText,
    unit,
    flag: abnormalFlag(lab),
  };
}

function matchesFocusName(lab: Lab, target: string): boolean {
  const lower = target.toLowerCase();
  return [text(lab.name), text(lab.stdName)].some((name) =>
    !!name && (name === target || name.toLowerCase() === lower),
  );
}

/** 按检验名称收集各「单位 + 样本」序列；同一天先后未确定时并列返回候选、不给差值。 */
export function collectFocusSeries(
  labs: readonly Lab[],
  reports: readonly Report[],
  rawName: string,
): FocusSeries[] {
  const name = text(rawName);
  if (!name) return [];
  const reportById = new Map(reports.map((report) => [report.id, report]));
  const groups = new Map<string, { unit: string; specimen: string; labs: Lab[] }>();

  for (const lab of labs) {
    if (!lab || !validDate(lab.date) || !matchesFocusName(lab, name)) continue;
    const unit = text(lab.unit);
    const specimen = specimenOf(lab, reportById);
    const key = `${unit}\u0001${specimen}`;
    let group = groups.get(key);
    if (!group) {
      group = { unit, specimen, labs: [] };
      groups.set(key, group);
    }
    group.labs.push(lab);
  }

  const series: FocusSeries[] = [];
  for (const [key, group] of groups) {
    const sorted = sortMeasurements(group.labs, 'asc', 'labs');
    const pick = pickLatestMeasurement(sorted, 'labs');
    let latest: FocusRecord | null = null;
    let candidates: FocusRecord[] = [];
    let previous: FocusRecord | null = null;
    let previousUncertain = false;
    let delta: number | null = null;

    if (pick.latest) {
      latest = toFocusRecord(pick.latest, group.unit);
      const rest = sorted.filter((lab) => lab !== pick.latest);
      const prevPick = pickLatestMeasurement(rest, 'labs');
      if (prevPick.latest) {
        previous = toFocusRecord(prevPick.latest, group.unit);
        const latestValue = pick.latest.value;
        const prevValue = prevPick.latest.value;
        if (finite(latestValue) && finite(prevValue)) {
          const diff = latestValue - prevValue;
          delta = Number.isFinite(diff) ? diff : null;
        }
      } else if (prevPick.candidates.length > 1) {
        previousUncertain = true;
      }
    } else {
      candidates = pick.candidates.map((lab, index) => toFocusRecord(lab, group.unit, index));
    }

    const latestDate = latest?.date || candidates[0]?.date || text(sorted[sorted.length - 1]?.date);
    series.push({
      key,
      unit: group.unit,
      specimen: group.specimen,
      latest,
      candidates,
      previous,
      previousUncertain,
      delta,
      latestDate,
    });
  }

  return series.sort((a, b) =>
    b.latestDate.localeCompare(a.latestDate) ||
    a.specimen.localeCompare(b.specimen, 'zh') ||
    a.unit.localeCompare(b.unit, 'zh'),
  );
}

export function collectFocusItems(
  labs: readonly Lab[],
  reports: readonly Report[],
  focusNames: readonly string[],
): FocusItem[] {
  const seen = new Set<string>();
  const items: FocusItem[] = [];
  for (const raw of focusNames) {
    const name = text(raw);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    items.push({ name, series: collectFocusSeries(labs, reports, name) });
  }
  return items;
}
