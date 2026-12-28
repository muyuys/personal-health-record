// 新增报告的疑似重复核对：只提示并交给用户确认，不自动合并、覆盖或删除已有报告。
// 复测可能与旧报告日期/名称/医院相同，确认后仍应另存为新报告。
import type { Report } from '../../api/types';

export interface ReportDraftForDuplicate {
  date: string;
  title: string;
  hospital: string;
  files: string[];
}

export interface DuplicateReportMatch {
  report: Report;
  reasons: string[];
}

function norm(value: string | undefined): string {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function metadataKey(date: string | undefined, title: string | undefined, hospital: string | undefined): string | null {
  const d = norm(date);
  const t = norm(title);
  const h = norm(hospital);
  if (!d || !t || !h) return null;
  return [d, t, h].join('\u0001');
}

// 本地选取的原件是 data URL，按 base64 内容做双哈希比对；已存的 /files/ 路径只能按路径比对。
export function fileContentFingerprint(src: string | undefined): string | null {
  const s = String(src ?? '');
  if (!s) return null;
  const comma = s.startsWith('data:') ? s.indexOf(',') : -1;
  if (comma < 0) return `src:${s}`;
  const payload = s.slice(comma + 1);
  let h1 = 0x811c9dc5;
  let h2 = 0x5bd1e995;
  for (let i = 0; i < payload.length; i++) {
    const c = payload.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x85ebca6b);
  }
  return `data:${payload.length}:${(h1 >>> 0).toString(16)}:${(h2 >>> 0).toString(16)}`;
}

export function findDuplicateReports(
  reports: readonly Report[],
  draft: ReportDraftForDuplicate,
  precomputedDraftFingerprints?: ReadonlySet<string>,
): DuplicateReportMatch[] {
  const draftMeta = metadataKey(draft.date, draft.title, draft.hospital);
  const draftFingerprints = new Set<string>();
  if (precomputedDraftFingerprints) {
    precomputedDraftFingerprints.forEach((fp) => draftFingerprints.add(fp));
  } else {
    for (const file of draft.files) {
      const fp = fileContentFingerprint(file);
      if (fp) draftFingerprints.add(fp);
    }
  }
  const matches: DuplicateReportMatch[] = [];
  for (const report of reports) {
    const reasons: string[] = [];
    const fp = fileContentFingerprint(report.file);
    if (fp && draftFingerprints.has(fp)) reasons.push('原件内容相同');
    if (draftMeta && metadataKey(report.date, report.title, report.hospital) === draftMeta) {
      reasons.push('日期、名称、医院相同');
    }
    if (reasons.length) matches.push({ report, reasons });
  }
  return matches;
}
