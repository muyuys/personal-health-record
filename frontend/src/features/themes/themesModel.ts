// 健康主题数据模型：自定义主题读取/写入、关联记录解析、时间线与搜索的纯函数。
// 自定义主题保存在当前成员档案的 data.organizer?.themes 数组里，关联一律使用记录真实 ID。
import type { Lab, Medication, Report, TodoItem, Visit, Vital } from '../../api/types';
import { reportLabelMap, sortReportsForPicker } from '../../lib/reportLabel';

export type ThemeLinkKind = 'visits' | 'reports' | 'labs' | 'vitals' | 'medications' | 'todos';

export interface ThemeLinks {
  visits: string[];
  reports: string[];
  labs: string[];
  vitals: string[];
  medications: string[];
  todos: string[];
}

export interface CustomTheme {
  id: string;
  name: string;
  summary: string;
  status: string;
  note: string;
  advice: string;
  nextPlan: string;
  links: ThemeLinks;
  createdAt: number;
  updatedAt: number;
}

/** 当前成员快照中与本页相关的部分（organizer 为其他组新增的顶层字段）。 */
export interface ThemeData {
  visits?: Visit[];
  reports?: Report[];
  labs?: Lab[];
  vitals?: Vital[];
  medications?: Medication[];
  todoItems?: TodoItem[];
  done?: Record<string, boolean>;
  organizer?: Record<string, unknown>;
  snapshotVersion?: string;
}

export const THEME_LINK_KINDS: { key: ThemeLinkKind; label: string }[] = [
  { key: 'visits', label: '就诊' },
  { key: 'reports', label: '报告' },
  { key: 'labs', label: '检验指标' },
  { key: 'vitals', label: '生命体征' },
  { key: 'medications', label: '用药' },
  { key: 'todos', label: '待办' },
];

const KIND_LABEL: Record<ThemeLinkKind, string> = {
  visits: '就诊',
  reports: '报告',
  labs: '检验指标',
  vitals: '生命体征',
  medications: '用药',
  todos: '待办',
};

const LINK_ALIASES: Record<ThemeLinkKind, string[]> = {
  visits: ['visits', 'visitIds', 'visit'],
  reports: ['reports', 'reportIds', 'report'],
  labs: ['labs', 'labIds', 'lab'],
  vitals: ['vitals', 'vitalIds', 'vital'],
  medications: ['medications', 'medicationIds', 'medIds', 'meds', 'medication', 'med'],
  todos: ['todos', 'todoIds', 'todo'],
};

function clean(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).trim();
  return '';
}

function finiteNumber(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function rows<T>(value: T[] | undefined | null): T[] {
  return Array.isArray(value) ? value : [];
}

function stringList(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  const items = Array.isArray(value) ? value : [value];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    let id = '';
    if (typeof item === 'string' || typeof item === 'number') id = clean(item);
    else if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      id = clean(obj.id ?? obj.refId ?? obj.value);
    }
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export function emptyThemeLinks(): ThemeLinks {
  return { visits: [], reports: [], labs: [], vitals: [], medications: [], todos: [] };
}

export function cloneThemeLinks(links?: Partial<ThemeLinks> | null): ThemeLinks {
  const out = emptyThemeLinks();
  if (!links) return out;
  for (const { key } of THEME_LINK_KINDS) out[key] = stringList(links[key]);
  return out;
}

function kindFromToken(token: string): ThemeLinkKind | '' {
  const value = token.trim().toLowerCase();
  if (!value) return '';
  for (const { key } of THEME_LINK_KINDS) {
    if (value === key || LINK_ALIASES[key].includes(value) || value === KIND_LABEL[key]) return key;
  }
  if (value === 'med' || value === 'medicine') return 'medications';
  if (value === 'todoitem' || value === 'todoitems') return 'todos';
  return '';
}

function readLinks(raw: Record<string, unknown>): ThemeLinks {
  const nested = raw.links && typeof raw.links === 'object' && !Array.isArray(raw.links)
    ? raw.links as Record<string, unknown>
    : {};
  const out = emptyThemeLinks();
  for (const { key } of THEME_LINK_KINDS) {
    const ids: string[] = [];
    for (const source of [raw, nested]) {
      for (const alias of LINK_ALIASES[key]) {
        if (alias in source) ids.push(...stringList(source[alias]));
      }
    }
    out[key] = stringList(ids);
  }
  const refsSources: unknown[] = [
    raw.refs,
    raw.references,
    nested.refs,
    Array.isArray(raw.links) ? raw.links : undefined,
  ];
  for (const refs of refsSources) {
    if (!Array.isArray(refs)) continue;
    for (const ref of refs) {
      if (!ref || typeof ref !== 'object') continue;
      const obj = ref as Record<string, unknown>;
      const kind = kindFromToken(clean(obj.kind ?? obj.type ?? obj.category));
      const id = clean(obj.id ?? obj.refId ?? obj.value);
      if (!kind || !id) continue;
      if (!out[kind].includes(id)) out[kind].push(id);
    }
  }
  return out;
}

function normalizeTheme(raw: unknown, fallbackId: string): CustomTheme | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = clean(obj.id ?? obj.themeId ?? obj.key) || fallbackId;
  if (!id) return null;
  const createdAt = finiteNumber(obj.createdAt ?? obj.created_at);
  return {
    id,
    name: clean(obj.name ?? obj.title ?? obj.label) || '未命名主题',
    summary: clean(obj.summary ?? obj.head ?? obj.description ?? obj.desc),
    status: clean(obj.status) || 'active',
    note: clean(obj.note ?? obj.userNote ?? obj.remark),
    advice: clean(obj.advice ?? obj.doctorAdvice ?? obj.doctorAdviceText),
    nextPlan: clean(obj.nextPlan ?? obj.nextArrangement ?? obj.plan ?? obj.next),
    links: readLinks(obj),
    createdAt,
    updatedAt: finiteNumber(obj.updatedAt ?? obj.updated_at) || createdAt,
  };
}

/** 只读取当前成员快照中的自定义主题；缺失或损坏时返回空数组。 */
export function readCustomThemes(data: ThemeData | null | undefined): CustomTheme[] {
  const rawThemes = data?.organizer?.themes;
  if (!Array.isArray(rawThemes)) return [];
  const out: CustomTheme[] = [];
  const seen = new Set<string>();
  rawThemes.forEach((raw, index) => {
    const theme = normalizeTheme(raw, `theme-${index + 1}`);
    if (!theme || seen.has(theme.id)) return;
    seen.add(theme.id);
    out.push(theme);
  });
  return out;
}

export function newThemeId(): string {
  return 'theme-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

export interface CustomThemeInput {
  name: string;
  summary?: string;
  status?: string;
  note?: string;
  advice?: string;
  nextPlan?: string;
  links?: Partial<ThemeLinks> | null;
}

export function makeCustomTheme(
  input: CustomThemeInput,
  existing?: Pick<CustomTheme, 'id' | 'createdAt'>,
  now = Date.now(),
): CustomTheme {
  return {
    id: existing?.id || newThemeId(),
    name: clean(input.name) || '未命名主题',
    summary: clean(input.summary),
    status: clean(input.status) || 'active',
    note: clean(input.note),
    advice: clean(input.advice),
    nextPlan: clean(input.nextPlan),
    links: cloneThemeLinks(input.links),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
}

export function upsertTheme(themes: readonly CustomTheme[], theme: CustomTheme): CustomTheme[] {
  return themes.some((item) => item.id === theme.id)
    ? themes.map((item) => (item.id === theme.id ? theme : item))
    : [...themes, theme];
}

export function removeTheme(themes: readonly CustomTheme[], id: string): CustomTheme[] {
  return themes.filter((item) => item.id !== id);
}

export function unlinkThemeRecord(
  themes: readonly CustomTheme[],
  themeId: string,
  kind: ThemeLinkKind,
  refId: string,
  now = Date.now(),
): CustomTheme[] {
  return themes.map((theme) => {
    if (theme.id !== themeId) return theme;
    const links = cloneThemeLinks(theme.links);
    links[kind] = (links[kind] || []).filter((id) => id !== refId);
    return { ...theme, links, updatedAt: now };
  });
}

export interface ThemeRecordLine {
  label: string;
  value: string;
}

export interface ThemeRecordItem {
  kind: ThemeLinkKind;
  kindLabel: string;
  id: string;
  date: string;
  time: string;
  createdAt: number;
  title: string;
  /** 选择器中的可区分单行标签（重复标题会附序号） */
  label: string;
  summary: string;
  lines: ThemeRecordLine[];
  searchText: string;
  advice: string;
  dueDate: string;
}

export interface ThemeRecordIndex {
  byKind: Record<ThemeLinkKind, ThemeRecordItem[]>;
  byRef: Map<string, ThemeRecordItem>;
}

export function themeRefKey(kind: ThemeLinkKind, id: string): string {
  return kind + ':' + id;
}

interface RecordDraft {
  kind: ThemeLinkKind;
  id: string;
  date: string;
  time: string;
  createdAt: number;
  title: string;
  labelBase: string;
  summary: string;
  lines: ThemeRecordLine[];
  searchText: string;
  advice: string;
  dueDate: string;
}

function pushLine(lines: ThemeRecordLine[], label: string, value: unknown): void {
  const text = clean(value);
  if (text) lines.push({ label, value: text });
}

function finalizeDrafts(drafts: RecordDraft[]): ThemeRecordItem[] {
  const totals = new Map<string, number>();
  for (const draft of drafts) {
    const key = draft.labelBase.toLowerCase();
    totals.set(key, (totals.get(key) || 0) + 1);
  }
  const seen = new Map<string, number>();
  return drafts.map((draft) => {
    const key = draft.labelBase.toLowerCase();
    const total = totals.get(key) || 1;
    const index = (seen.get(key) || 0) + 1;
    seen.set(key, index);
    const suffix = total > 1 ? `（第 ${index}/${total} 条）` : '';
    return {
      kind: draft.kind,
      kindLabel: KIND_LABEL[draft.kind],
      id: draft.id,
      date: draft.date,
      time: draft.time,
      createdAt: draft.createdAt,
      title: draft.title + suffix,
      label: draft.labelBase + suffix,
      summary: draft.summary,
      lines: draft.lines,
      searchText: draft.searchText,
      advice: draft.advice,
      dueDate: draft.dueDate,
    };
  });
}

function buildVisits(visits: Visit[]): ThemeRecordItem[] {
  const sorted = visits.filter((v) => clean(v?.id)).slice().sort((a, b) =>
    clean(b.date).localeCompare(clean(a.date))
    || finiteNumber(b.createdAt) - finiteNumber(a.createdAt)
    || clean(a.id).localeCompare(clean(b.id)));
  const drafts = sorted.map<RecordDraft>((v) => {
    const date = clean(v.date);
    const title = [clean(v.department), clean(v.hospital)].filter(Boolean).join(' · ') || clean(v.visitType) || '就诊记录';
    const doctor = clean(v.doctor);
    const keyText = clean(v.diagnosis) || clean(v.chief) || clean(v.summary);
    const labelBase = [date || '日期未确认', title, doctor ? `医生 ${doctor}` : '', keyText].filter(Boolean).join('　·　');
    const lines: ThemeRecordLine[] = [];
    pushLine(lines, '日期', date || '未记录');
    pushLine(lines, '类型', v.visitType);
    pushLine(lines, '医院', v.hospital);
    pushLine(lines, '科室', v.department);
    pushLine(lines, '医生', doctor);
    pushLine(lines, '主诉', v.chief);
    pushLine(lines, '诊断', v.diagnosis);
    pushLine(lines, '记录内容', v.summary);
    pushLine(lines, '医嘱 / 备注', v.note);
    return {
      kind: 'visits',
      id: clean(v.id),
      date,
      time: '',
      createdAt: finiteNumber(v.createdAt),
      title,
      labelBase,
      summary: [date || '日期未确认', clean(v.visitType), clean(v.department), clean(v.hospital), doctor ? `医生 ${doctor}` : '', keyText]
        .filter(Boolean)
        .join(' · '),
      lines,
      searchText: [v.id, v.date, v.visitType, v.department, v.hospital, v.doctor, v.chief, v.diagnosis, v.summary, v.note]
        .map(clean)
        .join(' ')
        .toLowerCase(),
      advice: clean(v.note),
      dueDate: '',
    };
  });
  return finalizeDrafts(drafts);
}

function buildReports(reports: Report[], labs: Lab[]): ThemeRecordItem[] {
  const sorted = sortReportsForPicker(reports.filter((r) => clean(r?.id)) as Report[]);
  const entries = reportLabelMap(sorted, labs);
  const namesByReport = new Map<string, string[]>();
  for (const lab of labs) {
    const rid = clean(lab?.reportId);
    if (!rid) continue;
    const name = clean(lab.stdName) || clean(lab.name);
    if (!name) continue;
    const list = namesByReport.get(rid) || [];
    if (!list.includes(name)) list.push(name);
    namesByReport.set(rid, list);
  }
  return sorted.map<ThemeRecordItem>((r) => {
    const id = clean(r.id);
    const entry = entries.get(id);
    const date = clean(r.date);
    const title = entry?.titleWithIndex || clean(r.title) || '未命名报告';
    const names = namesByReport.get(id) || [];
    const resultCount = entry?.resultCount ?? 0;
    const label = entry?.label || `${date || '日期待确认'}　${clean(r.title) || '未命名报告'}　·　${clean(r.hospital) || '医院未填'}　·　${clean(r.specimen) || '样本未填'}　·　${resultCount} 项结果`;
    const lines: ThemeRecordLine[] = [];
    pushLine(lines, '日期', date || '未记录');
    pushLine(lines, '报告名称', clean(r.title));
    pushLine(lines, '医院', r.hospital);
    pushLine(lines, '类别', r.panel);
    pushLine(lines, '样本', r.specimen);
    pushLine(lines, '结果数', resultCount ? `${resultCount} 项` : '');
    pushLine(lines, '关联检验', names.length > 8 ? `${names.slice(0, 8).join('、')} 等 ${names.length} 项` : names.join('、'));
    pushLine(lines, '备注', r.note);
    pushLine(lines, '原件', r.file ? '已保存原件' : '未添加原件');
    return {
      kind: 'reports',
      kindLabel: KIND_LABEL.reports,
      id,
      date,
      time: '',
      createdAt: finiteNumber(r.createdAt),
      title,
      label,
      summary: [date || '日期待确认', clean(r.hospital), clean(r.panel), clean(r.specimen), `${resultCount} 项结果`]
        .filter(Boolean)
        .join(' · '),
      lines,
      searchText: [id, r.date, r.title, r.hospital, r.panel, r.specimen, r.note, ...names].map(clean).join(' ').toLowerCase(),
      advice: '',
      dueDate: '',
    };
  });
}

function labValueText(l: Lab): string {
  const value = l.value;
  const numberText = typeof value === 'number' && Number.isFinite(value)
    ? `${l.comparator || ''}${Number(value.toPrecision(10))}`
    : '';
  const raw = numberText || clean(l.qualitative) || '未记录';
  return `${raw}${clean(l.unit) ? ' ' + clean(l.unit) : ''}`;
}

function labRangeText(l: Lab): string {
  const low = typeof l.low === 'number' && Number.isFinite(l.low) ? Number(l.low.toPrecision(10)) : null;
  const high = typeof l.high === 'number' && Number.isFinite(l.high) ? Number(l.high.toPrecision(10)) : null;
  if (low === null && high === null) return '';
  return `${low === null ? '—' : low} – ${high === null ? '—' : high}`;
}

function labFlagText(flag: string): string {
  if (flag === 'H') return '偏高';
  if (flag === 'L') return '偏低';
  return clean(flag);
}

function buildLabs(labs: Lab[], reports: Report[]): ThemeRecordItem[] {
  const reportTitles = new Map<string, string>();
  for (const report of reports) {
    const rid = clean(report?.id);
    if (rid) reportTitles.set(rid, clean(report.title) || '未命名报告');
  }
  const sorted = labs.filter((l) => clean(l?.id)).slice().sort((a, b) =>
    clean(b.date).localeCompare(clean(a.date))
    || (clean(a.stdName) || clean(a.name)).localeCompare(clean(b.stdName) || clean(b.name), 'zh')
    || clean(a.id).localeCompare(clean(b.id)));
  const drafts = sorted.map<RecordDraft>((l) => {
    const date = clean(l.date);
    const title = clean(l.stdName) || clean(l.name) || '检验指标';
    const result = labValueText(l);
    const category = clean(l.stdCategory) || clean(l.category);
    const source = clean(l.source);
    const reportTitle = reportTitles.get(clean(l.reportId)) || '';
    const labelBase = [date || '日期未确认', title, result, category, source].filter(Boolean).join('　·　');
    const lines: ThemeRecordLine[] = [];
    pushLine(lines, '日期', date || '未记录');
    pushLine(lines, '分类', category);
    if (clean(l.name) && clean(l.name) !== title) pushLine(lines, '原始项目名', l.name);
    pushLine(lines, '结果', result);
    pushLine(lines, '参考范围', labRangeText(l));
    pushLine(lines, '提示', labFlagText(l.flag));
    pushLine(lines, '来源', source);
    pushLine(lines, '关联报告', reportTitle);
    pushLine(lines, '备注', l.note);
    return {
      kind: 'labs',
      id: clean(l.id),
      date,
      time: clean(l.observedAt),
      createdAt: 0,
      title,
      labelBase,
      summary: [date || '日期未确认', result, category, source].filter(Boolean).join(' · '),
      lines,
      searchText: [l.id, l.date, l.name, l.stdName, l.category, l.stdCategory, l.value, l.unit, l.qualitative, l.flag, l.source, l.note, reportTitle]
        .map(clean)
        .join(' ')
        .toLowerCase(),
      advice: '',
      dueDate: '',
    };
  });
  return finalizeDrafts(drafts);
}

type VitalNumericKey = 'systolic' | 'diastolic' | 'pulse' | 'temperature' | 'spo2' | 'glucose';
const VITAL_FIELDS: { key: VitalNumericKey; label: string; unit: string }[] = [
  { key: 'systolic', label: '收缩压', unit: 'mmHg' },
  { key: 'diastolic', label: '舒张压', unit: 'mmHg' },
  { key: 'pulse', label: '心率', unit: '次/分' },
  { key: 'temperature', label: '体温', unit: '℃' },
  { key: 'spo2', label: '血氧饱和度', unit: '%' },
  { key: 'glucose', label: '血糖', unit: 'mmol/L' },
];
const GLUCOSE_TAG_LABEL: Record<string, string> = { fasting: '空腹', post2h: '餐后2h', random: '随机' };

function vitalNumber(v: Vital, key: VitalNumericKey): number | null {
  const value = v[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function buildVitals(vitals: Vital[]): ThemeRecordItem[] {
  const sorted = vitals.filter((v) => clean(v?.id)).slice().sort((a, b) =>
    clean(b.date).localeCompare(clean(a.date))
    || clean(b.measuredTime).localeCompare(clean(a.measuredTime))
    || finiteNumber(b.createdAt) - finiteNumber(a.createdAt)
    || clean(a.id).localeCompare(clean(b.id)));
  const drafts = sorted.map<RecordDraft>((v) => {
    const date = clean(v.date);
    const time = clean(v.measuredTime);
    const values: { label: string; text: string }[] = [];
    const lines: ThemeRecordLine[] = [];
    pushLine(lines, '日期', date || '未记录');
    pushLine(lines, '测量时间', time || '未记录测量时间');
    const systolic = vitalNumber(v, 'systolic');
    const diastolic = vitalNumber(v, 'diastolic');
    if (systolic !== null || diastolic !== null) {
      const bp = `${systolic === null ? '—' : systolic}/${diastolic === null ? '—' : diastolic} mmHg`;
      values.push({ label: '血压', text: bp });
      pushLine(lines, '血压', bp);
    }
    for (const field of VITAL_FIELDS) {
      if (field.key === 'systolic' || field.key === 'diastolic') continue;
      const value = vitalNumber(v, field.key);
      if (value === null) continue;
      let text = `${value}${field.unit}`;
      if (field.key === 'glucose' && clean(v.glucoseTag)) {
        const tag = GLUCOSE_TAG_LABEL[clean(v.glucoseTag)] || clean(v.glucoseTag);
        text += `（${tag}）`;
      }
      values.push({ label: field.label, text });
      pushLine(lines, field.label, text);
    }
    pushLine(lines, '备注', v.note);
    const title = '生命体征';
    const valueText = values.map((item) => `${item.label} ${item.text}`).join(' / ');
    const labelBase = [date || '日期未确认', time || '时间未知', valueText || '未记录数值', clean(v.note)]
      .filter(Boolean)
      .join('　·　');
    return {
      kind: 'vitals',
      id: clean(v.id),
      date,
      time,
      createdAt: finiteNumber(v.createdAt),
      title,
      labelBase,
      summary: [date || '日期未确认', time || '时间未知', valueText].filter(Boolean).join(' · '),
      lines,
      searchText: [v.id, v.date, v.measuredTime, v.note, v.systolic, v.diastolic, v.pulse, v.temperature, v.spo2, v.glucose, v.glucoseTag, valueText]
        .map(clean)
        .join(' ')
        .toLowerCase(),
      advice: '',
      dueDate: '',
    };
  });
  return finalizeDrafts(drafts);
}

const MED_STATUS_TEXT: Record<string, string> = { active: '在服', stopped: '已停', unknown: '待确认' };

function buildMedications(meds: Medication[]): ThemeRecordItem[] {
  const sorted = meds.filter((m) => clean(m?.id)).slice().sort((a, b) =>
    clean(b.startDate).localeCompare(clean(a.startDate))
    || finiteNumber(b.createdAt) - finiteNumber(a.createdAt)
    || clean(a.id).localeCompare(clean(b.id)));
  const drafts = sorted.map<RecordDraft>((m) => {
    const date = clean(m.startDate);
    const title = clean(m.name) || '用药';
    const status = MED_STATUS_TEXT[clean(m.status)] || clean(m.status);
    const labelBase = [
      title,
      clean(m.dose),
      clean(m.frequency),
      clean(m.route),
      date ? `开始 ${date}` : '',
      status,
      clean(m.purpose),
    ].filter(Boolean).join('　·　');
    const lines: ThemeRecordLine[] = [];
    pushLine(lines, '名称', title);
    pushLine(lines, '剂量', m.dose);
    pushLine(lines, '频次', m.frequency);
    pushLine(lines, '途径', m.route);
    pushLine(lines, '状态', status);
    pushLine(lines, '开始日期', date);
    pushLine(lines, '结束日期', m.endDate);
    pushLine(lines, '用途', m.purpose);
    pushLine(lines, '备注', m.note);
    return {
      kind: 'medications',
      id: clean(m.id),
      date,
      time: '',
      createdAt: finiteNumber(m.createdAt),
      title,
      labelBase,
      summary: [date || '开始日期未记录', clean(m.dose), clean(m.frequency), clean(m.route), status].filter(Boolean).join(' · '),
      lines,
      searchText: [m.id, m.name, m.dose, m.frequency, m.route, m.startDate, m.endDate, m.purpose, m.status, m.note]
        .map(clean)
        .join(' ')
        .toLowerCase(),
      advice: '',
      dueDate: '',
    };
  });
  return finalizeDrafts(drafts);
}

const FOLLOW_TYPE_TEXT: Record<string, string> = { visit: '复诊', exam: '定期检查', lab: '复查化验', other: '其他' };

function buildTodos(todos: TodoItem[], done: Record<string, boolean>): ThemeRecordItem[] {
  const sorted = todos.filter((t) => clean(t?.id)).slice().sort((a, b) =>
    clean(a.dueDate).localeCompare(clean(b.dueDate))
    || finiteNumber(b.createdAt) - finiteNumber(a.createdAt)
    || clean(a.id).localeCompare(clean(b.id)));
  const drafts = sorted.map<RecordDraft>((t) => {
    const id = clean(t.id);
    const title = clean(t.text) || '待办';
    const dueDate = clean(t.dueDate);
    const group = clean(t.groupName) || '我新增的待办';
    const typeText = FOLLOW_TYPE_TEXT[clean(t.followType)] || clean(t.followType);
    const statusText = done[id] ? '已完成' : '未完成';
    const labelBase = [title, group, dueDate ? `到期 ${dueDate}` : '未定日期', clean(t.meta), statusText]
      .filter(Boolean)
      .join('　·　');
    const lines: ThemeRecordLine[] = [];
    pushLine(lines, '内容', title);
    pushLine(lines, '分组', group);
    pushLine(lines, '类型', typeText);
    pushLine(lines, '到期日', dueDate || '未定日期');
    pushLine(lines, '补充说明', t.meta);
    pushLine(lines, '状态', statusText);
    return {
      kind: 'todos',
      id,
      date: dueDate,
      time: '',
      createdAt: finiteNumber(t.createdAt),
      title,
      labelBase,
      summary: [group, dueDate ? `到期 ${dueDate}` : '未定日期', typeText, statusText].filter(Boolean).join(' · '),
      lines,
      searchText: [id, t.text, t.groupName, t.meta, t.dueDate, t.followType, typeText, statusText]
        .map(clean)
        .join(' ')
        .toLowerCase(),
      advice: '',
      dueDate,
    };
  });
  return finalizeDrafts(drafts);
}

export function buildThemeRecordIndex(data: ThemeData | null | undefined): ThemeRecordIndex {
  const allLabs = rows(data?.labs);
  const allReports = rows(data?.reports);
  const byKind: Record<ThemeLinkKind, ThemeRecordItem[]> = {
    visits: buildVisits(rows(data?.visits)),
    reports: buildReports(allReports, allLabs),
    labs: buildLabs(allLabs, allReports),
    vitals: buildVitals(rows(data?.vitals)),
    medications: buildMedications(rows(data?.medications)),
    todos: buildTodos(rows(data?.todoItems), data?.done || {}),
  };
  const byRef = new Map<string, ThemeRecordItem>();
  for (const { key } of THEME_LINK_KINDS) {
    for (const item of byKind[key]) {
      const ref = themeRefKey(key, item.id);
      if (!byRef.has(ref)) byRef.set(ref, item);
    }
  }
  return { byKind, byRef };
}

export interface ResolvedThemeLink {
  kind: ThemeLinkKind;
  kindLabel: string;
  id: string;
  missing: boolean;
  record?: ThemeRecordItem;
}

export function resolveThemeLinks(
  theme: CustomTheme,
  index: ThemeRecordIndex,
): Record<ThemeLinkKind, ResolvedThemeLink[]> {
  const out = {} as Record<ThemeLinkKind, ResolvedThemeLink[]>;
  for (const { key, label } of THEME_LINK_KINDS) {
    const ids = Array.isArray(theme.links?.[key]) ? theme.links[key] : [];
    out[key] = ids.map((id) => {
      const record = index.byRef.get(themeRefKey(key, id));
      return { kind: key, kindLabel: label, id, missing: !record, record };
    });
  }
  return out;
}

export function themeTimeline(theme: CustomTheme, index: ThemeRecordIndex): ResolvedThemeLink[] {
  const resolved = resolveThemeLinks(theme, index);
  const all = THEME_LINK_KINDS.flatMap(({ key }) => resolved[key]);
  return all.sort((a, b) => {
    const dateA = a.record?.date || '';
    const dateB = b.record?.date || '';
    if (dateA !== dateB) {
      if (!dateA) return 1;
      if (!dateB) return -1;
      return dateB.localeCompare(dateA);
    }
    const createdA = a.record?.createdAt || 0;
    const createdB = b.record?.createdAt || 0;
    if (createdA !== createdB) return createdB - createdA;
    return a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id);
  });
}

export function themeSearchHaystack(theme: CustomTheme, index: ThemeRecordIndex): string {
  const parts: string[] = [theme.id, theme.name, theme.summary, theme.note, theme.advice, theme.nextPlan, theme.status];
  const resolved = resolveThemeLinks(theme, index);
  for (const { key, label } of THEME_LINK_KINDS) {
    for (const link of resolved[key]) {
      parts.push(label, link.id);
      if (link.missing || !link.record) {
        parts.push('失效引用');
        continue;
      }
      const record = link.record;
      parts.push(record.title, record.label, record.summary, record.searchText);
      for (const line of record.lines) parts.push(line.label, line.value);
    }
  }
  return parts.map(clean).join(' ').toLowerCase();
}

export function customThemeMatches(theme: CustomTheme, index: ThemeRecordIndex, query: string): boolean {
  const q = clean(query).toLowerCase();
  return !q || themeSearchHaystack(theme, index).includes(q);
}
