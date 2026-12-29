// 助手快捷任务：按任务类型从当前快照挑选真实记录引用，并构造明确约束的中文提问。
import type { Lab, Medication, Snapshot, Vital } from '../../api/types';
import { readCustomThemes } from '../themes/themesModel';
import { medEventsFromOrganizer } from '../meds/medEvents';
import { effectiveMedStatusLabel, getActiveMedications } from '../meds/medLifecycle';
import { availableReportYears, buildAnnualHealthReport } from './annualReportModel';

export type AiQuickTaskId =
  | 'recent_changes'
  | 'prep_visit'
  | 'extract_visit'
  | 'review_theme'
  | 'annual_report'
  | 'check_completeness';

export interface AiQuickTaskDef {
  id: AiQuickTaskId;
  title: string;
  desc: string;
}

export const AI_QUICK_TASKS: AiQuickTaskDef[] = [
  { id: 'recent_changes', title: '最近有什么变化', desc: '汇总近期就诊、检验、用药与体征的变化' },
  { id: 'prep_visit', title: '帮我准备复诊', desc: '根据近期记录整理复诊问题与需携带资料' },
  { id: 'extract_visit', title: '整理这次就诊', desc: '把一次就诊记录整理成结构化草稿' },
  { id: 'review_theme', title: '回顾某个健康主题', desc: '围绕一个健康主题回顾关联记录与后续计划' },
  { id: 'annual_report', title: '生成年度健康报告', desc: '按年份汇总就诊、报告、检验与用药情况' },
  { id: 'check_completeness', title: '检查资料是否完整', desc: '找出缺失原件或关键字段不完整的记录' },
];

export interface QuickTaskPayload {
  question: string;
  refs: { kind: string; id: string }[];
  note: string;
}

interface Candidate {
  kind: string;
  id: string;
  date: string;
  desc: string;
}

type PickedCandidate = Omit<Candidate, 'kind'>;

const KIND_LABELS: Record<string, string> = {
  visits: '就诊',
  reports: '报告',
  labs: '检验',
  vitals: '体征',
  medications: '用药',
  todos: '待办',
  weights: '体重',
  symptoms: '症状',
  allergies: '过敏史',
  familyHistory: '家族史',
};

const CONSTRAINTS = [
  '【回答约束】',
  '1. 必须标注来源编号：每条结论后注明引用的记录编号（即上文列出的真实记录 ID）。',
  '2. 不臆造未记录的数值、日期、诊断或结论；档案中没有的信息要明确说明“未记录”。',
  '3. 涉及档案修改（新增、修改或删除任何记录）的建议，必须先列出拟修改内容并请用户确认，不得假定已修改。',
].join('\n');

function clean(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function rows<T>(value: readonly T[] | undefined | null): T[] {
  return Array.isArray(value) ? value.slice() : [];
}

function yearFromDate(value: unknown): string {
  const match = /^(\d{4})/.exec(clean(value));
  return match ? match[1] : '';
}

function isAbnormalFlag(flag: unknown): boolean {
  const text = clean(flag).toLowerCase();
  if (!text) return false;
  return !['n', 'normal', '正常', '阴性', '-', '—'].includes(text);
}

function labValueText(l: Lab): string {
  const value = l.value;
  const num = typeof value === 'number' && Number.isFinite(value)
    ? `${l.comparator || ''}${Number(value.toPrecision(10))}`
    : '';
  const raw = num || clean(l.qualitative) || '未记录';
  return raw + (clean(l.unit) ? ' ' + clean(l.unit) : '');
}

function vitalText(v: Vital): string {
  const parts: string[] = [];
  const push = (label: string, value: number | null | undefined, unit: string) => {
    if (typeof value === 'number' && Number.isFinite(value)) parts.push(`${label} ${value}${unit}`);
  };
  const systolic = typeof v.systolic === 'number' && Number.isFinite(v.systolic) ? v.systolic : null;
  const diastolic = typeof v.diastolic === 'number' && Number.isFinite(v.diastolic) ? v.diastolic : null;
  if (systolic !== null || diastolic !== null) {
    parts.push(`血压 ${systolic === null ? '—' : systolic}/${diastolic === null ? '—' : diastolic} mmHg`);
  }
  push('心率', v.pulse, ' 次/分');
  push('体温', v.temperature, ' ℃');
  push('血氧', v.spo2, '%');
  push('血糖', v.glucose, ' mmol/L');
  return parts.join('，') || '未记录数值';
}

function medStatusText(
  med: Pick<Medication, 'id' | 'status'> | { id?: string; status?: unknown },
  medEvents: ReturnType<typeof medEventsFromOrganizer>,
): string {
  return effectiveMedStatusLabel(
    { id: clean(med?.id), status: clean(med?.status) as Medication['status'] },
    medEvents,
  );
}

function shiftDate(date: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(clean(date));
  if (!match) return '';
  const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days);
  const dt = new Date(time);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function pickRecent<T>(
  items: T[],
  getDate: (item: T) => string,
  getId: (item: T) => string,
  describe: (item: T) => string,
  limit: number,
  cutoff: string,
): PickedCandidate[] {
  const sorted = items
    .filter((item) => clean(getId(item)))
    .slice()
    .sort((a, b) => clean(getDate(b)).localeCompare(clean(getDate(a))) || clean(getId(a)).localeCompare(clean(getId(b))));
  const inWindow = sorted.filter((item) => {
    const date = clean(getDate(item));
    return Boolean(cutoff && date && date >= cutoff);
  });
  const source = inWindow.length ? inWindow : sorted;
  return source.slice(0, limit).map((item) => ({
    id: clean(getId(item)),
    date: clean(getDate(item)),
    desc: describe(item),
  }));
}

function buildNote(refs: QuickTaskPayload['refs']): string {
  if (!refs.length) {
    return '未找到可引用的相关记录；提问仍要求标注来源编号、不臆造未记录数值，涉及档案修改需用户确认。';
  }
  const counts = new Map<string, number>();
  for (const ref of refs) counts.set(ref.kind, (counts.get(ref.kind) || 0) + 1);
  const summary = Array.from(counts.entries())
    .map(([kind, count]) => `${KIND_LABELS[kind] || kind} ${count}`)
    .join('、');
  return `已关联 ${refs.length} 条真实记录（${summary}）；回答必须标注来源编号、不臆造未记录数值，涉及档案修改需用户确认。`;
}

function assemble(intro: string[], context: string[], candidates: Candidate[], emptyHint: string): QuickTaskPayload {
  const seen = new Set<string>();
  const valid = candidates.filter((candidate) => {
    const id = clean(candidate.id);
    if (!id) return false;
    const key = candidate.kind + '|' + id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const refs: QuickTaskPayload['refs'] = valid.map((candidate) => ({
    kind: candidate.kind,
    id: clean(candidate.id),
  }));

  const lines: string[] = [...intro];
  if (context.length) {
    lines.push('', '【背景信息】', ...context);
  }
  lines.push('', '【可引用记录】');
  if (valid.length) {
    for (const candidate of valid) {
      const label = KIND_LABELS[candidate.kind] || candidate.kind;
      lines.push(
        `- [${label}] 编号：${clean(candidate.id)}｜日期：${clean(candidate.date) || '未记录'}｜${candidate.desc}`,
      );
    }
  } else {
    lines.push(emptyHint);
  }
  lines.push('', CONSTRAINTS);
  return { question: lines.join('\n'), refs, note: buildNote(refs) };
}

function buildRecordInfo(data: Snapshot): Map<string, { date: string; desc: string }> {
  const info = new Map<string, { date: string; desc: string }>();
  const add = (kind: string, id: string, date: string, desc: string) => {
    const key = kind + '|' + clean(id);
    if (!clean(id) || info.has(key)) return;
    info.set(key, { date, desc });
  };
  for (const v of rows(data.visits)) {
    add(
      'visits',
      clean(v.id),
      clean(v.date),
      `就诊 ${[clean(v.hospital), clean(v.department)].filter(Boolean).join(' ')} 诊断：${clean(v.diagnosis) || clean(v.chief) || '未记录'}`,
    );
  }
  for (const r of rows(data.reports)) {
    add(
      'reports',
      clean(r.id),
      clean(r.date),
      `报告《${clean(r.title) || '未命名报告'}》${[clean(r.hospital), clean(r.panel)].filter(Boolean).join(' ')}`,
    );
  }
  for (const l of rows(data.labs)) {
    add(
      'labs',
      clean(l.id),
      clean(l.date),
      `检验 ${clean(l.name) || clean(l.stdName) || '未命名指标'}：${labValueText(l)}${clean(l.flag) ? `（标记 ${clean(l.flag)}）` : ''}`,
    );
  }
  for (const v of rows(data.vitals)) {
    add('vitals', clean(v.id), clean(v.date), `体征 ${clean(v.measuredTime)} ${vitalText(v)}`.replace(/\s+/g, ' ').trim());
  }
  const medEvents = medEventsFromOrganizer(data.organizer);
  for (const m of rows(data.medications)) {
    add(
      'medications',
      clean(m.id),
      clean(m.startDate),
      `用药 ${clean(m.name) || '未命名'} ${medStatusText(m, medEvents)}${clean(m.startDate) ? ` 开始 ${clean(m.startDate)}` : ''}`,
    );
  }
  const done = data.done || {};
  for (const t of rows(data.todoItems)) {
    const id = clean(t.id);
    add('todos', id, clean(t.dueDate), `待办 ${clean(t.text) || '未命名'}${done[id] ? '（已完成）' : '（未完成）'}`);
  }
  return info;
}

function buildRecentChanges(data: Snapshot): QuickTaskPayload {
  const visits = rows(data.visits);
  const reports = rows(data.reports);
  const labs = rows(data.labs);
  const medications = rows(data.medications);
  const vitals = rows(data.vitals);
  const symptoms = rows(data.symptoms);
  const weights = rows(data.weights);

  const datePool = [
    ...visits.map((v) => clean(v.date)),
    ...reports.map((r) => clean(r.date)),
    ...labs.map((l) => clean(l.date)),
    ...vitals.map((v) => clean(v.date)),
    ...symptoms.map((s) => clean(s.date)),
    ...weights.map((w) => clean(w.date)),
    ...medications.map((m) => clean(m.startDate)),
  ]
    .filter((date) => /^\d{4}-\d{2}-\d{2}/.test(date))
    .sort();
  const anchor = datePool.length ? datePool[datePool.length - 1] : '';
  const cutoff = anchor ? shiftDate(anchor, -90) : '';

  const medEvents = medEventsFromOrganizer(data.organizer);
  const candidates: Candidate[] = [
    ...pickRecent(
      visits,
      (v) => clean(v.date),
      (v) => clean(v.id),
      (v) =>
        [clean(v.hospital), clean(v.department), clean(v.visitType), `诊断：${clean(v.diagnosis) || clean(v.chief) || '未记录'}`]
          .filter(Boolean)
          .join(' '),
      5,
      cutoff,
    ).map((p) => ({ kind: 'visits', ...p })),
    ...pickRecent(
      reports,
      (r) => clean(r.date),
      (r) => clean(r.id),
      (r) => `报告《${clean(r.title) || '未命名报告'}》${clean(r.hospital)}`,
      5,
      cutoff,
    ).map((p) => ({ kind: 'reports', ...p })),
    ...pickRecent(
      labs,
      (l) => clean(l.date),
      (l) => clean(l.id),
      (l) =>
        `检验 ${clean(l.name) || clean(l.stdName) || '未命名指标'}：${labValueText(l)}${
          clean(l.flag) ? `（标记 ${clean(l.flag)}）` : ''
        }`,
      15,
      cutoff,
    ).map((p) => ({ kind: 'labs', ...p })),
    ...pickRecent(
      medications,
      (m) => clean(m.startDate),
      (m) => clean(m.id),
      (m) => `用药 ${clean(m.name) || '未命名'} ${clean(m.dose)} ${medStatusText(m, medEvents)}`,
      5,
      cutoff,
    ).map((p) => ({ kind: 'medications', ...p })),
    ...pickRecent(
      vitals,
      (v) => clean(v.date),
      (v) => clean(v.id),
      (v) => vitalText(v),
      5,
      cutoff,
    ).map((p) => ({ kind: 'vitals', ...p })),
    ...pickRecent(
      symptoms,
      (s) => clean(s.date),
      (s) => clean(s.id),
      (s) => `症状 ${[clean(s.part), clean(s.severity), clean(s.note)].filter(Boolean).join(' ')}`,
      5,
      cutoff,
    ).map((p) => ({ kind: 'symptoms', ...p })),
    ...pickRecent(
      weights,
      (w) => clean(w.date),
      (w) => clean(w.id),
      (w) =>
        [
          typeof w.kg === 'number' && Number.isFinite(w.kg) ? `体重 ${w.kg} kg` : '体重未记录',
          typeof w.waist === 'number' && Number.isFinite(w.waist) ? `腰围 ${w.waist}` : '',
        ]
          .filter(Boolean)
          .join(' '),
      5,
      cutoff,
    ).map((p) => ({ kind: 'weights', ...p })),
  ];

  const intro = [
    '【任务】最近有什么变化',
    anchor
      ? `请以 ${anchor} 为基准，回顾此前约 90 天内的健康记录，总结近期主要变化：`
      : '请基于档案中最近的记录，总结近期主要健康变化：',
    '1. 新增或变化的就诊记录与诊断；',
    '2. 检验结果异常项及变化趋势；',
    '3. 用药开始、调整或停用情况；',
    '4. 生命体征、体重、症状的变化；',
    '5. 接下来建议关注或复查的事项。',
  ];
  const emptyHint = '（档案中暂无可引用的相关记录，请如实告知用户缺少近期记录，不要编造变化。）';
  return assemble(intro, [], candidates, emptyHint);
}

function buildPrepVisit(data: Snapshot): QuickTaskPayload {
  const visits = rows(data.visits);
  const medications = rows(data.medications);
  const labs = rows(data.labs);
  const allergies = rows(data.allergies);
  const familyHistory = rows(data.familyHistory);
  const symptoms = rows(data.symptoms);
  const done = data.done || {};
  const medEvents = medEventsFromOrganizer(data.organizer);
  const activeMeds = getActiveMedications(medications, medEvents);
  const medSource = activeMeds.length ? activeMeds : medications;
  const abnormalLabs = labs.filter((l) => isAbnormalFlag(l.flag));

  const candidates: Candidate[] = [
    ...pickRecent(
      visits,
      (v) => clean(v.date),
      (v) => clean(v.id),
      (v) =>
        [clean(v.hospital), clean(v.department), `诊断：${clean(v.diagnosis) || clean(v.chief) || '未记录'}`]
          .filter(Boolean)
          .join(' '),
      3,
      '',
    ).map((p) => ({ kind: 'visits', ...p })),
    ...pickRecent(
      medSource,
      (m) => clean(m.startDate),
      (m) => clean(m.id),
      (m) => `用药 ${clean(m.name) || '未命名'} ${clean(m.dose)} ${clean(m.frequency)} ${medStatusText(m, medEvents)}`.replace(/\s+/g, ' ').trim(),
      6,
      '',
    ).map((p) => ({ kind: 'medications', ...p })),
    ...pickRecent(
      abnormalLabs,
      (l) => clean(l.date),
      (l) => clean(l.id),
      (l) =>
        `检验 ${clean(l.name) || clean(l.stdName) || '未命名指标'}：${labValueText(l)}${
          clean(l.flag) ? `（标记 ${clean(l.flag)}）` : ''
        }`,
      10,
      '',
    ).map((p) => ({ kind: 'labs', ...p })),
    ...allergies
      .filter((a) => clean(a.id))
      .slice(0, 10)
      .map((a) => ({
        kind: 'allergies',
        id: clean(a.id),
        date: '',
        desc: `过敏史 ${[clean(a.name), clean(a.category), clean(a.severity), clean(a.reaction)].filter(Boolean).join(' ')}`,
      })),
    ...familyHistory
      .filter((f) => clean(f.id))
      .slice(0, 10)
      .map((f) => ({
        kind: 'familyHistory',
        id: clean(f.id),
        date: '',
        desc: `家族史 ${[clean(f.relation), clean(f.condition), clean(f.note)].filter(Boolean).join(' ')}`,
      })),
    ...rows(data.todoItems)
      .filter((t) => clean(t.id) && !done[clean(t.id)])
      .slice()
      .sort((a, b) => clean(a.dueDate).localeCompare(clean(b.dueDate)) || clean(a.id).localeCompare(clean(b.id)))
      .slice(0, 10)
      .map((t) => ({
        kind: 'todos',
        id: clean(t.id),
        date: clean(t.dueDate),
        desc: `待办 ${clean(t.text) || '未命名'}${clean(t.meta) ? `：${clean(t.meta)}` : ''}`,
      })),
    ...pickRecent(
      symptoms,
      (s) => clean(s.date),
      (s) => clean(s.id),
      (s) => `症状 ${[clean(s.part), clean(s.severity), clean(s.note)].filter(Boolean).join(' ')}`,
      5,
      '',
    ).map((p) => ({ kind: 'symptoms', ...p })),
  ];

  const intro = [
    '【任务】帮我准备复诊',
    '请结合下列记录，帮我准备下一次复诊：',
    '1. 用简明要点总结近期病情、检查结果与用药情况；',
    '2. 列出复诊时最值得向医生确认的问题；',
    '3. 列出需要携带的资料（原件、报告、用药清单）或可能需要复查的项目；',
    '4. 每条结论注明来源编号，方便我向医生出示。',
  ];
  const emptyHint = '（档案中暂无可引用的复诊相关记录，请提示用户先补充近期记录，不要编造病情。）';
  return assemble(intro, [], candidates, emptyHint);
}

function buildExtractVisit(data: Snapshot): QuickTaskPayload {
  const visits = rows(data.visits).filter((v) => clean(v.id));
  const sorted = visits
    .slice()
    .sort(
      (a, b) =>
        clean(b.date).localeCompare(clean(a.date)) ||
        (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0) ||
        clean(a.id).localeCompare(clean(b.id)),
    );
  const visit = sorted[0];
  const introBase = [
    '【任务】整理这次就诊',
    '请根据下列就诊记录及关联资料，把这次就诊整理成结构化草稿，包含：就诊日期、医院、科室、医生、就诊类型、主诉、诊断、医生意见/记录内容、医嘱或后续安排、关联检查报告与检验异常项、相关用药。',
    '草稿仅作整理展示，不得补充记录中没有的内容；如需写入或修改档案，必须先列出拟修改字段并请用户确认。',
  ];
  if (!visit) {
    return assemble(introBase, [], [], '（档案中暂无可整理的就诊记录，请告知用户先添加就诊记录，不要编造就诊内容。）');
  }

  const linkedReportIds = new Set<string>();
  if (clean(visit.reportId)) linkedReportIds.add(clean(visit.reportId));
  for (const id of visit.reportIds || []) {
    if (clean(id)) linkedReportIds.add(clean(id));
  }
  const reports = rows(data.reports).filter((r) => linkedReportIds.has(clean(r.id)) && clean(r.id));
  const labs = rows(data.labs)
    .filter(
      (l) =>
        clean(l.id) &&
        (linkedReportIds.has(clean(l.reportId)) || (clean(l.date) !== '' && clean(l.date) === clean(visit.date))),
    )
    .slice()
    .sort(
      (a, b) =>
        Number(isAbnormalFlag(b.flag)) - Number(isAbnormalFlag(a.flag)) ||
        clean(b.date).localeCompare(clean(a.date)) ||
        clean(a.id).localeCompare(clean(b.id)),
    )
    .slice(0, 20);
  const meds = rows(data.medications)
    .filter((m) => clean(m.id) && clean(m.visitId) === clean(visit.id))
    .slice(0, 15);

  const medEvents = medEventsFromOrganizer(data.organizer);
  const candidates: Candidate[] = [
    {
      kind: 'visits',
      id: clean(visit.id),
      date: clean(visit.date),
      desc: `就诊 ${[clean(visit.hospital), clean(visit.department), clean(visit.doctor)].filter(Boolean).join(' ')}`,
    },
    ...reports.map((r) => ({
      kind: 'reports',
      id: clean(r.id),
      date: clean(r.date),
      desc: `报告《${clean(r.title) || '未命名报告'}》${clean(r.panel)}`,
    })),
    ...labs.map((l) => ({
      kind: 'labs',
      id: clean(l.id),
      date: clean(l.date),
      desc: `检验 ${clean(l.name) || clean(l.stdName) || '未命名指标'}：${labValueText(l)}${
        clean(l.flag) ? `（标记 ${clean(l.flag)}）` : ''
      }`,
    })),
    ...meds.map((m) => ({
      kind: 'medications',
      id: clean(m.id),
      date: clean(m.startDate),
      desc: `用药 ${clean(m.name) || '未命名'} ${clean(m.dose)} ${medStatusText(m, medEvents)}`,
    })),
  ];

  const context = [
    `- 就诊编号：${clean(visit.id)}`,
    `- 日期：${clean(visit.date) || '未记录'}`,
    `- 就诊类型：${clean(visit.visitType) || '未记录'}`,
    `- 医院：${clean(visit.hospital) || '未记录'}`,
    `- 科室：${clean(visit.department) || '未记录'}`,
    `- 医生：${clean(visit.doctor) || '未记录'}`,
    `- 主诉：${clean(visit.chief) || '未记录'}`,
    `- 诊断：${clean(visit.diagnosis) || '未记录'}`,
    `- 记录内容：${clean(visit.summary) || '未记录'}`,
    `- 医嘱/备注：${clean(visit.note) || '未记录'}`,
  ];
  return assemble(introBase, context, candidates, '（该就诊暂未关联其他可引用的报告、检验或用药记录。）');
}

function buildReviewTheme(data: Snapshot, themeId?: string): QuickTaskPayload {
  const themes = readCustomThemes(data);
  const wanted = clean(themeId);
  const theme = wanted ? themes.find((item) => clean(item.id) === wanted) : themes[0];
  if (!theme) {
    const available = themes.length
      ? `档案中现有的健康主题：${themes.map((item) => `${clean(item.name)}（编号 ${clean(item.id)}）`).join('、')}。`
      : '档案中暂无自定义健康主题。';
    const intro = [
      '【任务】回顾某个健康主题',
      wanted
        ? `未找到编号为 ${wanted} 的健康主题。${available}请告知用户选择或创建健康主题，不要编造主题内容。`
        : `未找到可回顾的健康主题。${available}请告知用户先创建健康主题，不要编造主题内容。`,
    ];
    return assemble(intro, [], [], '（没有可引用的主题记录。）');
  }

  const info = buildRecordInfo(data);
  const kindOrder = ['visits', 'reports', 'labs', 'vitals', 'medications', 'todos'] as const;
  const candidates: Candidate[] = [];
  for (const kind of kindOrder) {
    for (const rawId of theme.links[kind] || []) {
      const id = clean(rawId);
      if (!id) continue;
      const record = info.get(kind + '|' + id);
      if (!record) continue;
      candidates.push({ kind, id, date: record.date, desc: record.desc });
    }
  }

  const context: string[] = [
    `- 主题编号：${clean(theme.id)}`,
    `- 主题名称：${clean(theme.name)}`,
    `- 当前状态：${clean(theme.status) || '未记录'}`,
  ];
  const optionalFields: [string, string][] = [
    ['主题摘要', clean(theme.summary)],
    ['我的备注', clean(theme.note)],
    ['医生建议', clean(theme.advice)],
    ['下一步计划', clean(theme.nextPlan)],
  ];
  for (const [label, value] of optionalFields) {
    if (value) context.push(`- ${label}：${value}`);
  }

  const intro = [
    '【任务】回顾某个健康主题',
    `请围绕健康主题「${clean(theme.name)}」回顾其关联记录：`,
    '1. 按时间顺序梳理关键就诊、报告、检验、体征、用药与待办；',
    '2. 对照主题摘要、医生建议和下一步计划，说明已经完成的部分、仍待跟进的事项；',
    '3. 指出记录之间的变化趋势或值得下次复诊讨论的问题；',
    '4. 下一步计划只是计划时不要当作已完成事实；若主题尚未关联记录，请明确提示。',
  ];
  const emptyHint = '（该主题尚未关联任何可在档案中找到的记录，请如实说明，不要编造关联资料。）';
  return assemble(intro, context, candidates, emptyHint);
}

function buildAnnualReport(data: Snapshot, yearOpt?: string): QuickTaskPayload {
  const years = availableReportYears(data);
  const year = clean(yearOpt) || years[0] || String(new Date().getFullYear());
  const report = buildAnnualHealthReport(data, year);

  const medEvents = medEventsFromOrganizer(data.organizer);
  const candidates: Candidate[] = [];
  for (const v of report.visits) {
    candidates.push({
      kind: 'visits',
      id: v.id,
      date: v.date,
      desc: `就诊 ${[v.hospital, v.department].filter(Boolean).join(' ')} 诊断：${v.diagnosis || '未记录'}`,
    });
  }
  for (const r of rows(data.reports).filter((item) => yearFromDate(item.date) === year && clean(item.id))) {
    candidates.push({
      kind: 'reports',
      id: clean(r.id),
      date: clean(r.date),
      desc: `报告《${clean(r.title) || '未命名报告'}》${clean(r.hospital)}`,
    });
  }
  const abnormalLabs = rows(data.labs)
    .filter((l) => yearFromDate(l.date) === year && isAbnormalFlag(l.flag) && clean(l.id))
    .slice()
    .sort((a, b) => clean(b.date).localeCompare(clean(a.date)) || clean(a.id).localeCompare(clean(b.id)));
  for (const l of abnormalLabs) {
    candidates.push({
      kind: 'labs',
      id: clean(l.id),
      date: clean(l.date),
      desc: `检验 ${clean(l.name) || clean(l.stdName) || '未命名指标'}：${labValueText(l)}${
        clean(l.flag) ? `（标记 ${clean(l.flag)}）` : ''
      }`,
    });
  }
  for (const m of report.medications) {
    candidates.push({
      kind: 'medications',
      id: m.id,
      date: '',
      desc: `用药 ${m.name || '未命名'} ${medStatusText(m, medEvents)} 用药期间：${m.period}`,
    });
  }

  const context = [
    `- 就诊记录：${report.visitCount} 条`,
    `- 检查报告：${report.reportCount} 份`,
    `- 检验指标：${report.labCount} 项（异常 ${report.abnormalLabs.length} 项）`,
    `- 用药记录：${report.medications.length} 条`,
    `- 缺失原件的报告：${report.missingOriginalReports.length} 份`,
  ];
  const intro = [
    '【任务】生成年度健康报告',
    `请基于下列 ${year} 年档案记录，生成一份结构化的年度健康总结（Markdown），包含：年度概况、就诊记录、异常检验项（保留原始数值与单位）、用药情况、缺失原件的报告、来源追溯说明。`,
    '总结中的统计数字必须与背景信息一致，异常检验项逐条保留原始结果与单位，不要自行推算或补全缺失值。',
  ];
  const emptyHint = `（${year} 年暂无可引用的相关记录，请如实说明该年度没有记录，不要编造数据。）`;
  return assemble(intro, context, candidates, emptyHint);
}

function buildCheckCompleteness(data: Snapshot): QuickTaskPayload {
  const candidates: Candidate[] = [];

  for (const r of rows(data.reports)) {
    const id = clean(r.id);
    if (!id) continue;
    if (!clean(r.file)) {
      candidates.push({
        kind: 'reports',
        id,
        date: clean(r.date),
        desc: `报告《${clean(r.title) || '未命名报告'}》缺少原件文件`,
      });
    }
  }

  for (const v of rows(data.visits)) {
    const id = clean(v.id);
    if (!id) continue;
    const missing: string[] = [];
    if (!clean(v.date)) missing.push('就诊日期');
    if (!clean(v.hospital) && !clean(v.department)) missing.push('医院/科室');
    if (!clean(v.diagnosis)) missing.push('诊断');
    if (!clean(v.summary) && !clean(v.chief)) missing.push('主诉或记录内容');
    if (missing.length) {
      candidates.push({ kind: 'visits', id, date: clean(v.date), desc: `就诊记录缺少：${missing.join('、')}` });
    }
  }

  for (const l of rows(data.labs)) {
    const id = clean(l.id);
    if (!id) continue;
    const missing: string[] = [];
    if (!clean(l.date)) missing.push('检验日期');
    if (!clean(l.name) && !clean(l.stdName)) missing.push('项目名称');
    if ((l.value === null || l.value === undefined) && !clean(l.qualitative)) missing.push('结果数值');
    if (typeof l.value === 'number' && Number.isFinite(l.value) && !clean(l.unit)) missing.push('单位');
    if (missing.length) {
      candidates.push({
        kind: 'labs',
        id,
        date: clean(l.date),
        desc: `检验 ${clean(l.name) || clean(l.stdName) || '未命名指标'} 缺少：${missing.join('、')}`,
      });
    }
  }

  for (const m of rows(data.medications)) {
    const id = clean(m.id);
    if (!id) continue;
    const missing: string[] = [];
    if (!clean(m.name)) missing.push('药品名称');
    if (!clean(m.dose)) missing.push('剂量');
    if (!clean(m.startDate)) missing.push('开始日期');
    if (!clean(m.status)) missing.push('用药状态');
    const verify = clean(m.toVerify).toLowerCase();
    if (verify !== '' && !['false', '0', '否', 'no'].includes(verify)) missing.push('信息待核实');
    if (missing.length) {
      candidates.push({
        kind: 'medications',
        id,
        date: clean(m.startDate),
        desc: `用药 ${clean(m.name) || '未命名'} 缺少或待核实：${missing.join('、')}`,
      });
    }
  }

  const intro = [
    '【任务】检查资料是否完整',
    '请检查下列存在缺项的记录：',
    '1. 按类别汇总缺失原件或关键字段不完整的记录，逐条标注记录编号和具体缺项；',
    '2. 说明这些缺项可能影响哪些健康回顾或判断；',
    '3. 给出补充资料的建议清单（例如补拍原件、补填单位、核实用药状态）。',
    '这份清单只用于提示，不要直接改动档案；如需修改请先请用户确认。',
  ];
  const emptyHint = '（当前档案中未发现明显的原件缺失或关键字段缺项，请如实说明资料较完整，不要编造问题。）';
  return assemble(intro, [], candidates, emptyHint);
}

export function buildQuickTaskPrompt(
  taskId: AiQuickTaskId,
  data: Snapshot,
  opts?: { year?: string; themeId?: string },
): QuickTaskPayload {
  switch (taskId) {
    case 'recent_changes':
      return buildRecentChanges(data);
    case 'prep_visit':
      return buildPrepVisit(data);
    case 'extract_visit':
      return buildExtractVisit(data);
    case 'review_theme':
      return buildReviewTheme(data, opts?.themeId);
    case 'annual_report':
      return buildAnnualReport(data, opts?.year);
    case 'check_completeness':
      return buildCheckCompleteness(data);
  }
  return buildRecentChanges(data);
}
