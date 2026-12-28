// 档案质量检查纯逻辑（Task 040 阶段 9）：
// 仅基于当前成员快照做只读检查，不写库、不自动修改/删除任何记录；
// 附件核对只对同源 /files/ 路径发起存在性请求（带当前成员参数），绝不请求外部地址。
import type { Lab, Report, Snapshot, Visit } from '../../api/types';
import { observedAtTime, parseMeasuredTime } from '../../lib/measurementOrder';
import { buildReportLabels, reportIdentityKey, sortReportsForPicker } from '../../lib/reportLabel';
import { labComparator } from '../metrics/labImport';

export type QualityCategory =
  | 'duplicateVisit'
  | 'duplicateReport'
  | 'duplicateLab'
  | 'unit'
  | 'time'
  | 'missing'
  | 'attachment';

export type QualitySeverity = 'check' | 'notice';

export type QualityRecordKind = 'visit' | 'report' | 'lab';

export interface QualityRecordRef {
  kind: QualityRecordKind;
  id: string;
  title: string;
  detail?: string;
  source: string;
  location: string;
  href?: string;
}

export interface QualityFinding {
  id: string;
  category: QualityCategory;
  severity: QualitySeverity;
  title: string;
  summary: string;
  hint?: string;
  records: QualityRecordRef[];
  source: string;
  location: string;
  href?: string;
}

export const QUALITY_CATEGORIES: { id: QualityCategory; label: string }[] = [
  { id: 'duplicateVisit', label: '疑似重复就诊' },
  { id: 'duplicateReport', label: '疑似重复报告' },
  { id: 'duplicateLab', label: '疑似重复检验' },
  { id: 'unit', label: '单位不一致' },
  { id: 'time', label: '时间冲突' },
  { id: 'missing', label: '字段缺失/无效' },
  { id: 'attachment', label: '附件失效' },
];

export function qualityCategoryLabel(category: QualityCategory): string {
  return QUALITY_CATEGORIES.find((item) => item.id === category)?.label || category;
}

const CATEGORY_ORDER: Record<QualityCategory, number> = {
  duplicateVisit: 0,
  duplicateReport: 1,
  duplicateLab: 2,
  unit: 3,
  time: 4,
  missing: 5,
  attachment: 6,
};

const text = (value: unknown): string => (value === null || value === undefined ? '' : String(value).trim());
const lower = (value: unknown): string => text(value).toLowerCase();
const normSpace = (value: unknown): string => lower(value).replace(/\s+/g, ' ').trim();
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, Math.max(0, max - 1)) + '…' : value;
}

export function isValidISODate(value: unknown): boolean {
  const s = text(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function normUnit(value: unknown): string {
  const s = text(value).toLowerCase().replace(/\s+/g, '');
  if (!s || s === '—' || s === '–' || s === '-') return '';
  return s.replace(/[µμ]/g, 'u');
}

function analyteKey(lab: Lab): string {
  const id = text(lab.analyteId);
  if (id) return `std:${id}`;
  const name = lower(text(lab.stdName) || text(lab.name));
  if (!name) return '';
  return `raw:${normSpace(lab.category)}|${name}`;
}

function analyteDisplayName(lab: Lab): string {
  return text(lab.stdName) || text(lab.name) || '未命名项目';
}

function formatNumber(value: number): string {
  return String(Number(value.toPrecision(10)));
}

function labValueText(lab: Lab): string {
  if (isFiniteNumber(lab.value)) return `${labComparator(lab)}${formatNumber(lab.value)}`;
  return text(lab.qualitative) || '未填结果';
}

function labResultSignature(lab: Lab): string {
  if (isFiniteNumber(lab.value)) return `v:${lab.value}:${labComparator(lab)}`;
  const qualitative = lower(lab.qualitative);
  if (qualitative) return `q:${qualitative}`;
  return '';
}

function visitSummary(v: Visit): string {
  const parts = [
    text(v.date) || '日期未填',
    text(v.visitType) || '就诊',
    text(v.hospital),
    text(v.department),
  ].filter(Boolean);
  return parts.join(' · ') || `就诊记录 ${text(v.id)}`;
}

function reportSummary(r: Report): string {
  return [
    text(r.date) || '日期待确认',
    text(r.title) || '未命名报告',
    text(r.hospital) || '医院未填',
    text(r.specimen),
  ].filter(Boolean).join(' · ');
}

function labSummary(lab: Lab): string {
  const unit = text(lab.unit);
  return [
    text(lab.date) || '日期未填',
    `${analyteDisplayName(lab)} ${labValueText(lab)}${unit ? ' ' + unit : ''}`,
  ].join(' · ');
}

function visitLocation(v: Visit): { text: string; href?: string } {
  const id = text(v.id);
  return {
    text: `就医记录 → 就诊详情（ID ${id || '未知'}）`,
    href: id ? `#/visit/${encodeURIComponent(id)}` : undefined,
  };
}

function reportLocation(r: Report): { text: string; href?: string } {
  const term = text(r.title) || text(r.hospital) || text(r.date);
  const id = text(r.id);
  return {
    text: term
      ? `就医记录 → 报告，搜索「${term}」核对（ID ${id || '未知'}）`
      : `就医记录 → 报告，核对 ID ${id || '未知'}`,
    href: term ? `#/reports?q=${encodeURIComponent(term)}` : '#/reports',
  };
}

function labLocation(lab: Lab): { text: string; href?: string } {
  const shown = text(lab.stdName) || text(lab.name);
  const unit = text(lab.unit);
  const params = new URLSearchParams();
  if (shown) params.set('name', shown);
  if (normUnit(unit)) params.set('unit', unit);
  const qs = params.toString();
  const id = text(lab.id);
  const unitNote = normUnit(unit) ? ` · 单位「${unit}」` : '';
  return {
    text: `全部检验记录 → 记录明细${shown ? `，筛选项目「${shown}」` : ''}${unitNote}（ID ${id || '未知'}）`,
    href: `#/labs-all${qs ? '?' + qs : ''}`,
  };
}

function visitRef(v: Visit, detail?: string): QualityRecordRef {
  const loc = visitLocation(v);
  return {
    kind: 'visit',
    id: text(v.id),
    title: visitSummary(v),
    detail: detail ?? `ID ${text(v.id) || '未知'}`,
    source: `visits[${text(v.id) || '未知'}]`,
    location: loc.text,
    href: loc.href,
  };
}

function reportRef(r: Report, title?: string, detail?: string): QualityRecordRef {
  const loc = reportLocation(r);
  return {
    kind: 'report',
    id: text(r.id),
    title: title || reportSummary(r),
    detail: detail ?? `ID ${text(r.id) || '未知'}`,
    source: `reports[${text(r.id) || '未知'}]`,
    location: loc.text,
    href: loc.href,
  };
}

function labRef(lab: Lab, reportById: Map<string, Report>, detail?: string): QualityRecordRef {
  const loc = labLocation(lab);
  const rid = text(lab.reportId);
  const rp = rid ? reportById.get(rid) : undefined;
  const source = rid
    ? `labs[${text(lab.id) || '未知'}] · ${rp ? `reports[${rp.id}]` : `reportId=${rid}`}`
    : `labs[${text(lab.id) || '未知'}]`;
  const extras = [
    `ID ${text(lab.id) || '未知'}`,
    rp ? `来源报告「${text(rp.title) || '未命名报告'}」` : (rid ? `来源报告 ${rid} 不存在` : '未关联报告'),
  ];
  if (text(lab.observedAt)) extras.push(`测量时间 ${text(lab.observedAt)}`);
  return {
    kind: 'lab',
    id: text(lab.id),
    title: labSummary(lab),
    detail: detail ?? extras.join(' · '),
    source,
    location: loc.text,
    href: loc.href,
  };
}

function missingReportRef(source: string, id: string): QualityRecordRef {
  return {
    kind: 'report',
    id,
    title: `未找到的报告（ID ${id}）`,
    detail: '当前成员的报告列表中不存在该记录',
    source,
    location: '就医记录 → 报告（按 ID 核对）',
    href: '#/reports',
  };
}

function linkedReportIds(v: Visit): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const rid of [...(v.reportIds || []), v.reportId]) {
    const s = text(rid);
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

function makeFinding(
  input: Omit<QualityFinding, 'source' | 'location' | 'href'> & { source?: string; location?: string; href?: string },
): QualityFinding {
  const first = input.records[0];
  return {
    ...input,
    source: input.source || first?.source || '当前成员快照',
    location: input.location || first?.location || '',
    href: input.href ?? first?.href,
  };
}

export function sortQualityFindings(findings: readonly QualityFinding[]): QualityFinding[] {
  return findings.slice().sort((a, b) =>
    CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category]
    || (a.severity === b.severity ? 0 : a.severity === 'check' ? -1 : 1)
    || a.id.localeCompare(b.id));
}

// ---------- 疑似重复 ----------

function duplicateVisitFindings(visits: Visit[]): QualityFinding[] {
  const groups = new Map<string, Visit[]>();
  for (const v of visits) {
    if (!isValidISODate(v.date)) continue;
    const hospital = normSpace(v.hospital);
    const department = normSpace(v.department);
    if (!hospital && !department) continue;
    const key = [text(v.date), hospital, department, normSpace(v.visitType)].join('\u0001');
    const list = groups.get(key);
    if (list) list.push(v);
    else groups.set(key, [v]);
  }
  const out: QualityFinding[] = [];
  for (const [key, group] of groups) {
    if (group.length < 2) continue;
    const first = group[0];
    const desc = [
      text(first.date),
      text(first.visitType) || '就诊类型未填',
      text(first.hospital) || '医院未填',
      text(first.department) || '科室未填',
    ].join(' · ');
    out.push(makeFinding({
      id: `dup-visit:${key}`,
      category: 'duplicateVisit',
      severity: 'check',
      title: '疑似重复就诊',
      summary: `同一天、同一医院、同一科室且就诊类型相同的就诊记录出现 ${group.length} 条：${desc}。`,
      hint: '请核对是否为同一次就诊重复录入；同日不同科室、不同就诊类型或不同医院会分开，不会合并。系统不会自动删除或修改记录。',
      records: group.map((v) => visitRef(v, [
        `ID ${text(v.id) || '未知'}`,
        `记录内容：${clip(text(v.chief) || text(v.diagnosis) || text(v.summary) || '未填写内容', 60)}`,
      ].join(' · '))),
      source: '当前成员快照 · visits（就诊记录）',
    }));
  }
  return out;
}

function duplicateReportFindings(reports: Report[], labs: Lab[]): QualityFinding[] {
  const sorted = sortReportsForPicker(reports);
  const labels = buildReportLabels(sorted, labs);
  const labelById = new Map(labels.map((entry) => [entry.id, entry]));
  const groups = new Map<string, Report[]>();
  for (const r of sorted) {
    if (!text(r.date) && !text(r.title)) continue;
    const key = reportIdentityKey(r);
    const list = groups.get(key);
    if (list) list.push(r);
    else groups.set(key, [r]);
  }
  const out: QualityFinding[] = [];
  for (const [key, group] of groups) {
    if (group.length < 2) continue;
    const first = group[0];
    const desc = `日期「${text(first.date) || '未填'}」、名称「${text(first.title) || '未填'}」、医院「${text(first.hospital) || '未填'}」、样本「${text(first.specimen) || '未填'}」`;
    const records = group.map((r) => {
      const entry = labelById.get(r.id);
      const detail = [
        `ID ${text(r.id) || '未知'}`,
        entry ? `${entry.resultCount} 项结果` : '',
        text(r.file) ? '有附件' : '无附件',
      ].filter(Boolean).join(' · ');
      return reportRef(r, entry?.label, detail);
    });
    out.push(makeFinding({
      id: `dup-report:${key}`,
      category: 'duplicateReport',
      severity: 'check',
      title: '疑似重复报告',
      summary: `有 ${group.length} 份报告的${desc}相同。`,
      hint: '可能为同一份报告重复保存，也可能是同日两份相似报告；请打开报告核对原件与结果数，系统不会自动合并或删除。',
      records,
      source: '当前成员快照 · reports（报告）与 labs（结果数）',
    }));
  }
  return out;
}

function duplicateLabFindings(labs: Lab[], reportById: Map<string, Report>): QualityFinding[] {
  const groups = new Map<string, Lab[]>();
  for (const lab of labs) {
    if (!isValidISODate(lab.date)) continue;
    const analyte = analyteKey(lab);
    const signature = labResultSignature(lab);
    if (!analyte || !signature) continue;
    const key = [analyte, text(lab.date), normUnit(lab.unit), signature].join('\u0001');
    const list = groups.get(key);
    if (list) list.push(lab);
    else groups.set(key, [lab]);
  }
  const out: QualityFinding[] = [];
  for (const [key, group] of groups) {
    if (group.length < 2) continue;
    const shown = analyteDisplayName(group[0]);
    const unit = text(group[0].unit);
    const valueText = `${labValueText(group[0])}${unit ? ' ' + unit : ''}`;
    // 先拆出「同一报告内」的重复（更像重复导入）；其余同日同值记录只做复测提示，不武断判错。
    const byReport = new Map<string, Lab[]>();
    const remaining: Lab[] = [];
    for (const lab of group) {
      const rid = text(lab.reportId);
      if (!rid) {
        remaining.push(lab);
        continue;
      }
      const list = byReport.get(rid);
      if (list) list.push(lab);
      else byReport.set(rid, [lab]);
    }
    for (const [rid, sameGroup] of byReport) {
      if (sameGroup.length < 2) {
        remaining.push(...sameGroup);
        continue;
      }
      const first = sameGroup[0];
      const report = reportById.get(rid);
      const times = Array.from(new Set(
        sameGroup.map((lab) => observedAtTime(lab.observedAt, lab.date)).filter((t): t is string => !!t),
      ));
      const timeNote = times.length > 1 ? `各条记录的测量时间不同（${times.join('、')}），也可能是同报告内复测；` : '';
      out.push(makeFinding({
        id: `dup-lab:${key}:${rid}`,
        category: 'duplicateLab',
        severity: 'check',
        title: '同一报告内疑似重复检验',
        summary: `同一份报告${report ? `「${text(report.title) || '未命名报告'}」` : ''}中有 ${sameGroup.length} 条「${shown}」结果相同（${text(first.date)}，${valueText}）。`,
        hint: `可能是重复导入或报告本身重复列出；${timeNote}请对照报告原件核对，不要仅凭本提示删除，系统不会自动合并或修改。`,
        records: sameGroup.map((lab) => labRef(lab, reportById)),
        source: '当前成员快照 · labs（检验记录）',
      }));
    }
    if (remaining.length >= 2) {
      const remainingSet = new Set(remaining);
      const ordered = group.filter((lab) => remainingSet.has(lab));
      const first = ordered[0];
      const reportIds = new Set(ordered.map((lab) => text(lab.reportId)).filter(Boolean));
      const times = Array.from(new Set(
        ordered.map((lab) => observedAtTime(lab.observedAt, lab.date)).filter((t): t is string => !!t),
      ));
      const timeNote = times.length > 1 ? `各条记录的测量时间不同（${times.join('、')}），可能是同日复测；` : '';
      const sourceDesc = reportIds.size > 1
        ? `${reportIds.size} 份报告`
        : reportIds.size === 1
          ? '同一份报告和/或未关联记录'
          : '未关联报告/手动录入';
      out.push(makeFinding({
        id: `dup-lab:${key}`,
        category: 'duplicateLab',
        severity: 'notice',
        title: '同日同项目同结果（复测请核对）',
        summary: `同日（${text(first.date)}）共有 ${ordered.length} 条「${shown}」结果相同（${valueText}），来自${sourceDesc}。`,
        hint: `${timeNote}同日复测、不同医院或不同报告引用同一结果都可能出现相同数值；本项只提示核对来源与测量时间，不判定为错误，也不会自动修改或删除。`,
        records: ordered.map((lab) => labRef(lab, reportById)),
        source: '当前成员快照 · labs（检验记录）',
      }));
    }
  }
  return out;
}

// ---------- 单位不一致 ----------

function unitFindings(labs: Lab[], reportById: Map<string, Report>): QualityFinding[] {
  const out: QualityFinding[] = [];
  const groups = new Map<string, Lab[]>();
  for (const lab of labs) {
    const analyte = analyteKey(lab);
    if (!analyte || !normUnit(lab.unit)) continue;
    const list = groups.get(analyte);
    if (list) list.push(lab);
    else groups.set(analyte, [lab]);
  }
  for (const [key, group] of groups) {
    const byUnit = new Map<string, { display: string; labs: Lab[] }>();
    for (const lab of group) {
      const unit = normUnit(lab.unit);
      let entry = byUnit.get(unit);
      if (!entry) {
        entry = { display: text(lab.unit), labs: [] };
        byUnit.set(unit, entry);
      }
      entry.labs.push(lab);
    }
    if (byUnit.size < 2) continue;
    const units = Array.from(byUnit.values()).map((item) => item.display);
    const shown = analyteDisplayName(group[0]);
    out.push(makeFinding({
      id: `unit:${key}`,
      category: 'unit',
      severity: 'check',
      title: '同一项目单位不一致',
      summary: `「${shown}」共有 ${group.length} 条记录，出现 ${byUnit.size} 种单位：${units.join('、')}。`,
      hint: '不同医院或检验方法可能使用不同单位，也可能是录入差异；如已按标准单位换算，请以标准值比较。检查不换算、不改写单位或数值，请逐条核对来源。',
      records: group.map((lab) => labRef(lab, reportById)),
      source: '当前成员快照 · labs（检验记录）',
    }));
  }
  for (const lab of labs) {
    if (text(lab.stdStatus) !== 'unit_unconverted') continue;
    const shown = analyteDisplayName(lab);
    const unit = text(lab.unit) || '未填';
    const base = text(lab.baseUnit) || '未知';
    out.push(makeFinding({
      id: `unit-unconverted:${text(lab.id)}`,
      category: 'unit',
      severity: 'check',
      title: '检验单位未能换算到基准单位',
      summary: `「${shown}」（${text(lab.date) || '日期未填'}）记录单位为「${unit}」，标准基准单位为「${base}」，未能换算为标准值。`,
      hint: '请核对原始单位或换算规则；未换算记录不会进入标准趋势，本检查不会自动改写单位或数值。',
      records: [labRef(lab, reportById)],
      source: '当前成员快照 · labs（检验记录）· stdStatus=unit_unconverted',
    }));
  }
  return out;
}

// ---------- 时间冲突 ----------

type ObservedAtInspection =
  | { kind: 'ok'; time: string | null }
  | { kind: 'invalid' }
  | { kind: 'date-mismatch'; observedDate: string };

const OBSERVED_TS_RE = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i;

function inspectObservedAt(observedAt: unknown, date: unknown): ObservedAtInspection {
  const raw = text(observedAt);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    if (!isValidISODate(raw)) return { kind: 'invalid' };
    if (isValidISODate(date) && raw !== text(date)) return { kind: 'date-mismatch', observedDate: raw };
    return { kind: 'ok', time: null };
  }
  const ts = OBSERVED_TS_RE.exec(raw);
  if (ts) {
    if (!isValidISODate(ts[1])) return { kind: 'invalid' };
    const hm = `${ts[2]}:${ts[3]}`;
    if (!parseMeasuredTime(hm)) return { kind: 'invalid' };
    if (isValidISODate(date) && ts[1] !== text(date)) return { kind: 'date-mismatch', observedDate: ts[1] };
    return { kind: 'ok', time: hm };
  }
  const timeOnly = /^(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(raw);
  if (timeOnly) {
    const hm = `${timeOnly[1]}:${timeOnly[2]}`;
    if (!parseMeasuredTime(hm)) return { kind: 'invalid' };
    return { kind: 'ok', time: hm };
  }
  return { kind: 'invalid' };
}

function timeFindings(
  visits: Visit[],
  labs: Lab[],
  reportById: Map<string, Report>,
): QualityFinding[] {
  const out: QualityFinding[] = [];

  for (const lab of labs) {
    const raw = text(lab.observedAt);
    if (!raw) continue;
    const inspection = inspectObservedAt(raw, lab.date);
    if (inspection.kind === 'invalid') {
      out.push(makeFinding({
        id: `time:lab-format:${text(lab.id)}`,
        category: 'time',
        severity: 'notice',
        title: '检验测量时间格式无效',
        summary: `检验记录（${labSummary(lab)}）的测量时间「${clip(raw, 60)}」无法识别为有效日期或时分。`,
        hint: '可能是导入或编辑时写入异常；请核对原始报告时间，系统不会自动改写。',
        records: [labRef(lab, reportById)],
        source: '当前成员快照 · labs（检验记录）· observedAt',
      }));
    } else if (inspection.kind === 'date-mismatch') {
      out.push(makeFinding({
        id: `time:lab-date:${text(lab.id)}`,
        category: 'time',
        severity: 'check',
        title: '检验测量时间与记录日期不一致',
        summary: `检验记录日期为「${text(lab.date)}」，但测量时间「${raw}」的日期部分为「${inspection.observedDate}」。`,
        hint: '可能为跨日采样或日期填写错误；请对照报告原件核对，系统不会自动修改日期或时间。',
        records: [labRef(lab, reportById)],
        source: '当前成员快照 · labs（检验记录）· date / observedAt',
      }));
    }
  }

  for (const visit of visits) {
    if (!isValidISODate(visit.date)) continue;
    const mismatched: Report[] = [];
    for (const rid of linkedReportIds(visit)) {
      const report = reportById.get(rid);
      if (!report) continue;
      if (isValidISODate(report.date) && text(report.date) !== text(visit.date)) mismatched.push(report);
    }
    if (!mismatched.length) continue;
    const list = mismatched.map((r) => `「${text(r.title) || '未命名报告'}」${text(r.date)}`).join('、');
    out.push(makeFinding({
      id: `time:visit-report:${text(visit.id)}`,
      category: 'time',
      severity: 'check',
      title: '就诊与关联报告日期不一致',
      summary: `就诊日期为 ${text(visit.date)}，但关联报告日期为 ${list}。`,
      hint: '报告可能为复诊、外院资料或补录后关联，也可能是关联了错误的就诊；请核对关联关系，系统不会自动解除关联或改日期。',
      records: [visitRef(visit), ...mismatched.map((r) => reportRef(r))],
      source: '当前成员快照 · visits.reportId / reportIds ↔ reports.date',
    }));
  }

  const labsByReport = new Map<string, Lab[]>();
  for (const lab of labs) {
    const rid = text(lab.reportId);
    if (!rid) continue;
    const list = labsByReport.get(rid);
    if (list) list.push(lab);
    else labsByReport.set(rid, [lab]);
  }
  for (const [rid, linkedLabs] of labsByReport) {
    const report = reportById.get(rid);
    if (!report || !isValidISODate(report.date)) continue;
    const mismatched = linkedLabs.filter((lab) =>
      isValidISODate(lab.date) && text(lab.date) !== text(report.date));
    if (!mismatched.length) continue;
    const dates = Array.from(new Set(mismatched.map((lab) => text(lab.date))));
    out.push(makeFinding({
      id: `time:report-lab:${rid}`,
      category: 'time',
      severity: 'check',
      title: '检验日期与来源报告日期不一致',
      summary: `报告「${text(report.title) || '未命名报告'}」日期为 ${text(report.date)}，但关联的 ${mismatched.length} 条检验记录日期不同（${dates.join('、')}）。`,
      hint: '可能为补录、跨日复查或报告日期填写差异；请核对原始报告与检验记录，系统不会自动修改日期。',
      records: [reportRef(report), ...mismatched.map((lab) => labRef(lab, reportById))],
      source: '当前成员快照 · labs.reportId ↔ reports.date',
    }));
  }

  return out;
}

// ---------- 字段缺失/无效与引用 ----------

function missingFindings(
  visits: Visit[],
  reports: Report[],
  labs: Lab[],
  reportById: Map<string, Report>,
): QualityFinding[] {
  const out: QualityFinding[] = [];

  for (const visit of visits) {
    const missing: string[] = [];
    const invalid: string[] = [];
    if (!text(visit.date)) missing.push('日期');
    else if (!isValidISODate(visit.date)) invalid.push(`日期「${text(visit.date)}」`);
    if (!text(visit.hospital)) missing.push('医院');
    if (!text(visit.department)) missing.push('科室');
    if (!text(visit.visitType)) missing.push('就诊类型');
    if (missing.length || invalid.length) {
      const desc = [text(visit.date) || '日期未填', text(visit.hospital)].filter(Boolean).join(' · ');
      out.push(makeFinding({
        id: `missing:visit:${text(visit.id)}`,
        category: 'missing',
        severity: 'notice',
        title: '就诊记录字段缺失或无效',
        summary: `就诊记录（${desc}）${missing.length ? `缺少：${missing.join('、')}` : ''}${missing.length && invalid.length ? '；' : ''}${invalid.length ? `无效：${invalid.join('、')}` : ''}。`,
        hint: '缺失字段不影响查看，可到就诊详情补充；此处只提示，不会自动填充或修改。',
        records: [visitRef(visit)],
        source: '当前成员快照 · visits（就诊记录）',
      }));
    }
    const missingIds = linkedReportIds(visit).filter((rid) => !reportById.has(rid));
    if (missingIds.length) {
      out.push(makeFinding({
        id: `missing:visit-report-ref:${text(visit.id)}`,
        category: 'missing',
        severity: 'notice',
        title: '就诊关联的报告不存在',
        summary: `就诊记录（${text(visit.date) || '日期未填'}）关联的报告 ${missingIds.map((id) => `「${id}」`).join('、')} 不在当前成员的报告列表中。`,
        hint: '可能为导入不完整或报告已删除；请核对关联，系统不会自动移除。',
        records: [
          visitRef(visit),
          ...missingIds.map((id) => missingReportRef(`visits[${text(visit.id) || '未知'}].reportId / reportIds`, id)),
        ],
        source: '当前成员快照 · visits.reportId / reportIds → reports',
      }));
    }
  }

  for (const report of reports) {
    const missing: string[] = [];
    const invalid: string[] = [];
    if (!text(report.date)) missing.push('日期');
    else if (!isValidISODate(report.date)) invalid.push(`日期「${text(report.date)}」`);
    if (!text(report.title)) missing.push('名称');
    if (!text(report.hospital)) missing.push('医院');
    if (missing.length || invalid.length) {
      out.push(makeFinding({
        id: `missing:report:${text(report.id)}`,
        category: 'missing',
        severity: 'notice',
        title: '报告记录字段缺失或无效',
        summary: `报告「${text(report.title) || '未命名报告'}」（${text(report.date) || '日期未填'}）${missing.length ? `缺少：${missing.join('、')}` : ''}${missing.length && invalid.length ? '；' : ''}${invalid.length ? `无效：${invalid.join('、')}` : ''}。`,
        hint: '名称、日期和医院可以后在报告里补充；此处只提示，不会自动回填或修改。',
        records: [reportRef(report)],
        source: '当前成员快照 · reports（报告）',
      }));
    }
  }

  for (const lab of labs) {
    const missing: string[] = [];
    const invalid: string[] = [];
    if (!text(lab.date)) missing.push('日期');
    else if (!isValidISODate(lab.date)) invalid.push(`日期「${text(lab.date)}」`);
    if (!text(lab.name)) missing.push('项目名称');
    if (!isFiniteNumber(lab.value) && !text(lab.qualitative)) missing.push('结果');
    if (isFiniteNumber(lab.value) && !normUnit(lab.unit)) missing.push('单位');
    if (missing.length || invalid.length) {
      out.push(makeFinding({
        id: `missing:lab:${text(lab.id)}`,
        category: 'missing',
        severity: 'notice',
        title: '检验记录字段缺失或无效',
        summary: `检验记录（${analyteDisplayName(lab)} · ${text(lab.date) || '日期未填'}）${missing.length ? `缺少：${missing.join('、')}` : ''}${missing.length && invalid.length ? '；' : ''}${invalid.length ? `无效：${invalid.join('、')}` : ''}。`,
        hint: '缺失字段可在全部检验记录里补充或重新导入；此处只提示，不会自动填充或修改。',
        records: [labRef(lab, reportById)],
        source: '当前成员快照 · labs（检验记录）',
      }));
    }
  }

  const missingLabRefs = new Map<string, Lab[]>();
  for (const lab of labs) {
    const rid = text(lab.reportId);
    if (!rid || reportById.has(rid)) continue;
    const list = missingLabRefs.get(rid);
    if (list) list.push(lab);
    else missingLabRefs.set(rid, [lab]);
  }
  for (const [rid, group] of missingLabRefs) {
    out.push(makeFinding({
      id: `missing:lab-report-ref:${rid}`,
      category: 'missing',
      severity: 'notice',
      title: '检验记录引用的报告不存在',
      summary: `有 ${group.length} 条检验记录引用报告「${rid}」，该报告不在当前成员的报告列表中。`,
      hint: '可能为报告被删除或导入不完整；请核对来源报告，系统不会自动清空引用或修改记录。',
      records: [missingReportRef('reports', rid), ...group.map((lab) => labRef(lab, reportById))],
      source: '当前成员快照 · labs.reportId → reports',
    }));
  }

  return out;
}

// ---------- 附件核对（仅同源 /files/，绝不请求外部地址） ----------

export interface AttachmentEnv {
  origin: string;
  workspaceId?: string;
  profileId?: string;
}

export type AttachmentKind = 'inline' | 'local' | 'external' | 'unsupported' | 'invalid';

export interface AttachmentInspection {
  kind: AttachmentKind;
  valid: boolean;
  url?: string;
  mime?: string;
  reason: string;
}

const INLINE_ALLOWED_MIME = /^(?:image\/(?:jpeg|jpg|png|webp|gif|bmp|tiff)|application\/pdf)$/i;

/** 只接受同源 /files/ 路径；附带工作空间与当前成员参数，路径异常或越界一律不请求。 */
export function resolveAttachmentUrl(ref: string, env: AttachmentEnv): string | null {
  const raw = text(ref);
  if (!raw.startsWith('/files/')) return null;
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) return null;
  const origin = text(env?.origin);
  if (!origin) return null;
  let base: URL;
  let url: URL;
  try {
    base = new URL(origin);
    url = new URL(raw, base);
  } catch {
    return null;
  }
  if (url.origin !== base.origin) return null;
  if (!url.pathname.startsWith('/files/') || url.pathname === '/files/') return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (decoded.split('/').some((seg) => seg === '.' || seg === '..')) return null;
  const params = new URLSearchParams(url.search);
  const workspaceId = text(env.workspaceId);
  if (workspaceId) params.set('v', workspaceId);
  const profileId = text(env.profileId);
  if (profileId && profileId !== 'default') params.set('profile', profileId);
  const qs = params.toString();
  return url.pathname + (qs ? '?' + qs : '');
}

export function inspectAttachmentRef(ref: unknown, env: AttachmentEnv): AttachmentInspection | null {
  const raw = typeof ref === 'string' ? ref.trim() : '';
  if (!raw) return null;
  if (/^data:/i.test(raw)) {
    const header = /^data:([^;,]+)(;[^,]*)?,/i.exec(raw);
    if (!header) return { kind: 'invalid', valid: false, reason: '内嵌附件不是有效的 data URL' };
    const mime = header[1].toLowerCase();
    if (!INLINE_ALLOWED_MIME.test(mime)) {
      return { kind: 'invalid', valid: false, mime, reason: `内嵌附件类型不支持（${mime || '未知类型'}）` };
    }
    if (!(header[2] || '').toLowerCase().split(';').includes('base64')) {
      return { kind: 'invalid', valid: false, mime, reason: '内嵌附件不是 base64 编码的 data URL' };
    }
    const payload = raw.slice(header[0].length);
    if (payload.length < 16 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) {
      return { kind: 'invalid', valid: false, mime, reason: '内嵌附件内容为空或 base64 无效' };
    }
    return { kind: 'inline', valid: true, mime, reason: `内嵌 ${mime} 附件，格式有效（不发起网络请求）` };
  }
  if (/^(?:https?:)?\/\//i.test(raw)) {
    return { kind: 'external', valid: false, reason: '外部地址，未请求检查（不会访问外部站点）' };
  }
  if (raw.startsWith('/files/')) {
    const url = resolveAttachmentUrl(raw, env);
    if (!url) return { kind: 'invalid', valid: false, reason: '附件路径不在同源 /files/ 下或包含无效片段，未发起请求' };
    return { kind: 'local', valid: true, url, reason: '同源 /files/ 路径（带当前成员参数），待核对' };
  }
  return { kind: 'unsupported', valid: false, reason: '不是同源 /files/ 路径，未发起请求' };
}

export function describeAttachmentRef(ref: unknown): string {
  const raw = text(ref);
  if (!raw) return '（空）';
  if (/^data:/i.test(raw)) {
    const m = /^data:([^;,]+)/i.exec(raw);
    const kb = Math.max(1, Math.round((raw.length * 3) / 4 / 1024));
    return `内嵌 ${m ? m[1].toLowerCase() : 'data'} 附件（约 ${kb} KB）`;
  }
  return clip(raw, 120);
}

export interface AttachmentCheckTarget {
  id: string;
  reportId: string;
  reportLabel: string;
  reportDate: string;
  ref: string;
  displayRef: string;
  kind: AttachmentKind;
  url?: string;
  mime?: string;
  message: string;
  source: string;
  location: string;
  href?: string;
}

export type AttachmentCheckState = 'ok' | 'broken' | 'unverified' | 'skipped';

export interface AttachmentCheckResult extends AttachmentCheckTarget {
  state: AttachmentCheckState;
  statusText: string;
  httpStatus?: number;
}

export function collectAttachmentTargets(data: Snapshot, env: AttachmentEnv): AttachmentCheckTarget[] {
  const out: AttachmentCheckTarget[] = [];
  const reports = Array.isArray(data?.reports) ? data.reports : [];
  for (const report of reports) {
    const raw = typeof report.file === 'string' ? report.file : '';
    if (!raw.trim()) continue;
    const inspection = inspectAttachmentRef(raw, env);
    if (!inspection) continue;
    const loc = reportLocation(report);
    out.push({
      id: `attachment:${text(report.id)}`,
      reportId: text(report.id),
      reportLabel: reportSummary(report),
      reportDate: text(report.date),
      ref: raw,
      displayRef: describeAttachmentRef(raw),
      kind: inspection.kind,
      url: inspection.url,
      mime: inspection.mime,
      message: inspection.reason,
      source: `reports[${text(report.id) || '未知'}].file`,
      location: loc.text,
      href: loc.href,
    });
  }
  return out;
}

export interface VerifyAttachmentsOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  concurrency?: number;
}

type UrlOutcome = { state: 'ok' | 'broken' | 'unverified'; statusText: string; httpStatus?: number };

async function checkLocalAttachment(
  url: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<UrlOutcome> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const forwardAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', forwardAbort, { once: true });
  }
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'manual',
      signal: controller.signal,
    });
    try {
      const stream = res.body as { cancel?: () => Promise<void> } | null | undefined;
      const cancel = stream?.cancel;
      if (stream && typeof cancel === 'function') {
        void Promise.resolve(cancel.call(stream)).catch(() => {});
      }
    } catch {
      // 忽略取消响应体的异常，不影响本项判定。
    }
    const status = typeof res.status === 'number' ? res.status : 0;
    if (signal?.aborted) return { state: 'unverified', statusText: '检查已取消', httpStatus: status };
    if (res.type === 'opaqueredirect' || (status >= 300 && status < 400)) {
      return {
        state: 'unverified',
        statusText: `附件返回重定向（HTTP ${status || '未知'}），为避免访问外部地址未跟随，请人工核对`,
        httpStatus: status,
      };
    }
    if (status === 404 || status === 410) {
      return { state: 'broken', statusText: `附件不存在（HTTP ${status}）`, httpStatus: status };
    }
    if (res.ok) return { state: 'ok', statusText: `附件可访问（HTTP ${status}）`, httpStatus: status };
    if (status >= 500) return { state: 'unverified', statusText: `暂时无法确认（HTTP ${status}）`, httpStatus: status };
    return { state: 'broken', statusText: `无法读取附件（HTTP ${status || '未知'}）`, httpStatus: status };
  } catch (error) {
    if (signal?.aborted) return { state: 'unverified', statusText: '检查已取消' };
    if (timedOut) {
      return {
        state: 'unverified',
        statusText: `检查超时（${Math.round(timeoutMs / 100) / 10} 秒），未能确认`,
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    return { state: 'unverified', statusText: `无法确认（${message || '网络错误'}）` };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', forwardAbort);
  }
}

export async function verifyAttachments(
  targets: readonly AttachmentCheckTarget[],
  options: VerifyAttachmentsOptions = {},
): Promise<AttachmentCheckResult[]> {
  const timeoutMs = Math.max(50, options.timeoutMs ?? 8000);
  const concurrency = Math.max(1, Math.min(8, Math.floor(options.concurrency ?? 4)));
  const fetchImpl = options.fetchImpl ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : undefined);

  const uniqueUrls: string[] = [];
  const seenUrls = new Set<string>();
  for (const target of targets) {
    if (target.kind === 'local' && target.url && !seenUrls.has(target.url)) {
      seenUrls.add(target.url);
      uniqueUrls.push(target.url);
    }
  }
  const outcomes = new Map<string, UrlOutcome>();
  if (fetchImpl && uniqueUrls.length) {
    let cursor = 0;
    const worker = async () => {
      while (cursor < uniqueUrls.length) {
        const url = uniqueUrls[cursor++];
        outcomes.set(url, await checkLocalAttachment(url, fetchImpl, options.signal, timeoutMs));
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, uniqueUrls.length) }, () => worker()));
  }

  return targets.map((target): AttachmentCheckResult => {
    switch (target.kind) {
      case 'inline':
        return { ...target, state: 'ok', statusText: target.message || '内嵌附件格式有效（未发起网络请求）' };
      case 'invalid':
        return { ...target, state: 'broken', statusText: target.message || '附件路径或内容无效' };
      case 'external':
      case 'unsupported':
        return { ...target, state: 'skipped', statusText: target.message || '未发起请求' };
      case 'local': {
        if (!target.url) return { ...target, state: 'broken', statusText: '附件路径无效，未发起请求' };
        if (!fetchImpl) return { ...target, state: 'unverified', statusText: '当前环境无法核对附件（没有可用的请求能力）' };
        const outcome = outcomes.get(target.url);
        return {
          ...target,
          state: outcome?.state ?? 'unverified',
          statusText: outcome?.statusText ?? '未能确认（无结果）',
          httpStatus: outcome?.httpStatus,
        };
      }
    }
  });
}

export function attachmentFindings(results: readonly AttachmentCheckResult[]): QualityFinding[] {
  const out: QualityFinding[] = [];
  for (const result of results) {
    if (result.state === 'broken') {
      out.push(makeFinding({
        id: result.id,
        category: 'attachment',
        severity: 'check',
        title: result.kind === 'invalid' ? '附件路径或内容无效' : '附件失效',
        summary: `报告「${result.reportLabel}」的附件${result.statusText}。`,
        hint: '如为 /files/ 路径，请确认文件仍在档案目录且属于当前成员；也可能为迁移后丢失或路径录入错误。未确认或失效都不会自动删除报告或改写附件。',
        records: [{
          kind: 'report',
          id: result.reportId,
          title: result.reportLabel,
          detail: `附件：${result.displayRef} · ${result.statusText}`,
          source: result.source,
          location: result.location,
          href: result.href,
        }],
        source: '当前成员快照 · reports.file（附件）',
        location: result.location,
        href: result.href,
      }));
    } else if (result.state === 'unverified') {
      out.push(makeFinding({
        id: result.id,
        category: 'attachment',
        severity: 'notice',
        title: '附件暂时无法确认',
        summary: `报告「${result.reportLabel}」的附件未能确认：${result.statusText}。`,
        hint: '未确认不等于失效，可能是网络、权限或服务暂时不可用；请稍后重新检查或手动打开报告核对，不会自动修改记录。',
        records: [{
          kind: 'report',
          id: result.reportId,
          title: result.reportLabel,
          detail: `附件：${result.displayRef} · ${result.statusText}`,
          source: result.source,
          location: result.location,
          href: result.href,
        }],
        source: '当前成员快照 · reports.file（附件）',
        location: result.location,
        href: result.href,
      }));
    }
  }
  return out;
}

// ---------- 汇总入口 ----------

export type QualityCounts = Record<QualityCategory, number>;

export function emptyQualityCounts(): QualityCounts {
  return {
    duplicateVisit: 0,
    duplicateReport: 0,
    duplicateLab: 0,
    unit: 0,
    time: 0,
    missing: 0,
    attachment: 0,
  };
}

/** 同步检查：疑似重复、单位不一致、时间冲突、字段缺失/无效；不包含附件网络核对。 */
export function analyzeArchiveQuality(data: Snapshot): QualityFinding[] {
  const visits = Array.isArray(data?.visits) ? data.visits : [];
  const reports = Array.isArray(data?.reports) ? data.reports : [];
  const labs = Array.isArray(data?.labs) ? data.labs : [];
  const reportById = new Map<string, Report>(reports.map((report) => [text(report.id), report]));
  return sortQualityFindings([
    ...duplicateVisitFindings(visits),
    ...duplicateReportFindings(reports, labs),
    ...duplicateLabFindings(labs, reportById),
    ...unitFindings(labs, reportById),
    ...timeFindings(visits, labs, reportById),
    ...missingFindings(visits, reports, labs, reportById),
  ]);
}

export interface QualityCheckResult {
  checkedAt: number;
  snapshotVersion: string;
  memberLabel: string;
  findings: QualityFinding[];
  attachments: AttachmentCheckResult[];
  counts: QualityCounts;
}

export interface QualityCheckOptions extends VerifyAttachmentsOptions {
  memberLabel?: string;
  now?: () => number;
}

/** 手动触发的完整检查：本地同步检查 + 同源 /files/ 附件存在性核对；全程只读。 */
export async function runQualityCheck(
  data: Snapshot,
  env: AttachmentEnv,
  options: QualityCheckOptions = {},
): Promise<QualityCheckResult> {
  const { memberLabel, now, ...verifyOptions } = options;
  const targets = collectAttachmentTargets(data, env);
  const attachments = await verifyAttachments(targets, verifyOptions);
  const findings = sortQualityFindings([
    ...analyzeArchiveQuality(data),
    ...attachmentFindings(attachments),
  ]);
  const counts = emptyQualityCounts();
  for (const finding of findings) counts[finding.category] += 1;
  return {
    checkedAt: (now ?? Date.now)(),
    snapshotVersion: text(data?.snapshotVersion),
    memberLabel: text(memberLabel),
    findings,
    attachments,
    counts,
  };
}
