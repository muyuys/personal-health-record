// 数据质量修复工具：只生成修复计划与前后差异预览，不直接修改原数据。
import type { Lab, Report, Visit } from '../../api/types';

export interface FieldDiff {
  id: string;
  label: string;
  field: string;
  before: string;
  after: string;
}

type ReportMetaField = 'date' | 'hospital' | 'title';
const REPORT_META_FIELDS: readonly ReportMetaField[] = ['date', 'hospital', 'title'];

export function findMissingReportFields(
  reports: Report[],
): { report: Report; missing: ReportMetaField[] }[] {
  const result: { report: Report; missing: ReportMetaField[] }[] = [];
  for (const report of reports) {
    const missing: ReportMetaField[] = [];
    for (const field of REPORT_META_FIELDS) {
      if (!String(report[field] ?? '').trim()) missing.push(field);
    }
    if (missing.length) result.push({ report, missing });
  }
  return result;
}

export function findUnlinkedReports(reports: Report[], visits: Visit[]): Report[] {
  const linked = new Set<string>();
  for (const visit of visits) {
    const reportId = typeof visit.reportId === 'string' ? visit.reportId.trim() : '';
    if (reportId) linked.add(reportId);
    if (Array.isArray(visit.reportIds)) {
      for (const id of visit.reportIds) {
        if (typeof id === 'string' && id.trim()) linked.add(id.trim());
      }
    }
  }
  return reports.filter((report) => !linked.has(report.id));
}

export interface DuplicateMergePreview {
  key: string;
  keep: Lab;
  duplicates: Lab[];
  summary: string;
}

function normPart(value: unknown): string {
  return String(value ?? '').trim();
}

function normNumberPart(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function normContextPart(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  try {
    const text = JSON.stringify(value);
    return text ?? '';
  } catch {
    return String(value);
  }
}

export function findDuplicateLabGroups(labs: Lab[]): DuplicateMergePreview[] {
  const groups = new Map<string, Lab[]>();
  for (const lab of labs) {
    const reportId = normPart(lab.reportId);
    if (!reportId) continue;
    const key = [
      reportId,
      normPart(lab.date),
      normPart(lab.observedAt),
      normPart(lab.specimen),
      normPart(lab.name),
      normPart(lab.unit),
      normNumberPart(lab.value),
      normPart(lab.qualitative),
      normPart(lab.comparator),
      normNumberPart(lab.low),
      normNumberPart(lab.high),
      normPart(lab.method),
      normPart(lab.source),
      normContextPart(lab.context),
    ].join('\u0001');
    const existing = groups.get(key);
    if (existing) existing.push(lab);
    else groups.set(key, [lab]);
  }
  const previews: DuplicateMergePreview[] = [];
  for (const [key, group] of groups) {
    if (group.length < 2) continue;
    const keep = group[0];
    const duplicates = group.slice(1);
    const valueText =
      keep.value !== null && keep.value !== undefined
        ? `${keep.value}${keep.unit ? ` ${keep.unit}` : ''}`
        : keep.qualitative || keep.unit || '';
    const summary = `${keep.name ? `${keep.name} ` : ''}${valueText} (${keep.date || '无日期'}) 共 ${group.length} 条，保留 1 条并移除 ${duplicates.length} 条重复`;
    previews.push({ key, keep, duplicates, summary });
  }
  return previews;
}

/** 仅归一化等价单位拼写（大小写、希腊字母 μ/µ、乘号 ×/*、全角 ％），不改变量纲与倍率。 */
export function normalizeUnitSpelling(unit: string): string {
  return String(unit ?? '')
    .trim()
    .toLowerCase()
    .replace(/[μµ]/g, 'u')
    .replace(/％/g, '%')
    .replace(/[×*]/g, '')
    .replace(/\s+/g, '');
}

const UNIT_FIX_BLOCKED_REASON =
  '不同量纲或倍率的单位不能仅替换单位文本，请使用指标换算或人工核对原报告';

export function buildUnitFixPlan(
  labs: Lab[],
  fromUnit: string,
  toUnit: string,
): { next: Lab[]; changes: FieldDiff[]; blockedReason?: string } {
  const normalizedFrom = normalizeUnitSpelling(fromUnit);
  const normalizedTo = normalizeUnitSpelling(toUnit);
  if (normalizedFrom !== normalizedTo) {
    return { next: labs, changes: [], blockedReason: UNIT_FIX_BLOCKED_REASON };
  }
  const next: Lab[] = [];
  const changes: FieldDiff[] = [];
  for (const lab of labs) {
    if (lab.unit === toUnit) {
      next.push(lab);
      continue;
    }
    const unitMatchesFrom =
      normPart(lab.unit) === fromUnit || normalizeUnitSpelling(lab.unit) === normalizedFrom;
    if (!unitMatchesFrom) {
      next.push(lab);
      continue;
    }
    next.push({ ...lab, unit: toUnit });
    changes.push({
      id: `${lab.id}:unit`,
      label: lab.name ? `${lab.name} (${lab.date || lab.id})` : lab.id,
      field: 'unit',
      before: lab.unit,
      after: toUnit,
    });
  }
  return { next, changes };
}

export function applyReportMetaPatch(
  reports: Report[],
  patches: Record<string, Partial<Pick<Report, 'date' | 'hospital' | 'title'>>>,
): { next: Report[]; changes: FieldDiff[] } {
  const next: Report[] = [];
  const changes: FieldDiff[] = [];
  for (const report of reports) {
    const patch = patches[report.id];
    if (!patch) {
      next.push(report);
      continue;
    }
    let patched: Report | null = null;
    for (const field of REPORT_META_FIELDS) {
      const value = patch[field];
      if (value === undefined) continue;
      const before = report[field];
      if (value === before) continue;
      if (!patched) patched = { ...report };
      patched[field] = value;
      changes.push({
        id: `${report.id}:${field}`,
        label: report.title || report.id,
        field,
        before,
        after: value,
      });
    }
    next.push(patched ?? report);
  }
  return { next, changes };
}
