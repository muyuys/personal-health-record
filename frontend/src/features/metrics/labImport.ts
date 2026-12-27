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
