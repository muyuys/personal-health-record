// 年度报告对比矩阵：按选中报告成列、按项目名+单位+样本成行（纯函数）。
import type { Lab, Report } from '../../api/types';

export interface AnnualCompareColumn {
  reportId: string;
  date: string;
  year: string;
  title: string;
  hospital: string;
}

export interface AnnualCompareRetest {
  value: number | null;
  qualitative: string;
  flag: string;
  observedAt?: string;
}

export interface AnnualCompareCell {
  value: number | null;
  qualitative: string;
  flag: string;
  low: number | null;
  high: number | null;
  abnormal: boolean;
  retests?: AnnualCompareRetest[];
}

export interface AnnualCompareRow {
  key: string;
  name: string;
  unit: string;
  specimen: string;
  cells: Record<string, AnnualCompareCell | null>;
  trend: 'up' | 'down' | 'stable' | 'none';
}

const STABLE_RATIO = 0.01;
const YEAR_RE = /^(\d{4})/;

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isAbnormalCell(
  value: number | null,
  flag: string,
  low: number | null,
  high: number | null,
): boolean {
  const normalizedFlag = flag.trim().toUpperCase();
  if (normalizedFlag === 'H' || normalizedFlag === 'L') return true;
  if (value === null) return false;
  if (low !== null && value < low) return true;
  if (high !== null && value > high) return true;
  return false;
}

function buildCell(lab: Lab): AnnualCompareCell {
  const value = finiteOrNull(lab.value);
  const low = finiteOrNull(lab.low);
  const high = finiteOrNull(lab.high);
  const flag = stringOf(lab.flag).trim();
  return {
    value,
    qualitative: stringOf(lab.qualitative).trim(),
    flag,
    low,
    high,
    abnormal: isAbnormalCell(value, flag, low, high),
  };
}

function buildRetest(lab: Lab): AnnualCompareRetest {
  const observedAt = stringOf(lab.observedAt).trim();
  const retest: AnnualCompareRetest = {
    value: finiteOrNull(lab.value),
    qualitative: stringOf(lab.qualitative).trim(),
    flag: stringOf(lab.flag).trim(),
  };
  if (observedAt) retest.observedAt = observedAt;
  return retest;
}

function trendOf(values: number[]): AnnualCompareRow['trend'] {
  if (values.length < 2) return 'none';
  const earliest = values[0];
  const latest = values[values.length - 1];
  if (earliest === latest) return 'stable';
  if (earliest === 0) return latest > earliest ? 'up' : 'down';
  const ratio = Math.abs(latest - earliest) / Math.abs(earliest);
  if (ratio < STABLE_RATIO) return 'stable';
  return latest > earliest ? 'up' : 'down';
}

interface RowBucket {
  key: string;
  name: string;
  unit: string;
  specimen: string;
  cells: Record<string, AnnualCompareCell | null>;
  retests: Record<string, AnnualCompareRetest[]>;
}

export function buildAnnualCompareMatrix(
  reportIds: string[],
  reports: Report[],
  labs: Lab[],
): { columns: AnnualCompareColumn[]; rows: AnnualCompareRow[] } {
  const wanted = new Set<string>();
  for (const id of reportIds) {
    if (typeof id === 'string' && id.length > 0) wanted.add(id);
  }

  const reportById = new Map<string, Report>();
  for (const report of reports) {
    if (!report || typeof report.id !== 'string') continue;
    if (!reportById.has(report.id)) reportById.set(report.id, report);
  }

  const selected: Report[] = [];
  for (const id of wanted) {
    const report = reportById.get(id);
    if (report) selected.push(report);
  }
  selected.sort((a, b) => stringOf(a.date).localeCompare(stringOf(b.date)));

  const columns: AnnualCompareColumn[] = selected.map((report) => {
    const date = stringOf(report.date).trim();
    const yearMatch = YEAR_RE.exec(date);
    return {
      reportId: report.id,
      date,
      year: yearMatch ? yearMatch[1] : '',
      title: stringOf(report.title),
      hospital: stringOf(report.hospital),
    };
  });
  const columnIds = new Set(columns.map((column) => column.reportId));

  const rowBuckets = new Map<string, RowBucket>();
  for (const lab of labs) {
    if (!lab || typeof lab !== 'object') continue;
    const reportId = stringOf(lab.reportId);
    if (!columnIds.has(reportId)) continue;

    const name = stringOf(lab.name);
    const unit = stringOf(lab.unit);
    const report = reportById.get(reportId);
    const specimen = (report ? stringOf(report.specimen) : '') || stringOf(lab.specimen);
    const key = `${name}|${unit}|${specimen}`;

    let bucket = rowBuckets.get(key);
    if (!bucket) {
      const emptyCells: Record<string, AnnualCompareCell | null> = {};
      for (const column of columns) emptyCells[column.reportId] = null;
      bucket = { key, name, unit, specimen, cells: emptyCells, retests: {} };
      rowBuckets.set(key, bucket);
    }

    const cell = buildCell(lab);
    const retest = buildRetest(lab);
    const existing = bucket.cells[reportId] ?? null;
    const retestList = bucket.retests[reportId] ?? [];
    retestList.push(retest);
    bucket.retests[reportId] = retestList;
    if (!existing || (existing.value === null && cell.value !== null)) {
      bucket.cells[reportId] = cell;
    }
  }

  const rows: AnnualCompareRow[] = [];
  for (const bucket of rowBuckets.values()) {
    for (const column of columns) {
      const retestList = bucket.retests[column.reportId];
      const cell = bucket.cells[column.reportId];
      if (cell && retestList && retestList.length >= 2) {
        bucket.cells[column.reportId] = { ...cell, retests: retestList };
      }
    }
    const numericValues: number[] = [];
    for (const column of columns) {
      const cell = bucket.cells[column.reportId];
      if (cell && cell.value !== null) numericValues.push(cell.value);
    }
    rows.push({
      key: bucket.key,
      name: bucket.name,
      unit: bucket.unit,
      specimen: bucket.specimen,
      cells: bucket.cells,
      trend: trendOf(numericValues),
    });
  }

  return { columns, rows };
}
