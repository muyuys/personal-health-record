// 全局搜索增强引擎：跨模块组合筛选、自然条件识别、排序、关键词高亮分段与会话级搜索历史。
import type { Lab, Medication, Report, Snapshot, Visit } from '../../api/types';
import { medEventsFromOrganizer } from '../meds/medEvents';
import { effectiveMedStatusLabel, getActiveMedications } from '../meds/medLifecycle';
import { sortMeasurements } from '../../lib/measurementOrder';

function visitReportIds(v: Visit): string[] {
  const out: string[] = [];
  if (Array.isArray(v.reportIds)) {
    for (const id of v.reportIds) {
      const s = String(id || '').trim();
      if (s && !out.includes(s)) out.push(s);
    }
  }
  const primary = String(v.reportId || '').trim();
  if (primary && !out.includes(primary)) out.unshift(primary);
  return out;
}

export type SearchModule = 'all' | 'visits' | 'reports' | 'labs' | 'meds' | 'themes';
export type SearchSort = 'date_desc' | 'date_asc';

export interface SearchFilter {
  keyword: string;
  module: SearchModule;
  dateFrom: string;
  dateTo: string;
  hospital: string;
  abnormalOnly: boolean;
  unlinkedReportsOnly: boolean;
  activeMedsOnly: boolean;
  sort: SearchSort;
}

export interface SearchTheme {
  id: string;
  name: string;
  head?: string;
  need?: string;
  userNote?: string;
  lastDate?: string;
  evidence?: { type: string; text: string }[];
}

export interface SearchResults {
  visits: Visit[];
  reports: Report[];
  meds: Medication[];
  themes: SearchTheme[];
  labs: Lab[];
  total: number;
}

export const DEFAULT_SEARCH_FILTER: SearchFilter = {
  keyword: '',
  module: 'all',
  dateFrom: '',
  dateTo: '',
  hospital: '',
  abnormalOnly: false,
  unlinkedReportsOnly: false,
  activeMedsOnly: false,
  sort: 'date_desc',
};

function clean(v: unknown): string {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

export function isAbnormalLab(lab: Lab): boolean {
  const f = clean(lab.flag).toLowerCase();
  if (f && !['n', 'normal', '正常', '阴性', '-', '—'].includes(f)) return true;
  if (typeof lab.value === 'number' && Number.isFinite(lab.value)) {
    if (typeof lab.low === 'number' && Number.isFinite(lab.low) && lab.value < lab.low) return true;
    if (typeof lab.high === 'number' && Number.isFinite(lab.high) && lab.value > lab.high) return true;
  }
  return false;
}

function inDateRange(date: string | undefined, from: string, to: string): boolean {
  const d = clean(date).slice(0, 10);
  if (!from && !to) return true;
  if (!d) return false;
  if (from && d < from) return false;
  if (to && d > to) return false;
  return true;
}

export function extractHospitals(data: Snapshot | null | undefined): string[] {
  const set = new Set<string>();
  for (const v of data?.visits ?? []) {
    const h = clean(v.hospital);
    if (h) set.add(h);
  }
  for (const r of data?.reports ?? []) {
    const h = clean(r.hospital);
    if (h) set.add(h);
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

export function buildPresetFilters(now = new Date()): { label: string; patch: Partial<SearchFilter> }[] {
  const y = now.getFullYear();
  const lastYear = y - 1;
  const halfAgo = new Date(now.getTime() - 180 * 86400 * 1000).toISOString().slice(0, 10);
  const today = now.toISOString().slice(0, 10);
  return [
    {
      label: `${lastYear}年血常规报告`,
      patch: { module: 'reports', keyword: '血常规', dateFrom: `${lastYear}-01-01`, dateTo: `${lastYear}-12-31`, unlinkedReportsOnly: false, abnormalOnly: false },
    },
    {
      label: '近半年异常检验',
      patch: { module: 'labs', keyword: '', dateFrom: halfAgo, dateTo: today, abnormalOnly: true, unlinkedReportsOnly: false },
    },
    {
      label: '未关联就诊的报告',
      patch: { module: 'reports', keyword: '', dateFrom: '', dateTo: '', unlinkedReportsOnly: true, abnormalOnly: false },
    },
    {
      label: '当前在服药物',
      patch: { module: 'meds', keyword: '', dateFrom: '', dateTo: '', activeMedsOnly: true, abnormalOnly: false, unlinkedReportsOnly: false },
    },
  ];
}

export function hasActiveSearchCondition(filter: SearchFilter): boolean {
  return Boolean(
    filter.keyword.trim()
    || filter.dateFrom
    || filter.dateTo
    || filter.hospital
    || filter.abnormalOnly
    || filter.unlinkedReportsOnly
    || filter.activeMedsOnly
    || filter.module !== 'all',
  );
}

export function runGlobalSearch(
  data: Snapshot | null | undefined,
  themesPool: readonly SearchTheme[],
  filter: SearchFilter,
): SearchResults {
  if (!data || !hasActiveSearchCondition(filter)) {
    return { visits: [], reports: [], meds: [], themes: [], labs: [], total: 0 };
  }

  const q = filter.keyword.trim().toLowerCase();
  const hosp = filter.hospital.trim().toLowerCase();
  const dir = filter.sort === 'date_asc' ? 1 : -1;
  const medEvents = medEventsFromOrganizer(data.organizer);

  const linkedReportIds = new Set<string>();
  for (const v of data.visits ?? []) {
    for (const rid of visitReportIds(v)) linkedReportIds.add(rid);
  }
  const reportById = new Map((data.reports ?? []).map((r) => [r.id, r]));

  const matchKw = (fields: unknown[]): boolean => !q || fields.join(' ').toLowerCase().includes(q);

  const visits = (filter.module === 'all' || filter.module === 'visits') && !filter.abnormalOnly && !filter.unlinkedReportsOnly && !filter.activeMedsOnly
    ? (data.visits ?? [])
        .filter((v) => inDateRange(v.date, filter.dateFrom, filter.dateTo))
        .filter((v) => !hosp || clean(v.hospital).toLowerCase().includes(hosp))
        .filter((v) => matchKw([v.date, v.hospital, v.department, v.doctor, v.visitType, v.chief, v.diagnosis, v.summary, v.note]))
        .slice()
        .sort((a, b) => dir * clean(a.date).localeCompare(clean(b.date)))
    : [];

  const reports = (filter.module === 'all' || filter.module === 'reports') && !filter.abnormalOnly && !filter.activeMedsOnly
    ? (data.reports ?? [])
        .filter((r) => inDateRange(r.date, filter.dateFrom, filter.dateTo))
        .filter((r) => !hosp || clean(r.hospital).toLowerCase().includes(hosp))
        .filter((r) => !filter.unlinkedReportsOnly || !linkedReportIds.has(r.id))
        .filter((r) => matchKw([r.date, r.title, r.hospital, r.panel, r.specimen, r.note]))
        .slice()
        .sort((a, b) => dir * clean(a.date).localeCompare(clean(b.date)))
    : [];

  const activeMedIdSet = filter.activeMedsOnly
    ? new Set(getActiveMedications(data.medications ?? [], medEvents).map((m) => m.id))
    : null;

  const meds = (filter.module === 'all' || filter.module === 'meds') && !filter.abnormalOnly && !filter.unlinkedReportsOnly && !hosp
    ? (data.medications ?? [])
        .filter((m) => !activeMedIdSet || activeMedIdSet.has(m.id))
        .filter((m) => !filter.dateFrom && !filter.dateTo ? true : inDateRange(m.startDate, filter.dateFrom, filter.dateTo))
        .filter((m) => matchKw([m.name, m.dose, m.frequency, m.route, m.purpose, m.note, effectiveMedStatusLabel(m, medEvents)]))
        .slice()
        .sort((a, b) => dir * clean(a.startDate).localeCompare(clean(b.startDate)))
    : [];

  const themes = (filter.module === 'all' || filter.module === 'themes') && !filter.abnormalOnly && !filter.unlinkedReportsOnly && !filter.activeMedsOnly && !hosp
    ? themesPool
        .filter((t) => matchKw([t.name, t.head, t.need, t.userNote, ...(t.evidence ?? []).map((e) => e.text)]))
        .slice()
    : [];

  const labsRaw = (filter.module === 'all' || filter.module === 'labs') && !filter.unlinkedReportsOnly && !filter.activeMedsOnly
    ? (data.labs ?? [])
        .filter((l) => inDateRange(l.date, filter.dateFrom, filter.dateTo))
        .filter((l) => !filter.abnormalOnly || isAbnormalLab(l))
        .filter((l) => {
          if (!hosp) return true;
          const rep = l.reportId ? reportById.get(l.reportId) : undefined;
          return clean(rep?.hospital).toLowerCase().includes(hosp) || clean(l.source).toLowerCase().includes(hosp);
        })
        .filter((l) => matchKw([l.name, l.stdName, l.category, l.stdCategory, l.source, l.note, l.flag]))
    : [];

  const labs = sortMeasurements(labsRaw, filter.sort === 'date_asc' ? 'asc' : 'desc', 'labs');
  const total = visits.length + reports.length + meds.length + themes.length + labs.length;
  return { visits, reports, meds, themes, labs, total };
}

/** 将文本按关键词拆分为安全高亮片段（不拼 HTML，避免 XSS）。 */
export function highlightParts(text: string, keyword: string): { text: string; hit: boolean }[] {
  const src = String(text || '');
  const q = keyword.trim();
  if (!q || !src) return [{ text: src, hit: false }];
  const lower = src.toLowerCase();
  const qLower = q.toLowerCase();
  const out: { text: string; hit: boolean }[] = [];
  let pos = 0;
  while (pos < src.length) {
    const idx = lower.indexOf(qLower, pos);
    if (idx === -1) {
      out.push({ text: src.slice(pos), hit: false });
      break;
    }
    if (idx > pos) out.push({ text: src.slice(pos, idx), hit: false });
    out.push({ text: src.slice(idx, idx + q.length), hit: true });
    pos = idx + q.length;
  }
  return out;
}

const searchHistoryByProfile = new Map<string, string[]>();

export function pushSearchHistory(profileId: string, query: string): string[] {
  const q = query.trim();
  const cur = searchHistoryByProfile.get(profileId) || [];
  if (!q) return cur;
  const next = [q, ...cur.filter((item) => item !== q)].slice(0, 8);
  searchHistoryByProfile.set(profileId, next);
  return next;
}

export function getSearchHistory(profileId: string): string[] {
  return searchHistoryByProfile.get(profileId) || [];
}

export function clearSearchHistory(profileId: string): void {
  searchHistoryByProfile.delete(profileId);
}
