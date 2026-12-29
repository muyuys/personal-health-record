// 统一时间线数据模型：合并就诊、报告、用药与日常记录，支持主题/条件筛选。
import type {
  Lab,
  Medication,
  Report,
  Snapshot,
  Visit,
  Vital,
} from '../../api/types';
import {
  medEventLabel,
  medStatusLabel,
  readMedEvents,
  type MedEvent,
} from '../meds/medEvents';
import {
  readCustomThemes,
  type ThemeLinks,
} from '../themes/themesModel';

export interface TimelineFilter {
  themeId?: string;
  hospital?: string;
  department?: string;
  medName?: string;
  metricName?: string;
  includeDaily?: boolean;
}

export interface TimelineChild {
  kind: 'report' | 'lab' | 'med' | 'note';
  id?: string;
  title: string;
  detail: string;
}

export interface TimelineNode {
  id: string;
  kind: 'visit' | 'report' | 'med' | 'symptom' | 'vital' | 'weight' | 'sleep';
  date: string;
  month: string;
  title: string;
  subtitle: string;
  summary: string;
  hospital?: string;
  department?: string;
  children: TimelineChild[];
}

export interface TimelineMonthGroup {
  month: string;
  nodes: TimelineNode[];
}

const UNDATED_MONTH = '日期待确认';

function clean(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function rows<T>(value: T[] | undefined | null): T[] {
  return Array.isArray(value) ? value : [];
}

function uniqueSorted(values: unknown[]): string[] {
  const seen = new Set<string>();
  for (const value of values) {
    const text = clean(value);
    if (text) seen.add(text);
  }
  return Array.from(seen).sort((a, b) => a.localeCompare(b, 'zh'));
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function numText(value: number | null): string {
  return value === null ? '—' : String(value);
}

function normalizeIsoDate(value: unknown): string {
  const text = clean(value);
  const match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(text);
  if (!match) return '';
  const month = match[2].padStart(2, '0');
  const day = match[3].padStart(2, '0');
  return `${match[1]}-${month}-${day}`;
}

function monthOf(date: string): string {
  return date ? date.slice(0, 7) : UNDATED_MONTH;
}

function metricNameOf(lab: Lab): string {
  return clean(lab.stdName) || clean(lab.name);
}

function labValueText(lab: Lab): string {
  const value = finiteOrNull(lab.value);
  const numberText = value === null ? '' : `${clean(lab.comparator)}${value}`;
  const raw = numberText || clean(lab.qualitative) || '未记录';
  const unit = clean(lab.unit);
  return unit ? `${raw} ${unit}` : raw;
}

function isAbnormalLab(lab: Lab): boolean {
  const flag = clean(lab.flag).toLowerCase();
  if (!flag) return false;
  return !['normal', 'n', '正常', 'ok', 'none', '-'].includes(flag);
}

function labFlagText(flag: unknown): string {
  const value = clean(flag);
  const lower = value.toLowerCase();
  if (!lower || ['normal', 'n', '正常', 'ok', 'none', '-'].includes(lower)) return '';
  if (lower === 'h' || lower === 'high' || value === '偏高') return '偏高';
  if (lower === 'l' || lower === 'low' || value === '偏低') return '偏低';
  return value;
}

function pickDisplayLabs(source: Lab[]): Lab[] {
  const abnormal = source.filter(isAbnormalLab);
  return abnormal.length > 0 ? abnormal : source.slice(0, 5);
}

function labChild(lab: Lab): TimelineChild {
  const id = clean(lab.id);
  const title = metricNameOf(lab) || '检验指标';
  const detail = [labValueText(lab), labFlagText(lab.flag)].filter(Boolean).join(' · ');
  return id
    ? { kind: 'lab', id, title, detail }
    : { kind: 'lab', title, detail };
}

function reportDetailText(report: Report, reportLabs: Lab[]): string {
  const parts = [clean(report.hospital), clean(report.panel) || clean(report.specimen)];
  const abnormalCount = reportLabs.filter(isAbnormalLab).length;
  const countText = reportLabs.length > 0 ? `${reportLabs.length} 项结果` : '暂无检验结果';
  parts.push(abnormalCount > 0 ? `${countText}（异常 ${abnormalCount} 项）` : countText);
  return parts.filter(Boolean).join(' · ') || '检查报告';
}

function medChild(med: Medication): TimelineChild {
  const id = clean(med.id);
  const title = clean(med.name) || '用药';
  const detail = [
    clean(med.dose),
    clean(med.frequency),
    clean(med.route),
    clean(med.purpose),
  ].filter(Boolean).join(' · ') || '用药记录';
  return id
    ? { kind: 'med', id, title, detail }
    : { kind: 'med', title, detail };
}

function visitReportIds(visit: Visit): string[] {
  const out: string[] = [];
  const push = (value: unknown): void => {
    const id = clean(value);
    if (id && !out.includes(id)) out.push(id);
  };
  push(visit.reportId);
  if (Array.isArray(visit.reportIds)) {
    for (const id of visit.reportIds) push(id);
  }
  return out;
}

function vitalValueText(vital: Vital): string {
  const systolic = finiteOrNull(vital.systolic);
  const diastolic = finiteOrNull(vital.diastolic);
  const pulse = finiteOrNull(vital.pulse);
  const temperature = finiteOrNull(vital.temperature);
  const spo2 = finiteOrNull(vital.spo2);
  const glucose = finiteOrNull(vital.glucose);
  const parts: string[] = [];
  if (systolic !== null || diastolic !== null) {
    parts.push(`${numText(systolic)}/${numText(diastolic)} mmHg`);
  }
  if (pulse !== null) parts.push(`心率 ${pulse} 次/分`);
  if (temperature !== null) parts.push(`体温 ${temperature}℃`);
  if (spo2 !== null) parts.push(`血氧 ${spo2}%`);
  if (glucose !== null) {
    const tagRaw = clean(vital.glucoseTag);
    const tagMap: Record<string, string> = { fasting: '空腹', post2h: '餐后2h', random: '随机' };
    const tag = tagMap[tagRaw] || tagRaw;
    parts.push(`血糖 ${glucose} mmol/L${tag ? `（${tag}）` : ''}`);
  }
  return parts.join(' / ');
}

export function extractTimelineFacetOptions(data: Snapshot): {
  hospitals: string[];
  departments: string[];
  medNames: string[];
  metricNames: string[];
} {
  const visits = rows(data?.visits);
  const reports = rows(data?.reports);
  const labs = rows(data?.labs);
  const medications = rows(data?.medications);
  return {
    hospitals: uniqueSorted([
      ...visits.map((visit) => visit.hospital),
      ...reports.map((report) => report.hospital),
    ]),
    departments: uniqueSorted(visits.map((visit) => visit.department)),
    medNames: uniqueSorted(medications.map((med) => med.name)),
    metricNames: uniqueSorted(labs.map(metricNameOf)),
  };
}

export function buildUnifiedTimeline(
  data: Snapshot,
  filter: TimelineFilter = {},
): TimelineMonthGroup[] {
  const visits = rows(data?.visits);
  const reports = rows(data?.reports);
  const labs = rows(data?.labs);
  const medications = rows(data?.medications);
  const vitals = rows(data?.vitals);
  const symptoms = rows(data?.symptoms);
  const weights = rows(data?.weights);
  const sleepLogs = rows(data?.sleepLogs);

  const themeId = clean(filter.themeId);
  let themeLinks: ThemeLinks | null = null;
  if (themeId) {
    const theme = readCustomThemes(data).find((item) => item.id === themeId);
    themeLinks = theme
      ? theme.links
      : { visits: [], reports: [], labs: [], vitals: [], medications: [], todos: [] };
  }
  const allowedVisits = themeLinks ? new Set(themeLinks.visits) : null;
  const allowedReports = themeLinks ? new Set(themeLinks.reports) : null;
  const allowedLabs = themeLinks ? new Set(themeLinks.labs) : null;
  const allowedVitals = themeLinks ? new Set(themeLinks.vitals) : null;
  const allowedMeds = themeLinks ? new Set(themeLinks.medications) : null;

  const hospitalFilter = clean(filter.hospital).toLowerCase();
  const departmentFilter = clean(filter.department).toLowerCase();
  const medNameFilter = clean(filter.medName).toLowerCase();
  const metricFilter = clean(filter.metricName).toLowerCase();

  const includeDaily = filter.includeDaily !== false
    && !themeLinks
    && !hospitalFilter
    && !departmentFilter
    && !medNameFilter
    && !metricFilter;

  const themeAllows = (allowed: Set<string> | null, id: string): boolean =>
    allowed === null || allowed.has(id);

  const equalsFilter = (value: unknown, expected: string): boolean =>
    !expected || clean(value).toLowerCase() === expected;

  const visitById = new Map<string, Visit>();
  for (const visit of visits) {
    const id = clean(visit.id);
    if (id && !visitById.has(id)) visitById.set(id, visit);
  }

  const reportById = new Map<string, Report>();
  for (const report of reports) {
    const id = clean(report.id);
    if (id && !reportById.has(id)) reportById.set(id, report);
  }

  const reportVisits = new Map<string, Visit[]>();
  const medicationsByVisit = new Map<string, Medication[]>();
  for (const visit of visits) {
    for (const reportId of visitReportIds(visit)) {
      const list = reportVisits.get(reportId) || [];
      list.push(visit);
      reportVisits.set(reportId, list);
    }
  }

  const medById = new Map<string, Medication>();
  for (const med of medications) {
    const id = clean(med.id);
    if (id && !medById.has(id)) medById.set(id, med);
    const visitId = clean(med.visitId);
    if (visitId) {
      const list = medicationsByVisit.get(visitId) || [];
      list.push(med);
      medicationsByVisit.set(visitId, list);
    }
  }

  const labsByReport = new Map<string, Lab[]>();
  for (const lab of labs) {
    const reportId = clean(lab.reportId);
    if (!reportId) continue;
    const list = labsByReport.get(reportId) || [];
    list.push(lab);
    labsByReport.set(reportId, list);
  }

  const reportHospitalOf = (report: Report): string => {
    const own = clean(report.hospital);
    if (own) return own;
    for (const visit of reportVisits.get(clean(report.id)) || []) {
      const hospital = clean(visit.hospital);
      if (hospital) return hospital;
    }
    return '';
  };

  const reportDepartmentsOf = (report: Report): string[] => {
    const out: string[] = [];
    for (const visit of reportVisits.get(clean(report.id)) || []) {
      const department = clean(visit.department);
      if (department && !out.includes(department)) out.push(department);
    }
    return out;
  };

  const reportLabsFor = (reportId: string): Lab[] =>
    (labsByReport.get(reportId) || []).filter((lab) =>
      themeAllows(allowedLabs, clean(lab.id)));

  const metricMatchesLab = (lab: Lab): boolean =>
    !metricFilter || metricNameOf(lab).toLowerCase() === metricFilter;

  const reportDisplayLabs = (reportId: string): Lab[] => {
    const base = reportLabsFor(reportId);
    return metricFilter ? base.filter(metricMatchesLab) : base;
  };

  const visitOfMed = (med: Medication | undefined): Visit | undefined => {
    if (!med) return undefined;
    const visitId = clean(med.visitId);
    return visitId ? visitById.get(visitId) : undefined;
  };

  const medNameMatches = (med: Medication): boolean =>
    !medNameFilter || clean(med.name).toLowerCase() === medNameFilter;

  const medPassesScope = (med: Medication): boolean => {
    if (!themeAllows(allowedMeds, clean(med.id))) return false;
    if (!medNameMatches(med)) return false;
    if (hospitalFilter || departmentFilter) {
      const visit = visitOfMed(med);
      if (!visit) return false;
      if (hospitalFilter && !equalsFilter(visit.hospital, hospitalFilter)) return false;
      if (departmentFilter && !equalsFilter(visit.department, departmentFilter)) return false;
    }
    return true;
  };

  const visitMeds = (visit: Visit): Medication[] =>
    (medicationsByVisit.get(clean(visit.id)) || []).filter(medPassesScope);

  const visitQualifiedReports = (visit: Visit): Report[] => {
    const out: Report[] = [];
    for (const reportId of visitReportIds(visit)) {
      const report = reportById.get(reportId);
      if (!report) continue;
      if (!themeAllows(allowedReports, reportId)) continue;
      if (metricFilter && reportDisplayLabs(reportId).length === 0) continue;
      out.push(report);
    }
    return out;
  };

  const visitPassesScope = (visit: Visit): boolean => {
    if (!themeAllows(allowedVisits, clean(visit.id))) return false;
    if (hospitalFilter && !equalsFilter(visit.hospital, hospitalFilter)) return false;
    if (departmentFilter && !equalsFilter(visit.department, departmentFilter)) return false;
    if (medNameFilter && visitMeds(visit).length === 0) return false;
    if (metricFilter) {
      const hasMetricReport = visitReportIds(visit).some((reportId) => {
        if (!reportById.has(reportId)) return false;
        if (!themeAllows(allowedReports, reportId)) return false;
        return reportDisplayLabs(reportId).length > 0;
      });
      if (!hasMetricReport) return false;
    }
    return true;
  };

  const nodes: TimelineNode[] = [];
  const consumedReportIds = new Set<string>();

  for (const visit of visits) {
    if (!visitPassesScope(visit)) continue;
    const id = clean(visit.id);
    const date = normalizeIsoDate(visit.date);
    const hospital = clean(visit.hospital);
    const department = clean(visit.department);
    const children: TimelineChild[] = [];

    for (const report of visitQualifiedReports(visit)) {
      const reportId = clean(report.id);
      const displayLabs = reportDisplayLabs(reportId);
      children.push({
        kind: 'report',
        id: reportId,
        title: clean(report.title) || '未命名报告',
        detail: reportDetailText(report, displayLabs),
      });
      for (const lab of pickDisplayLabs(displayLabs)) children.push(labChild(lab));
    }

    const diagnosisDetail = [clean(visit.diagnosis), clean(visit.summary)].filter(Boolean).join(' · ')
      || clean(visit.chief)
      || '未记录';
    children.push({ kind: 'note', title: '医生诊断摘要', detail: diagnosisDetail });

    for (const med of visitMeds(visit)) children.push(medChild(med));

    const doctor = clean(visit.doctor);
    const node: TimelineNode = {
      id,
      kind: 'visit',
      date,
      month: monthOf(date),
      title: [department, hospital].filter(Boolean).join(' · ') || clean(visit.visitType) || '就诊记录',
      subtitle: [clean(visit.visitType), doctor ? `医生 ${doctor}` : ''].filter(Boolean).join(' · ') || '就诊记录',
      summary: [clean(visit.chief), clean(visit.diagnosis), clean(visit.summary)]
        .filter(Boolean)
        .join(' · ') || clean(visit.note) || '就诊记录',
      children,
    };
    if (hospital) node.hospital = hospital;
    if (department) node.department = department;
    nodes.push(node);

    for (const reportId of visitReportIds(visit)) consumedReportIds.add(reportId);
  }

  for (const report of reports) {
    const id = clean(report.id);
    if (!id || consumedReportIds.has(id)) continue;
    if (!themeAllows(allowedReports, id)) continue;
    if (medNameFilter) continue;
    if (metricFilter && reportDisplayLabs(id).length === 0) continue;
    const hospital = reportHospitalOf(report);
    if (hospitalFilter && !equalsFilter(hospital, hospitalFilter)) continue;
    if (departmentFilter) {
      const departments = reportDepartmentsOf(report).map((item) => item.toLowerCase());
      if (!departments.includes(departmentFilter)) continue;
    }

    const date = normalizeIsoDate(report.date);
    const displayLabs = reportDisplayLabs(id);
    const node: TimelineNode = {
      id,
      kind: 'report',
      date,
      month: monthOf(date),
      title: clean(report.title) || '未命名报告',
      subtitle: [
        hospital,
        clean(report.panel) || clean(report.specimen),
      ].filter(Boolean).join(' · ') || '检查报告',
      summary: [reportDetailText(report, displayLabs), clean(report.note)].filter(Boolean).join(' · '),
      children: pickDisplayLabs(displayLabs).map(labChild),
    };
    if (hospital) node.hospital = hospital;
    nodes.push(node);
  }

  if (!metricFilter) {
    for (const med of medications) {
      if (!medPassesScope(med)) continue;
      const id = clean(med.id);
      const date = normalizeIsoDate(med.startDate);
      const visit = visitOfMed(med);
      const hospital = visit ? clean(visit.hospital) : '';
      const department = visit ? clean(visit.department) : '';
      const statusText = medStatusLabel(med.status) || clean(med.status) || '状态待确认';
      const endDate = clean(med.endDate);
      const node: TimelineNode = {
        id,
        kind: 'med',
        date,
        month: monthOf(date),
        title: clean(med.name) || '用药',
        subtitle: [
          clean(med.dose),
          clean(med.frequency),
          clean(med.route),
          statusText,
        ].filter(Boolean).join(' · ') || '用药记录',
        summary: [
          clean(med.dose),
          clean(med.frequency),
          clean(med.route),
          clean(med.purpose),
          statusText,
          endDate ? `至 ${endDate}` : '',
        ].filter(Boolean).join(' · ') || clean(med.note) || '用药记录',
        children: [],
      };
      if (hospital) node.hospital = hospital;
      if (department) node.department = department;
      nodes.push(node);
    }

    const events: MedEvent[] = readMedEvents(data);
    for (const event of events) {
      const medId = clean(event.medId);
      if (!themeAllows(allowedMeds, medId)) continue;
      const med = medById.get(medId);
      if (medNameFilter && !(med && medNameMatches(med))) continue;
      const visit = visitOfMed(med);
      if (hospitalFilter || departmentFilter) {
        if (!visit) continue;
        if (hospitalFilter && !equalsFilter(visit.hospital, hospitalFilter)) continue;
        if (departmentFilter && !equalsFilter(visit.department, departmentFilter)) continue;
      }

      const date = normalizeIsoDate(event.date);
      const label = medEventLabel(event.kind) || '用药事件';
      const hospital = visit ? clean(visit.hospital) : '';
      const department = visit ? clean(visit.department) : '';
      const node: TimelineNode = {
        id: clean(event.id),
        kind: 'med',
        date,
        month: monthOf(date),
        title: clean(med?.name) || medId || '用药',
        subtitle: label,
        summary: [
          label,
          clean(event.dose) ? `剂量 ${clean(event.dose)}` : '',
          clean(event.note),
        ].filter(Boolean).join(' · ') || '用药事件',
        children: [],
      };
      if (hospital) node.hospital = hospital;
      if (department) node.department = department;
      nodes.push(node);
    }
  }

  if (includeDaily) {
    for (const vital of vitals) {
      if (!themeAllows(allowedVitals, clean(vital.id))) continue;
      const date = normalizeIsoDate(vital.date);
      const values = vitalValueText(vital);
      const time = clean(vital.measuredTime);
      nodes.push({
        id: clean(vital.id),
        kind: 'vital',
        date,
        month: monthOf(date),
        title: '生命体征',
        subtitle: values || '未记录数值',
        summary: [time, values, clean(vital.note)].filter(Boolean).join(' · ') || '生命体征',
        children: [],
      });
    }

    for (const symptom of symptoms) {
      const date = normalizeIsoDate(symptom.date);
      const part = clean(symptom.part);
      const severity = clean(symptom.severity);
      const trigger = clean(symptom.trigger);
      nodes.push({
        id: clean(symptom.id),
        kind: 'symptom',
        date,
        month: monthOf(date),
        title: part ? `症状：${part}` : '症状记录',
        subtitle: [severity, trigger].filter(Boolean).join(' · ') || '症状记录',
        summary: [part, severity, trigger, clean(symptom.note)].filter(Boolean).join(' · ') || '症状记录',
        children: [],
      });
    }

    for (const weight of weights) {
      const date = normalizeIsoDate(weight.date);
      const kg = finiteOrNull(weight.kg);
      const waist = finiteOrNull(weight.waist);
      const bmi = finiteOrNull(weight.bmi);
      const subtitle = [
        kg !== null ? `体重 ${kg} kg` : '',
        bmi !== null ? `BMI ${bmi}` : '',
        waist !== null ? `腰围 ${waist} cm` : '',
      ].filter(Boolean).join(' · ') || '未记录数值';
      nodes.push({
        id: clean(weight.id),
        kind: 'weight',
        date,
        month: monthOf(date),
        title: '体重',
        subtitle,
        summary: [clean(weight.tag), clean(weight.note)].filter(Boolean).join(' · ') || '体重记录',
        children: [],
      });
    }

    for (const sleep of sleepLogs) {
      const date = normalizeIsoDate(sleep.date);
      const hours = finiteOrNull(sleep.hours);
      const minutes = finiteOrNull(sleep.minutes);
      const score = finiteOrNull(sleep.score);
      const duration: string[] = [];
      if (hours !== null) duration.push(`${hours} 小时`);
      if (minutes !== null) duration.push(`${minutes} 分钟`);
      const bedtime = clean(sleep.bedtime);
      const wake = clean(sleep.wake);
      const timeRange = [bedtime, wake].filter(Boolean).join(' - ');
      nodes.push({
        id: clean(sleep.id),
        kind: 'sleep',
        date,
        month: monthOf(date),
        title: '睡眠',
        subtitle: [duration.join(' '), score !== null ? `评分 ${score}` : ''].filter(Boolean).join(' · ') || '未记录时长',
        summary: [timeRange, clean(sleep.source) ? `来源 ${clean(sleep.source)}` : '', clean(sleep.note)]
          .filter(Boolean)
          .join(' · ') || '睡眠记录',
        children: [],
      });
    }
  }

  const groups = new Map<string, TimelineNode[]>();
  for (const node of nodes) {
    const list = groups.get(node.month) || [];
    list.push(node);
    groups.set(node.month, list);
  }

  const months = Array.from(groups.keys()).sort((a, b) => {
    if (a === UNDATED_MONTH) return 1;
    if (b === UNDATED_MONTH) return -1;
    return b.localeCompare(a);
  });

  return months.map((month) => {
    const list = (groups.get(month) || []).slice().sort((a, b) => {
      if (a.date !== b.date) {
        if (!a.date) return 1;
        if (!b.date) return -1;
        return b.date.localeCompare(a.date);
      }
      return a.id.localeCompare(b.id) || a.kind.localeCompare(b.kind);
    });
    return { month, nodes: list };
  });
}
