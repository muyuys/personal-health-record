// 阶段9：本地健康变化摘要的纯计算与文本输出。
// 只读取当前档案快照并按选定期间汇总；不联网、不调用 AI、不做医学判断。
import type { Lab, Medication, Report, Symptom, TodoItem, Visit } from '../../api/types';

export type DigestMode = 'month' | 'quarter';
export type DigestSourceKind = 'symptoms' | 'visits' | 'labs' | 'medications' | 'todoItems';
export type DigestEntryKind = 'symptom' | 'visit' | 'lab' | 'med' | 'todo';

export interface DigestPeriod {
  year: number;
  month: number;
  mode: DigestMode;
  start: string;
  end: string;
  label: string;
  modeLabel: string;
}

export interface DigestSource {
  kind: DigestSourceKind;
  id: string;
  label: string;
  date: string;
  detail?: string;
}

export interface DigestEntry {
  id: string;
  kind: DigestEntryKind;
  date: string;
  dateLabel: string;
  title: string;
  detail: string;
  source: DigestSource;
  uncertain?: boolean;
}

export type LabStatusCode = 'high' | 'low' | 'flagged' | 'out' | 'in' | 'unknown' | 'qualitative' | 'blank';

export interface LabDigestEntry extends DigestEntry {
  kind: 'lab';
  value: number | null;
  unit: string;
  comparator: string;
  valueText: string;
  refText: string;
  statusCode: LabStatusCode;
  statusText: string;
  abnormal: boolean;
  needsCheck: boolean;
}

export type MedEvent = 'start' | 'end' | 'span' | 'undated' | 'info';

export interface MedDigestEntry extends DigestEntry {
  kind: 'med';
  event: MedEvent;
  medId: string;
  medName: string;
  startDate: string;
  endDate: string;
  status: string;
  statusLabel: string;
}

export type LabDirection = 'up' | 'down' | 'unchanged' | 'single' | 'indeterminate';

export interface LabChangeGroup {
  key: string;
  name: string;
  unit: string;
  direction: LabDirection;
  changeNote: string;
  entries: LabDigestEntry[];
}

export interface DigestQuestion {
  id: string;
  text: string;
  source: DigestSource;
}

export interface DigestInput {
  labs?: Lab[];
  reports?: Report[];
  visits?: Visit[];
  medications?: Medication[];
  symptoms?: Symptom[];
  todoItems?: TodoItem[];
  done?: Record<string, boolean>;
}

export interface DigestResult {
  period: DigestPeriod;
  questions: DigestQuestion[];
  symptoms: DigestEntry[];
  visits: DigestEntry[];
  labs: LabChangeGroup[];
  medications: MedDigestEntry[];
  todos: DigestEntry[];
  undated: { symptoms: number; visits: number; labs: number };
  notes: string[];
}

export interface DigestCounts {
  questions: number;
  symptoms: number;
  visits: number;
  labGroups: number;
  labItems: number;
  medications: number;
  todos: number;
  refs: number;
}

export interface DigestAiRef {
  kind: DigestSourceKind;
  id: string;
}

export interface AiAvailability {
  available: boolean;
  model: string;
  message: string;
}

export const AI_REF_LIMIT = 60;

const pad = (n: number) => String(n).padStart(2, '0');
const str = (v: unknown) => String(v ?? '').trim();

export function validDate(value: unknown): string {
  const s = str(value);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return '';
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return '';
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return '';
  return s;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function makeDigestPeriod(year: number, month: number, mode: DigestMode = 'month'): DigestPeriod {
  const y = Math.trunc(Number(year));
  const m = Math.trunc(Number(month));
  if (!Number.isFinite(y) || y < 1900 || y > 2200) throw new Error('年份无效');
  if (!Number.isFinite(m) || m < 1 || m > 12) throw new Error('月份无效');
  if (mode === 'quarter') {
    const q = Math.floor((m - 1) / 3);
    const sm = q * 3 + 1;
    const em = sm + 2;
    return {
      year: y,
      month: sm,
      mode: 'quarter',
      start: `${y}-${pad(sm)}-01`,
      end: `${y}-${pad(em)}-${pad(daysInMonth(y, em))}`,
      label: `${y}年第${q + 1}季度`,
      modeLabel: '季度',
    };
  }
  return {
    year: y,
    month: m,
    mode: 'month',
    start: `${y}-${pad(m)}-01`,
    end: `${y}-${pad(m)}-${pad(daysInMonth(y, m))}`,
    label: `${y}年${m}月`,
    modeLabel: '月度',
  };
}

const inPeriod = (date: string, period: DigestPeriod) => !!date && date >= period.start && date <= period.end;
const numText = (v: number) => String(Number(Number(v).toPrecision(10)));

export function labValueText(r: Lab): string {
  const value = typeof r.value === 'number' && Number.isFinite(r.value) ? r.value : null;
  if (value !== null) {
    const cmp = str(r.comparator);
    const sign = cmp === '<=' ? '≤' : cmp === '>=' ? '≥' : cmp && cmp !== '=' ? cmp : '';
    return `${sign}${numText(value)}${str(r.unit) ? ` ${str(r.unit)}` : ''}`;
  }
  const qual = str(r.qualitative);
  return qual || '未记录';
}

function labRefText(r: Lab): string {
  const hasLo = typeof r.low === 'number' && Number.isFinite(r.low);
  const hasHi = typeof r.high === 'number' && Number.isFinite(r.high);
  const unit = str(r.unit);
  if (!hasLo && !hasHi) return '未记录';
  return `${hasLo ? numText(r.low as number) : '—'}–${hasHi ? numText(r.high as number) : '—'}${unit ? ` ${unit}` : ''}`;
}

interface LabStatusInfo {
  code: LabStatusCode;
  text: string;
  abnormal: boolean;
  needsCheck: boolean;
}

function analyzeLabStatus(r: Lab): LabStatusInfo {
  const flag = str(r.flag);
  const value = typeof r.value === 'number' && Number.isFinite(r.value) ? r.value : null;
  const qual = str(r.qualitative);
  const hasLo = typeof r.low === 'number' && Number.isFinite(r.low);
  const hasHi = typeof r.high === 'number' && Number.isFinite(r.high);
  if (value !== null) {
    if (flag === 'H' || flag === 'L') {
      return {
        code: flag === 'H' ? 'high' : 'low',
        text: flag === 'H' ? '报告标记偏高（H）' : '报告标记偏低（L）',
        abnormal: true,
        needsCheck: true,
      };
    }
    if (flag && flag !== 'N') {
      const out = (hasLo && value < (r.low as number)) || (hasHi && value > (r.high as number));
      return {
        code: 'flagged',
        text: `报告标记：${flag}${out ? '；超出已记录参考范围' : ''}`,
        abnormal: out || flag !== 'N',
        needsCheck: true,
      };
    }
    if ((hasLo && value < (r.low as number)) || (hasHi && value > (r.high as number))) {
      return { code: 'out', text: '超出已记录参考范围', abnormal: true, needsCheck: true };
    }
    if (hasLo || hasHi) {
      return {
        code: 'in',
        text: flag === 'N' ? '报告标记正常（N），且在已记录参考范围内' : '在已记录参考范围内',
        abnormal: false,
        needsCheck: false,
      };
    }
    return {
      code: 'unknown',
      text: '参考范围与提示未记录，不能判断是否异常',
      abnormal: false,
      needsCheck: true,
    };
  }
  if (qual) {
    if (flag && flag !== 'N') {
      const benignFlag = /^(正常|阴性|negative|neg|normal)$/i.test(flag);
      return {
        code: 'qualitative',
        text: `定性结果：${qual}；报告标记：${flag}`,
        abnormal: flag === 'H' || flag === 'L' || !benignFlag,
        needsCheck: flag === 'H' || flag === 'L' || !benignFlag,
      };
    }
    return {
      code: 'qualitative',
      text: `定性结果：${qual}${flag === 'N' ? '；报告标记正常（N）' : ''}`,
      abnormal: false,
      needsCheck: flag !== 'N',
    };
  }
  return {
    code: 'blank',
    text: '结果栏为空（空白不等于无异常，请核对原始报告）',
    abnormal: false,
    needsCheck: true,
  };
}

const MED_STATUS: Record<string, string> = { active: '在服', stopped: '已停', unknown: '待确认' };

export function medStatusLabel(status: unknown): string {
  const s = str(status);
  if (!s) return '未记录';
  return MED_STATUS[s] || s;
}

const isFlagged = (v: unknown) => v === true || v === 1 || v === '1' || v === '重点' || v === '是' || String(v ?? '').toLowerCase() === 'true';

const SOURCE_KIND_LABEL: Record<DigestSourceKind, string> = {
  symptoms: '症状',
  visits: '就诊',
  labs: '检验',
  medications: '用药',
  todoItems: '待办',
};

function analyzeLabGroup(entries: LabDigestEntry[]): {
  direction: LabDirection;
  changeNote: string;
  from?: LabDigestEntry;
  to?: LabDigestEntry;
} {
  const ordered = entries.slice().sort((a, b) => a.date.localeCompare(b.date));
  const exact = ordered.filter((e) => e.value !== null && (!e.comparator || e.comparator === '='));
  const nonExact = entries.length - exact.length;
  if (entries.length === 1) {
    return { direction: 'single', changeNote: '本期仅 1 条记录，不判断升降' };
  }
  if (exact.length < 2) {
    return {
      direction: 'indeterminate',
      changeNote: exact.length === 0
        ? '本期记录均不是可比较的确定数值（范围值、定性结果或空白），不判断升降'
        : '仅 1 条可比较的确定数值（其余为范围值、定性结果或空白），不判断升降',
    };
  }
  const minDate = exact[0].date;
  const maxDate = exact[exact.length - 1].date;
  if (minDate === maxDate) {
    return { direction: 'indeterminate', changeNote: '同一日期有多次记录，时间先后不确定，不判断升降' };
  }
  const firsts = exact.filter((e) => e.date === minDate);
  const lasts = exact.filter((e) => e.date === maxDate);
  if (firsts.length > 1 || lasts.length > 1) {
    return {
      direction: 'indeterminate',
      changeNote: '最早或最近日期有多次记录，时间先后不确定，不判断升降',
    };
  }
  const from = firsts[0];
  const to = lasts[0];
  const extra = nonExact > 0 ? `；另有 ${nonExact} 条范围值/定性/空白记录未纳入数值对比` : '';
  if (from.value === to.value) {
    return {
      direction: 'unchanged',
      from,
      to,
      changeNote: `本期最早（${from.date}）与最近（${to.date}）可比值相同（${from.valueText}），不判断为升降${extra}`,
    };
  }
  const up = (to.value as number) > (from.value as number);
  return {
    direction: up ? 'up' : 'down',
    from,
    to,
    changeNote: `本期最早 ${from.date} 为 ${from.valueText}，最近 ${to.date} 为 ${to.valueText}：较本期最早记录${up ? '升高' : '降低'}；仅为记录值对比，不是医学判断${extra}`,
  };
}

export function buildDigest(input: DigestInput | null | undefined, period: DigestPeriod): DigestResult {
  const data = input || {};
  const reports = new Map<string, Report>();
  for (const r of data.reports || []) {
    if (r && r.id) reports.set(String(r.id), r);
  }
  const undated = { symptoms: 0, visits: 0, labs: 0 };
  const questions: DigestQuestion[] = [];
  let qSeq = 0;
  const addQuestion = (text: string, source: DigestSource) => {
    qSeq += 1;
    questions.push({ id: `q-${qSeq}`, text, source });
  };

  // —— 近期症状 ——
  const symptoms: DigestEntry[] = [];
  for (const s of data.symptoms || []) {
    const date = validDate(s.date);
    if (!date) {
      undated.symptoms += 1;
      continue;
    }
    if (!inPeriod(date, period)) continue;
    const part = str(s.part);
    const severity = str(s.severity);
    const trigger = str(s.trigger);
    const note = str(s.note);
    const empty = !part && !severity && !trigger && !note;
    symptoms.push({
      id: `symptom:${str(s.id)}`,
      kind: 'symptom',
      date,
      dateLabel: date,
      title: `症状：${part || '部位未填写'}`,
      detail: empty
        ? '症状内容未填写（空白不代表没有症状）'
        : `程度：${severity || '未记录'}；诱因：${trigger || '未记录'}${note ? `；备注：${note}` : ''}`,
      source: {
        kind: 'symptoms',
        id: str(s.id),
        label: `症状记录 · ${part || '部位未填写'}`,
        date,
      },
    });
  }
  symptoms.sort((a, b) => b.date.localeCompare(a.date));
  for (const e of symptoms) {
    const name = e.title.replace(/^症状：/, '');
    addQuestion(
      name === '部位未填写'
        ? `近期有 1 条症状记录（${e.date}），内容未填写。复诊时是否需要补充描述具体症状？`
        : `近期记录了症状「${name}」（${e.date}）。复诊时是否需要向医生说明发生时间、程度、诱因和变化？`,
      e.source,
    );
  }

  // —— 就诊记录 ——
  const visits: DigestEntry[] = [];
  for (const v of data.visits || []) {
    const date = validDate(v.date);
    if (!date) {
      undated.visits += 1;
      continue;
    }
    if (!inPeriod(date, period)) continue;
    const hospital = str(v.hospital);
    const department = str(v.department);
    const visitType = str(v.visitType) || '就诊';
    const title = [visitType, hospital, department].filter(Boolean).join(' · ');
    const detail = [
      `诊断：${str(v.diagnosis) || '未记录'}`,
      `主诉：${str(v.chief) || '未记录'}`,
      `小结：${str(v.summary) || '未记录'}`,
      str(v.doctor) ? `医生：${str(v.doctor)}` : '',
    ].filter(Boolean).join('；');
    visits.push({
      id: `visit:${str(v.id)}`,
      kind: 'visit',
      date,
      dateLabel: date,
      title,
      detail,
      source: {
        kind: 'visits',
        id: str(v.id),
        label: `就诊记录 · ${title}`,
        date,
        detail: [hospital, department].filter(Boolean).join(' · ') || undefined,
      },
    });
  }
  visits.sort((a, b) => b.date.localeCompare(a.date));
  if (visits.length) {
    const latest = visits[0];
    const diagnosis = latest.detail.split('；')[0] || '诊断：未记录';
    addQuestion(
      `最近一次就诊在 ${latest.date}（${latest.title}），${diagnosis}。本次复诊是否需要带齐相关报告并确认复查项目？`,
      latest.source,
    );
  }

  // —— 检验结果：按 项目+单位 分组，只在日期明确且数值可比时比较 ——
  const labBuckets = new Map<string, LabDigestEntry[]>();
  for (const r of data.labs || []) {
    const date = validDate(r.date);
    if (!date) {
      undated.labs += 1;
      continue;
    }
    if (!inPeriod(date, period)) continue;
    const name = str(r.name) || '未命名检验项目';
    const unit = str(r.unit);
    const value = typeof r.value === 'number' && Number.isFinite(r.value) ? r.value : null;
    const status = analyzeLabStatus(r);
    const report = r.reportId ? reports.get(String(r.reportId)) : undefined;
    const reportDetail = report
      ? `报告：${[str(report.title) || '未命名报告', str(report.hospital)].filter(Boolean).join(' · ')}`
      : '';
    const sourceDetail = [
      reportDetail,
      str(r.source) ? `来源：${str(r.source)}` : '',
    ].filter(Boolean).join('；');
    const entry: LabDigestEntry = {
      id: `lab:${str(r.id)}`,
      kind: 'lab',
      date,
      dateLabel: date,
      title: name,
      detail: `结果 ${labValueText(r)}；${status.text}；参考范围：${labRefText(r)}${str(r.note) ? `；备注：${str(r.note)}` : ''}`,
      source: {
        kind: 'labs',
        id: str(r.id),
        label: `检验 · ${name}`,
        date,
        detail: sourceDetail || undefined,
      },
      value,
      unit,
      comparator: str(r.comparator),
      valueText: labValueText(r),
      refText: labRefText(r),
      statusCode: status.code,
      statusText: status.text,
      abnormal: status.abnormal,
      needsCheck: status.needsCheck,
    };
    const key = `${name}\u0000${unit}`;
    const list = labBuckets.get(key);
    if (list) list.push(entry);
    else labBuckets.set(key, [entry]);
  }

  const labs: LabChangeGroup[] = [];
  for (const [key, rawEntries] of labBuckets) {
    const entries = rawEntries.slice().sort((a, b) => b.date.localeCompare(a.date));
    const analysis = analyzeLabGroup(entries);
    const name = entries[0].title;
    labs.push({
      key,
      name,
      unit: entries[0].unit,
      direction: analysis.direction,
      changeNote: analysis.changeNote,
      entries,
    });

    const abnormal = entries.find((e) => e.abnormal);
    if (abnormal) {
      addQuestion(
        `检验「${name}」在 ${abnormal.date} 的结果为 ${abnormal.valueText}（${abnormal.statusText}；参考范围：${abnormal.refText}）。复诊时是否需要复查或进一步核对这项结果？`,
        abnormal.source,
      );
    }
    const check = entries.find((e) => e.needsCheck && !e.abnormal);
    if (check) {
      if (check.statusCode === 'blank') {
        addQuestion(
          `检验「${name}」在 ${check.date} 的结果栏为空白（${check.statusText}）。是否需要核对原始报告或确认是否补查？`,
          check.source,
        );
      } else if (check.statusCode === 'unknown') {
        addQuestion(
          `检验「${name}」在 ${check.date} 的结果为 ${check.valueText}，但${check.statusText}。复诊时能否请医生核对参考范围并确认是否需要复查？`,
          check.source,
        );
      } else {
        addQuestion(
          `检验「${name}」在 ${check.date} 记录为 ${check.valueText}，但未记录足够的参考或异常提示。复诊时是否需要核对这项结果的判读标准？`,
          check.source,
        );
      }
    }
    if ((analysis.direction === 'up' || analysis.direction === 'down') && analysis.from && analysis.to) {
      addQuestion(
        `本期「${name}」记录值由 ${analysis.from.date} 的 ${analysis.from.valueText} 变为 ${analysis.to.date} 的 ${analysis.to.valueText}（较本期最早记录${analysis.direction === 'up' ? '升高' : '降低'}，仅为数值对比）。复诊时是否需要复查这项指标？`,
        analysis.to.source,
      );
    }
  }
  labs.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN') || a.unit.localeCompare(b.unit));

  // —— 用药：开始与结束日期分列，不合并为一条“开始/停药” ——
  const medications: MedDigestEntry[] = [];
  for (const m of data.medications || []) {
    const name = str(m.name) || '未命名药物';
    const start = validDate(m.startDate);
    const end = validDate(m.endDate);
    const info = validDate(m.infoDate);
    const status = str(m.status);
    const statusLabel = medStatusLabel(status);
    const medId = str(m.id);
    const regimen = `剂量：${str(m.dose) || '未记录'}；频次：${str(m.frequency) || '未记录'}；途径：${str(m.route) || '未记录'}；用途：${str(m.purpose) || '未记录'}；状态记录：${statusLabel}`;
    const base = {
      kind: 'med' as const,
      medId,
      medName: name,
      startDate: start,
      endDate: end,
      status,
      statusLabel,
    };
    const makeSource = (date: string, detail?: string): DigestSource => ({
      kind: 'medications',
      id: medId,
      label: `用药记录 · ${name}`,
      date,
      detail: [
        detail,
        str(m.sourceRef) ? `记录来源：${str(m.sourceRef)}` : '',
        str(m.visitId) ? `关联就诊：${str(m.visitId)}` : '',
      ].filter(Boolean).join('；') || undefined,
    });
    const dateProblem = start && end && start > end
      ? ['记录的开始日期晚于结束日期，日期可能有误，请核对原记录']
      : [];
    const startIn = !!start && inPeriod(start, period);
    const endIn = !!end && inPeriod(end, period);
    const spanning = !!start && start < period.start && (!end || end >= period.start);

    if (startIn) {
      medications.push({
        ...base,
        id: `med:${medId}:start`,
        event: 'start',
        date: start,
        dateLabel: `开始日期 ${start}`,
        title: `开始记录用药：${name}`,
        detail: [
          regimen,
          '开始日期落在本期（仅表示记录中的开始日期）',
          !end
            ? status === 'stopped'
              ? '状态记录为已停，但结束日期未记录，未判断结束时间'
              : '结束日期未记录'
            : '',
          start === end ? '开始日期与结束日期相同，请核对原记录' : '',
          ...dateProblem,
        ].filter(Boolean).join('；'),
        source: makeSource(start, '开始日期'),
      });
    }
    if (endIn) {
      medications.push({
        ...base,
        id: `med:${medId}:end`,
        event: 'end',
        date: end,
        dateLabel: `结束日期 ${end}`,
        title: `结束记录用药：${name}`,
        detail: [
          regimen,
          '结束日期落在本期（仅表示记录中的结束日期，不等同于实际停药）',
          !start ? '开始日期未记录，无法判断何时开始' : '',
          start === end ? '开始日期与结束日期相同，请核对原记录' : '',
          ...dateProblem,
        ].filter(Boolean).join('；'),
        source: makeSource(end, '结束日期'),
      });
    }
    if (spanning) {
      medications.push({
        ...base,
        id: `med:${medId}:span`,
        event: 'span',
        date: start,
        dateLabel: end ? `覆盖本期（开始 ${start}，结束 ${end}）` : `覆盖本期（开始 ${start}，结束未记录）`,
        title: `本期开始前已在用药记录期内：${name}`,
        detail: [
          regimen,
          `开始日期 ${start} 早于本期，${end ? `结束日期 ${end}` : '结束日期未记录'}`,
          end && end > period.end
            ? '结束日期晚于本期，本期处于该用药记录期内'
            : end && end <= period.end
              ? '本期开始时处于该用药记录期内'
              : '本期处于该用药记录期内（结束日期未记录）',
          status === 'stopped' && !end ? '状态记录为已停，但结束日期未记录' : '',
          ...dateProblem,
        ].filter(Boolean).join('；'),
        source: makeSource(start, `日期范围：${start} 至 ${end || '未记录'}`),
      });
    }

    if (!startIn && !endIn && !spanning) {
      if (info && inPeriod(info, period)) {
        medications.push({
          ...base,
          id: `med:${medId}:info`,
          event: 'info',
          date: info,
          dateLabel: `信息日期 ${info}`,
          title: `本期有用药信息记录：${name}`,
          detail: [
            regimen,
            `信息日期落在本期，但开始日期${start || '未记录'}、结束日期${end || '未记录'}，无法判断本期是否开始或结束；请核对原记录`,
          ].join('；'),
          source: makeSource(info, '信息日期'),
          uncertain: true,
        });
      } else if (!start && !end && (status === 'active' || status === 'unknown' || !status)) {
        medications.push({
          ...base,
          id: `med:${medId}:undated`,
          event: 'undated',
          date: '',
          dateLabel: '起止日期均未记录',
          title: `用药记录（起止日期未记录）：${name}`,
          detail: [regimen, '开始与结束日期均未记录，无法判断是否在本期开始或结束；请核对目前是否仍在服用'].join('；'),
          source: makeSource('', '起止日期未记录'),
          uncertain: true,
        });
      } else if (!start && end && end > period.end) {
        medications.push({
          ...base,
          id: `med:${medId}:span`,
          event: 'span',
          date: '',
          dateLabel: `结束日期 ${end} 晚于本期；开始日期未记录`,
          title: `本期在用药记录期内（开始日期未记录）：${name}`,
          detail: [regimen, `结束日期 ${end} 晚于本期，但开始日期未记录，无法判断何时开始`].join('；'),
          source: makeSource(end, `结束日期：${end}`),
          uncertain: true,
        });
      }
    }
  }
  medications.sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.id.localeCompare(b.id));
  for (const e of medications) {
    if (e.event === 'start') {
      addQuestion(
        `本期开始记录用药「${e.medName}」（开始日期 ${e.date}）：复诊时是否需要核对用法、疗程和注意事项？`,
        e.source,
      );
    } else if (e.event === 'end') {
      addQuestion(
        `本期记录结束用药「${e.medName}」（结束日期 ${e.date}）：是否需要向医生确认是否按计划结束或需要复核？`,
        e.source,
      );
    } else if (e.uncertain) {
      addQuestion(
        `用药「${e.medName}」的起止日期未完整记录（状态记录：${e.statusLabel}）：复诊时请核对目前是否仍在服用及实际开始/结束时间。`,
        e.source,
      );
    }
  }

  // —— 复诊提醒 / 待办：未完成且与本期相关 ——
  const done = data.done || {};
  const periodVisitIds = new Set(visits.map((e) => e.id.replace(/^visit:/, '')));
  const todos: DigestEntry[] = [];
  for (const t of data.todoItems || []) {
    const todoId = str(t.id);
    if (todoId && done[todoId]) continue;
    const rawDue = str(t.dueDate);
    const due = validDate(rawDue);
    const flagged = isFlagged(t.flag);
    const linkedVisit = str(t.visitId);
    const relevant = (!!due && inPeriod(due, period))
      || (!!linkedVisit && periodVisitIds.has(linkedVisit))
      || (!rawDue && flagged);
    if (!relevant) continue;
    const text = str(t.text);
    const groupName = str(t.groupName);
    todos.push({
      id: `todo:${todoId}`,
      kind: 'todo',
      date: due,
      dateLabel: due ? `到期 ${due}` : rawDue ? `到期日 ${rawDue}` : '日期未定',
      title: `待办：${text || '内容未填写'}`,
      detail: [
        text ? '' : '内容未填写（空白不代表无需办理）',
        `分组：${groupName || '未记录'}`,
        `类型：${str(t.followType) || '未记录'}`,
        rawDue ? `到期日：${rawDue}${due ? '' : '（无法识别为日期）'}` : '到期日：未记录',
        flagged ? '已标记重点' : '',
        str(t.meta) ? `备注：${str(t.meta)}` : '',
      ].filter(Boolean).join('；'),
      source: {
        kind: 'todoItems',
        id: todoId,
        label: '待办提醒',
        date: due,
        detail: groupName || undefined,
      },
      uncertain: !due,
    });
  }
  todos.sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.id.localeCompare(b.id));
  for (const e of todos) {
    const when = e.date ? `计划 ${e.date}` : e.dateLabel;
    addQuestion(
      `复诊提醒/待办「${e.title.replace(/^待办：/, '')}」（${when}）：本次复诊时是否需要确认办理进度？`,
      e.source,
    );
  }

  const notes = [
    '本摘要仅在本地按当前档案已记录内容汇总，不做医学判断，不能替代医生意见。',
    '空白或未记录不等于正常或无异常；请以原始报告、原始记录和医生意见为准。',
    '仅比较本期内有明确日期、单位一致且为确定数值的检验记录；同日多次、日期缺失、范围值、定性结果或单位不同的记录不判断升降。',
    '用药的开始日期与结束日期分列，不混同；起止日期未记录时无法判断是否在本期开始或结束。',
    '待办仅列出未完成且到期日在本期、关联本期就诊或未定日期的重点事项。',
  ];
  const undatedTotal = undated.symptoms + undated.visits + undated.labs;
  if (undatedTotal > 0) {
    notes.push(`另有未填日期或日期无效的记录未纳入本期，也不据此判断变化：症状 ${undated.symptoms} 条、就诊 ${undated.visits} 条、检验 ${undated.labs} 条。`);
  }
  const labItemCount = labs.reduce((n, g) => n + g.entries.length, 0);
  if (symptoms.length + visits.length + labItemCount + medications.length + todos.length === 0) {
    notes.push('所选期间内没有可汇总的已记录条目；空白不代表没有症状、异常或用药。');
  }

  return { period, questions, symptoms, visits, labs, medications, todos, undated, notes };
}

export function formatDigestSource(source: DigestSource): string {
  const parts = [source.label || SOURCE_KIND_LABEL[source.kind] || source.kind];
  parts.push(source.date || '日期未记录');
  if (source.id) parts.push(`ID ${source.id}`);
  if (source.detail) parts.push(source.detail);
  return parts.join(' · ');
}

function formatEntry(e: DigestEntry, indent = ''): string {
  return `${indent}- ${e.dateLabel}｜${e.title}：${e.detail}\n${indent}  来源：${formatDigestSource(e.source)}`;
}

export function formatDigestText(result: DigestResult): string {
  const { period } = result;
  const lines: string[] = [];
  lines.push('健康变化摘要（本地生成，仅用于复诊准备）');
  lines.push(`期间：${period.label}（${period.modeLabel}）｜${period.start} 至 ${period.end}`);
  lines.push('');
  lines.push('说明：');
  for (const note of result.notes) lines.push(`- ${note}`);
  lines.push('');

  lines.push(`一、复诊问题清单（${result.questions.length} 条）`);
  if (result.questions.length) {
    result.questions.forEach((q, i) => {
      lines.push(`${i + 1}. ${q.text}`);
      lines.push(`   依据：${formatDigestSource(q.source)}`);
    });
  } else {
    lines.push('（本期未生成可核对来源的问题；空白不代表没有需要向医生咨询的情况。）');
  }
  lines.push('');

  lines.push(`二、近期症状（${result.symptoms.length} 条）`);
  if (result.symptoms.length) {
    for (const e of result.symptoms) lines.push(formatEntry(e));
  } else {
    lines.push('（本期未记录症状；未记录不等于没有症状。）');
  }
  lines.push('');

  lines.push(`三、就诊记录（${result.visits.length} 条）`);
  if (result.visits.length) {
    for (const e of result.visits) lines.push(formatEntry(e));
  } else {
    lines.push('（本期未记录就诊。）');
  }
  lines.push('');

  const labItems = result.labs.reduce((n, g) => n + g.entries.length, 0);
  lines.push(`四、检验变化（${result.labs.length} 组 / ${labItems} 条）`);
  if (result.labs.length) {
    for (const g of result.labs) {
      lines.push(`- ${g.name}${g.unit ? `（${g.unit}）` : ''}：${g.changeNote}`);
      for (const e of g.entries) {
        lines.push(`  - ${e.dateLabel}｜${e.detail}`);
        lines.push(`    来源：${formatDigestSource(e.source)}`);
      }
    }
  } else {
    lines.push('（本期未记录检验结果；未记录不等于没有异常。）');
  }
  lines.push('');

  lines.push(`五、用药变化（${result.medications.length} 条）`);
  if (result.medications.length) {
    for (const e of result.medications) lines.push(formatEntry(e));
  } else {
    lines.push('（本期未记录用药变化；未记录不等于没有用药。）');
  }
  lines.push('');

  lines.push(`六、复诊提醒 / 待办（${result.todos.length} 条）`);
  if (result.todos.length) {
    for (const e of result.todos) lines.push(formatEntry(e));
  } else {
    lines.push('（本期未列相关未完成待办。）');
  }
  return lines.join('\n');
}

export function digestCounts(result: DigestResult): DigestCounts {
  return {
    questions: result.questions.length,
    symptoms: result.symptoms.length,
    visits: result.visits.length,
    labGroups: result.labs.length,
    labItems: result.labs.reduce((n, g) => n + g.entries.length, 0),
    medications: result.medications.length,
    todos: result.todos.length,
    refs: collectAiRefs(result).length,
  };
}

export function collectAiRefs(result: DigestResult): DigestAiRef[] {
  const seen = new Set<string>();
  const refs: DigestAiRef[] = [];
  const add = (s: DigestSource) => {
    if (refs.length >= AI_REF_LIMIT || !s.id) return;
    const key = `${s.kind}:${s.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ kind: s.kind, id: s.id });
  };
  result.questions.forEach((q) => add(q.source));
  result.symptoms.forEach((e) => add(e.source));
  result.visits.forEach((e) => add(e.source));
  result.labs.forEach((g) => g.entries.forEach((e) => add(e.source)));
  result.medications.forEach((e) => add(e.source));
  result.todos.forEach((e) => add(e.source));
  return refs;
}

export function buildAiPrompt(result: DigestResult): string {
  const text = formatDigestText(result);
  const clipped = text.length > 6000
    ? `${text.slice(0, 6000)}\n…（本地摘要较长，已截断；完整内容请用“复制摘要”查看）`
    : text;
  return [
    '请帮我整理一份就诊准备材料。只能依据下面提供的当前档案本地摘要与引用记录，不要编造摘要中没有的信息，不要下诊断或做医学判断。',
    '请输出：1）复诊时可直接提问的问题清单（按主题分组，并保留每条依据的日期与来源）；2）近期症状、就诊、检验、用药变化要点；3）需要向医生核对的时间不确定、记录缺失或相互不一致之处。',
    '必须保留这些限制：时间不确定时不推断升降；用药开始与结束不混同；空白或未记录不等于没有异常；结尾注明“仅供整理参考，请以原始报告和医生意见为准”。',
    '',
    clipped,
  ].join('\n');
}

export function resolveAiAvailability(status: unknown, catalog?: unknown): AiAvailability {
  const st = (status && typeof status === 'object' ? status : {}) as { configured?: unknown; model?: unknown };
  if (!st.configured) {
    return {
      available: false,
      model: '',
      message: '当前未配置可用的 AI 模型，无法调用 AI 整理；可复制本地摘要，或先到连接设置完成模型配置。',
    };
  }
  let model = typeof st.model === 'string' ? st.model.trim() : '';
  if (!model) {
    const cat = (catalog && typeof catalog === 'object' ? catalog : {}) as { models?: unknown };
    const list: unknown[] = Array.isArray(cat.models) ? cat.models : Array.isArray(catalog) ? catalog : [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const id = (item as { id?: unknown }).id;
      if (typeof id === 'string' && id.trim()) {
        model = id.trim();
        break;
      }
    }
  }
  if (!model) {
    return {
      available: false,
      model: '',
      message: '已配置 AI，但未获取到可用模型，无法调用 AI 整理。',
    };
  }
  return {
    available: true,
    model,
    message: `当前可用模型：${model}`,
  };
}
