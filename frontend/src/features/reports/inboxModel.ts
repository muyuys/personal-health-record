// 报告收件箱模型：解析暂存项、从文件名推断元信息、查重与推荐关联就诊。
// 纯函数模块，不读写 localStorage，也不发起网络请求。
import type { Report, Visit } from '../../api/types';
import { fileContentFingerprint } from './reportDuplicateCheck';

export type InboxStatus = 'unarchived' | 'needs_review' | 'archived';

export interface InboxItem {
  id: string;
  fileName: string;
  fileData?: string;
  fingerprint: string;
  status: InboxStatus;
  detectedDate?: string;
  detectedHospital?: string;
  detectedType?: string;
  suggestedVisitId?: string;
  lowConfidenceFields?: string[];
  error?: string;
  createdAt: number;
}

const VALID_STATUSES: ReadonlySet<string> = new Set([
  'unarchived',
  'needs_review',
  'archived',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? value : undefined;
}

function optionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function parseInboxItem(raw: unknown): InboxItem | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const fileName = typeof raw.fileName === 'string' ? raw.fileName.trim() : '';
  if (!id || !fileName) return null;

  const fileData = nonEmptyString(raw.fileData);
  const rawFingerprint = typeof raw.fingerprint === 'string' ? raw.fingerprint.trim() : '';
  const fingerprint = rawFingerprint || fileContentFingerprint(fileData) || '';
  const statusValue = typeof raw.status === 'string' ? raw.status : '';
  const status: InboxStatus = VALID_STATUSES.has(statusValue)
    ? (statusValue as InboxStatus)
    : 'unarchived';
  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : 0;

  const lowConfidenceFields = Array.isArray(raw.lowConfidenceFields)
    ? raw.lowConfidenceFields.filter((v): v is string => typeof v === 'string')
    : undefined;

  const item: InboxItem = {
    id,
    fileName,
    fingerprint,
    status,
    createdAt,
  };
  if (fileData !== undefined) item.fileData = fileData;
  const detectedDate = optionalString(raw.detectedDate);
  if (detectedDate !== undefined) item.detectedDate = detectedDate;
  const detectedHospital = optionalString(raw.detectedHospital);
  if (detectedHospital !== undefined) item.detectedHospital = detectedHospital;
  const detectedType = optionalString(raw.detectedType);
  if (detectedType !== undefined) item.detectedType = detectedType;
  const suggestedVisitId = optionalString(raw.suggestedVisitId);
  if (suggestedVisitId !== undefined) item.suggestedVisitId = suggestedVisitId;
  if (lowConfidenceFields !== undefined) item.lowConfidenceFields = lowConfidenceFields;
  const error = optionalString(raw.error);
  if (error !== undefined) item.error = error;
  return item;
}

export function parseInboxItems(raw: unknown): InboxItem[] {
  let source: unknown = raw;
  if (typeof raw === 'string') {
    try {
      source = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  let list: unknown[];
  if (Array.isArray(source)) {
    list = source;
  } else if (isRecord(source) && Array.isArray(source.items)) {
    list = source.items;
  } else {
    return [];
  }
  const items: InboxItem[] = [];
  for (const entry of list) {
    const parsed = parseInboxItem(entry);
    if (parsed) items.push(parsed);
  }
  return items;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function normalizeDate(year: number, month: number, day: number): string | null {
  if (year < 1900 || year > 2100) return null;
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function extractDate(text: string): string | undefined {
  const dashed = /(?:^|\D)(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:\D|$)/.exec(text);
  if (dashed) {
    const date = normalizeDate(Number(dashed[1]), Number(dashed[2]), Number(dashed[3]));
    if (date) return date;
  }
  const compact = /(?:^|\D)(\d{4})(\d{2})(\d{2})(?:\D|$)/.exec(text);
  if (compact) {
    const date = normalizeDate(Number(compact[1]), Number(compact[2]), Number(compact[3]));
    if (date) return date;
  }
  return undefined;
}

const TYPE_RULES: ReadonlyArray<{ type: string; test: (text: string) => boolean }> = [
  { type: '血常规', test: (t) => t.includes('血常规') },
  { type: '肝功能', test: (t) => t.includes('肝功能') },
  { type: '肾功能', test: (t) => t.includes('肾功能') },
  { type: '血脂', test: (t) => t.includes('血脂') },
  { type: '尿常规', test: (t) => t.includes('尿常规') },
  { type: '体检', test: (t) => t.includes('体检') },
  { type: '影像', test: (t) => t.includes('影像') },
  { type: 'B超', test: (t) => /b超/i.test(t) },
  { type: 'CT', test: (t) => /(?:^|[^a-z])ct(?:[^a-z]|$)/i.test(t) },
  { type: '心电图', test: (t) => t.includes('心电图') },
];

export function inferInboxMetaFromFileName(fileName: string): {
  date?: string;
  type?: string;
} {
  const name = typeof fileName === 'string' ? fileName : '';
  const result: { date?: string; type?: string } = {};
  if (!name.trim()) return result;
  const date = extractDate(name);
  if (date) result.date = date;
  for (const rule of TYPE_RULES) {
    if (rule.test(name)) {
      result.type = rule.type;
      break;
    }
  }
  return result;
}

export function detectInboxDuplicate(
  fingerprint: string,
  items: InboxItem[],
  reports: Report[],
): { kind: 'inbox' | 'report'; id: string; label: string } | null {
  const fp = typeof fingerprint === 'string' ? fingerprint.trim() : '';
  if (!fp) return null;
  for (const item of items) {
    if (item.fingerprint && item.fingerprint.trim() === fp) {
      return { kind: 'inbox', id: item.id, label: item.fileName };
    }
  }
  for (const report of reports) {
    const reportFp = fileContentFingerprint(report.file);
    if (reportFp && reportFp === fp) {
      return {
        kind: 'report',
        id: report.id,
        label: report.title || report.file || report.id,
      };
    }
  }
  return null;
}

function parseDay(date: string | undefined): number | null {
  if (!date) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const normalized = normalizeDate(y, m, d);
  if (!normalized) return null;
  return Date.UTC(y, m - 1, d) / 86400000;
}

function normHospital(value: string | undefined): string {
  return String(value ?? '').trim().toLowerCase();
}

export function suggestVisitForInbox(
  item: Pick<InboxItem, 'detectedDate' | 'detectedHospital'>,
  visits: Visit[],
): Visit | null {
  const targetDay = parseDay(item.detectedDate);
  if (targetDay === null) return null;
  if (!visits.length) return null;
  const hospital = normHospital(item.detectedHospital);

  let bestSameDay: Visit | null = null;
  for (const visit of visits) {
    if (parseDay(visit.date) !== targetDay) continue;
    if (hospital && normHospital(visit.hospital) === hospital) return visit;
    if (!bestSameDay) bestSameDay = visit;
  }
  if (bestSameDay) return bestSameDay;

  let best: Visit | null = null;
  let bestDiff = Infinity;
  let bestSameHospital = false;
  for (const visit of visits) {
    const day = parseDay(visit.date);
    if (day === null) continue;
    const diff = Math.abs(day - targetDay);
    if (diff > 7) continue;
    const sameHospital = Boolean(hospital) && normHospital(visit.hospital) === hospital;
    if (
      diff < bestDiff ||
      (diff === bestDiff && sameHospital && !bestSameHospital)
    ) {
      best = visit;
      bestDiff = diff;
      bestSameHospital = sameHospital;
    }
  }
  return best;
}
