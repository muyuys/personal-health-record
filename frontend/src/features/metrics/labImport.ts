import type { Comparator, Lab } from '../../api/types';

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const clean = (value: unknown) => String(value ?? '').trim();

export function comparatorOf(value: unknown): Comparator {
  const normalized = clean(value).replace(/[＜＞＝]/g, (c) => ({ '＜': '<', '＞': '>', '＝': '=' }[c] ?? c))
    .replace('≤', '<=').replace('≥', '>=').replace(/\s/g, '');
  return /^(?:<=?|>=?|=)$/.test(normalized) ? normalized as Comparator : '';
}

export function labComparator(row: Lab): Comparator {
  const m = /^报告记为[ \t]+([<>=]+)[ \t]*(-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)$/im.exec(row.note ?? '');
  return comparatorOf(row.comparator) || (m && Number(m[2]) === row.value ? comparatorOf(m[1]) : '');
}

export function noteWithComparator(note: string, comparator: Comparator, value: number | null): string {
  const withoutMarker = note.replace(/^报告记为[ \t]+[<>=]+[ \t]*-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?\r?\n?/gim, '').trim();
  return [withoutMarker, comparator && value !== null ? `报告记为 ${comparator}${value}` : ''].filter(Boolean).join('\n');
}

// OCR may return the comparator in a separate field or as part of the value.
export function parseImportedValue(value: string) {
  const m = /^([<>＜＞]\s*[=＝]?|[=＝≤≥])?\s*(-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)$/i.exec(value.trim());
  const number = m ? Number(m[2]) : null;
  return { value: finite(number) ? number : null, comparator: comparatorOf(m?.[1]) };
}

type ImportRow = Pick<Lab, 'date' | 'category' | 'name' | 'value' | 'qualitative' | 'unit' | 'low' | 'high' | 'flag'>
  & Partial<Lab> & { cmp?: string };

export function importedLab(row: ImportRow, id: string, reportId: string, source: string): Lab | null {
  const date = clean(row.date), name = clean(row.name);
  const day = new Date(date + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !finite(day.getTime()) || day.toISOString().slice(0, 10) !== date || !name) return null;
  const value = finite(row.value) ? row.value : null;
  const qualitative = clean(row.qualitative);
  if (value === null && !qualitative) return null;
  const comparator = value === null ? '' : comparatorOf(row.comparator || row.cmp);
  const rawNote = clean(row.note);
  const { cmp: _cmp, ...fields } = row;
  return {
    ...fields, id, date, category: clean(row.category) || '其他', name, value, qualitative,
    unit: clean(row.unit) || (value === null ? '' : '—'),
    low: finite(row.low) ? row.low : null, high: finite(row.high) ? row.high : null,
    flag: clean(row.flag), source: clean(source || row.source), note: noteWithComparator(rawNote, comparator, value), reportId,
    comparator, observedAt: clean(row.observedAt) || date,
  };
}

function contextKey(context: unknown): unknown {
  if (Array.isArray(context)) return context.map(contextKey);
  if (context && typeof context === 'object') {
    const values = Object.entries(context).sort(([a], [b]) => a.localeCompare(b));
    return values.length ? values.map(([key, value]) => [key, contextKey(value)]) : '';
  }
  return context ?? '';
}

function fingerprint(row: Lab) {
  return JSON.stringify([
    row.reportId, clean(row.observedAt) || row.date, clean(row.category), clean(row.name), clean(row.unit),
    row.value ?? null, clean(row.qualitative), labComparator(row), row.low ?? null, row.high ?? null,
    clean(row.method), contextKey(row.context),
  ]);
}

export type ConflictStrategy = 'skip_conflicts' | 'update_conflicts' | 'keep_both';

export interface ImportConflictItem {
  incoming: Lab;
  existing: Lab;
  reason: string;
}

export interface ImportDiffSummary {
  added: Lab[];
  duplicates: Lab[];
  conflicts: ImportConflictItem[];
  unchangedCount: number;
}

function observationDate(row: Lab): string {
  return clean(row.observedAt) || row.date;
}

function projectName(row: Lab): string {
  return clean(row.name).toLowerCase();
}

function displayValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '空';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function conflictReason(existing: Lab, incoming: Lab): string {
  const reasons: string[] = [];
  const compare = (label: string, a: unknown, b: unknown) => {
    if (a !== b) reasons.push(`${label}: ${displayValue(a)} → ${displayValue(b)}`);
  };
  compare('observedAt', observationDate(existing), observationDate(incoming));
  compare('category', clean(existing.category), clean(incoming.category));
  compare('name', clean(existing.name), clean(incoming.name));
  compare('value', existing.value ?? null, incoming.value ?? null);
  compare('qualitative', clean(existing.qualitative), clean(incoming.qualitative));
  compare('unit', clean(existing.unit), clean(incoming.unit));
  compare('comparator', labComparator(existing), labComparator(incoming));
  compare('low', existing.low ?? null, incoming.low ?? null);
  compare('high', existing.high ?? null, incoming.high ?? null);
  compare('method', clean(existing.method), clean(incoming.method));
  compare('context', JSON.stringify(contextKey(existing.context)), JSON.stringify(contextKey(incoming.context)));
  return reasons.length ? reasons.join('；') : '其他字段不同';
}

/** Classify incoming report labs into added / exact duplicates / same-item conflicts. */
export function analyzeImportDiff(existing: Lab[], incoming: Lab[]): ImportDiffSummary {
  const counts = new Map<string, number>();
  for (const row of existing) {
    if (!row.reportId) continue;
    const key = fingerprint(row);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const added: Lab[] = [];
  const duplicates: Lab[] = [];
  const conflicts: ImportConflictItem[] = [];
  for (const row of incoming) {
    if (!row.reportId) {
      added.push(row);
      continue;
    }
    const key = fingerprint(row);
    const count = counts.get(key) ?? 0;
    if (count > 0) {
      counts.set(key, count - 1);
      duplicates.push(row);
      continue;
    }
    const conflict = existing.find((item) => item.reportId === row.reportId
      && observationDate(item) === observationDate(row)
      && projectName(item) === projectName(row));
    if (conflict) {
      conflicts.push({ incoming: row, existing: conflict, reason: conflictReason(conflict, row) });
    } else {
      added.push(row);
    }
  }
  return { added, duplicates, conflicts, unchangedCount: duplicates.length };
}

export function mergeReportLabsWithStrategy(
  existing: Lab[],
  incoming: Lab[],
  strategy: ConflictStrategy = 'skip_conflicts',
) {
  const diff = analyzeImportDiff(existing, incoming);
  let rows: Lab[];
  let added = diff.added.length;
  let updated = 0;
  let addedIds: string[] = diff.added.map((row) => row.id);
  const updatedOriginals: Lab[] = [];
  if (strategy === 'update_conflicts' && diff.conflicts.length > 0) {
    const replacements = new Map<Lab, Lab>();
    for (const { existing: target, incoming: row } of diff.conflicts) {
      if (!replacements.has(target)) updatedOriginals.push({ ...target });
      replacements.set(target, { ...row, id: target.id });
    }
    rows = existing.map((row) => replacements.get(row) ?? row);
    rows.push(...diff.added);
    updated = replacements.size;
  } else if (strategy === 'keep_both' && diff.conflicts.length > 0) {
    const extra = diff.conflicts.map((item) => item.incoming);
    rows = [...existing, ...diff.added, ...extra];
    added += extra.length;
    addedIds = [...addedIds, ...extra.map((row) => row.id)];
  } else {
    rows = [...existing, ...diff.added];
  }
  return {
    rows,
    added,
    updated,
    duplicates: diff.duplicates.length,
    conflicts: diff.conflicts.length,
    addedIds,
    updatedOriginals,
    diff,
  };
}

/** Match each imported occurrence against at most one existing occurrence in its report. */
export function mergeReportLabs(existing: Lab[], incoming: Lab[]) {
  const counts = new Map<string, number>();
  for (const row of existing) {
    if (!row.reportId) continue;
    const key = fingerprint(row);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const added = incoming.filter((row) => {
    if (!row.reportId) return true;
    const key = fingerprint(row);
    const count = counts.get(key) ?? 0;
    if (!count) return true;
    counts.set(key, count - 1);
    return false;
  });
  return { rows: [...existing, ...added], added: added.length, skipped: incoming.length - added.length };
}
