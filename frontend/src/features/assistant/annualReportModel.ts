// 年度健康报告数据模型：按年份汇总档案记录，并输出结构化、可复制/打印的 Markdown。
import type { Lab, Medication, Snapshot } from '../../api/types';

export interface AnnualHealthReport {
  year: string;
  visitCount: number;
  reportCount: number;
  labCount: number;
  abnormalLabs: { date: string; name: string; valueText: string; unit: string; flag: string; reportId: string }[];
  medications: { id: string; name: string; status: string; period: string }[];
  missingOriginalReports: { id: string; date: string; title: string }[];
  visits: { id: string; date: string; hospital: string; department: string; diagnosis: string }[];
}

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

function compareDateDesc(aDate: string, bDate: string, aId: string, bId: string): number {
  return clean(bDate).localeCompare(clean(aDate)) || clean(aId).localeCompare(clean(bId));
}

function labValueText(l: Lab): string {
  const value = l.value;
  const num = typeof value === 'number' && Number.isFinite(value)
    ? `${l.comparator || ''}${Number(value.toPrecision(10))}`
    : '';
  return num || clean(l.qualitative) || '未记录';
}

function medicationInYear(m: Medication, year: string): boolean {
  const startYear = yearFromDate(m.startDate);
  const endYear = yearFromDate(m.endDate);
  if (startYear && startYear > year) return false;
  if (endYear && endYear < year) return false;
  if (startYear || endYear) return true;
  if (m.createdAt) return String(new Date(m.createdAt).getFullYear()) === year;
  return clean(m.status) === 'active';
}

function medicationPeriod(m: Medication): string {
  const start = clean(m.startDate);
  const end = clean(m.endDate);
  if (start && end) return `${start} ~ ${end}`;
  if (start) return `${start} 起`;
  if (end) return `至 ${end}`;
  return '起止日期未记录';
}

/** 从就诊、报告、检验记录中提取去重并降序排列的 4 位年份。 */
export function availableReportYears(data: Snapshot): string[] {
  const years = new Set<string>();
  const dated = [...rows(data.visits), ...rows(data.reports), ...rows(data.labs)];
  for (const item of dated) {
    const year = yearFromDate(item.date);
    if (/^\d{4}$/.test(year)) years.add(year);
  }
  return Array.from(years).sort((a, b) => b.localeCompare(a));
}

/** 汇总指定年份的就诊、报告、检验、异常检验项、用药和缺失原件报告。 */
export function buildAnnualHealthReport(data: Snapshot, year: string): AnnualHealthReport {
  const targetYear = clean(year);

  const visits = rows(data.visits)
    .filter((v) => yearFromDate(v.date) === targetYear && clean(v.id))
    .slice()
    .sort((a, b) => compareDateDesc(a.date, b.date, a.id, b.id))
    .map((v) => ({
      id: clean(v.id),
      date: clean(v.date),
      hospital: clean(v.hospital),
      department: clean(v.department),
      diagnosis: clean(v.diagnosis),
    }));

  const reports = rows(data.reports)
    .filter((r) => yearFromDate(r.date) === targetYear && clean(r.id))
    .slice()
    .sort((a, b) => compareDateDesc(a.date, b.date, a.id, b.id));

  const labsInYear = rows(data.labs)
    .filter((l) => yearFromDate(l.date) === targetYear)
    .slice()
    .sort((a, b) => compareDateDesc(a.date, b.date, clean(a.id), clean(b.id)));

  const abnormalLabs = labsInYear
    .filter((l) => isAbnormalFlag(l.flag))
    .map((l) => ({
      date: clean(l.date),
      name: clean(l.name) || clean(l.stdName),
      valueText: labValueText(l),
      unit: clean(l.unit),
      flag: clean(l.flag),
      reportId: clean(l.reportId),
    }));

  const medications = rows(data.medications)
    .filter((m) => clean(m.id) && medicationInYear(m, targetYear))
    .slice()
    .sort(
      (a, b) =>
        clean(b.startDate).localeCompare(clean(a.startDate)) || clean(a.id).localeCompare(clean(b.id)),
    )
    .map((m) => ({
      id: clean(m.id),
      name: clean(m.name),
      status: clean(m.status),
      period: medicationPeriod(m),
    }));

  const missingOriginalReports = reports
    .filter((r) => !clean(r.file))
    .map((r) => ({
      id: clean(r.id),
      date: clean(r.date),
      title: clean(r.title) || '未命名报告',
    }));

  return {
    year: targetYear,
    visitCount: visits.length,
    reportCount: reports.length,
    labCount: labsInYear.length,
    abnormalLabs,
    medications,
    missingOriginalReports,
    visits,
  };
}

function mdCell(value: string): string {
  const text = clean(value);
  if (!text) return '—';
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** 把年度健康报告格式化为结构化 Markdown，附来源追溯说明。 */
export function formatAnnualReportMarkdown(report: AnnualHealthReport): string {
  const lines: string[] = [];

  lines.push(`# ${report.year} 年年度健康总结`, '');

  lines.push('## 一、年度概况', '');
  lines.push(`- 就诊记录：${report.visitCount} 条`);
  lines.push(`- 检查报告：${report.reportCount} 份`);
  lines.push(`- 检验指标：${report.labCount} 项，其中异常 ${report.abnormalLabs.length} 项`);
  lines.push(`- 用药记录：${report.medications.length} 条`);
  lines.push(`- 缺失原件报告：${report.missingOriginalReports.length} 份`);
  lines.push('');

  lines.push('## 二、就诊记录', '');
  if (report.visits.length) {
    lines.push('| 记录编号 | 日期 | 医院 | 科室 | 诊断 |', '| --- | --- | --- | --- | --- |');
    for (const v of report.visits) {
      lines.push(
        `| ${mdCell(v.id)} | ${mdCell(v.date)} | ${mdCell(v.hospital)} | ${mdCell(v.department)} | ${mdCell(v.diagnosis)} |`,
      );
    }
  } else {
    lines.push('本年度无就诊记录。');
  }
  lines.push('');

  lines.push('## 三、异常检验项', '');
  if (report.abnormalLabs.length) {
    lines.push(
      '| 日期 | 指标 | 结果 | 单位 | 提示 | 来源报告编号 |',
      '| --- | --- | --- | --- | --- | --- |',
    );
    for (const lab of report.abnormalLabs) {
      lines.push(
        `| ${mdCell(lab.date)} | ${mdCell(lab.name)} | ${mdCell(lab.valueText)} | ${mdCell(lab.unit)} | ${mdCell(lab.flag)} | ${mdCell(lab.reportId)} |`,
      );
    }
  } else {
    lines.push('本年度无异常检验项。');
  }
  lines.push('');

  lines.push('## 四、用药记录', '');
  if (report.medications.length) {
    lines.push('| 记录编号 | 药品名称 | 状态 | 用药期间 |', '| --- | --- | --- | --- |');
    for (const med of report.medications) {
      lines.push(
        `| ${mdCell(med.id)} | ${mdCell(med.name)} | ${mdCell(med.status)} | ${mdCell(med.period)} |`,
      );
    }
  } else {
    lines.push('本年度无用药记录。');
  }
  lines.push('');

  lines.push('## 五、缺失原件的报告', '');
  if (report.missingOriginalReports.length) {
    lines.push('| 报告编号 | 日期 | 报告名称 |', '| --- | --- | --- |');
    for (const item of report.missingOriginalReports) {
      lines.push(`| ${mdCell(item.id)} | ${mdCell(item.date)} | ${mdCell(item.title)} |`);
    }
  } else {
    lines.push('本年度报告均已保存原件。');
  }
  lines.push('');

  lines.push('## 六、来源追溯说明', '');
  lines.push('');
  lines.push(`- 本总结由健康档案中 ${report.year} 年的真实记录汇总生成，未做推断或补录。`);
  lines.push('- “记录编号”“来源报告编号”列对应档案中的原始记录 ID，可在对应模块中按编号核对原始数据。');
  lines.push('- 检验结果保留原始数值表达与原始单位，未做跨单位换算；未记录的信息以“—”或“未记录”显示。');
  lines.push('- 异常检验项按原始记录的提示标记（flag）筛选，标记本身按原值保留。');
  lines.push('- 本总结仅供个人健康管理参考，不替代医生的诊断与治疗建议。');
  lines.push('');

  return lines.join('\n');
}
