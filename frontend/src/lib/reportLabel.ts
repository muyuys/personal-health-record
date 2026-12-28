// 报告可区分标签：两院同日同名、甚至同院同日同名同样本的多份报告，
// 在报告选择器和来源筛选里仍能分辨，同时始终以 report.id 作为绑定值。
// 纯函数，供 ImportModal / LabsAllView / ReportPicker 共用。

export interface ReportLabelSource {
  id: string;
  date?: string;
  title?: string;
  hospital?: string;
  specimen?: string;
  panel?: string;
  createdAt?: number;
}

export interface LabReportRef {
  reportId?: string;
}

export interface ReportLabelEntry {
  id: string;
  date: string;
  title: string;
  hospital: string;
  specimen: string;
  resultCount: number;
  /** 同一「日期 + 标题 + 医院 + 样本」分组内的序号，从 1 开始 */
  duplicateIndex: number;
  /** 该分组内的报告总数；为 1 表示没有同名冲突 */
  duplicateTotal: number;
  duplicateKey: string;
  /** 完整单行标签：日期、标题、医院、样本、结果数；仍重复时附第 i/n 份 */
  label: string;
  /** 紧凑展示用：标题，重名时附（第 i/n 份） */
  titleWithIndex: string;
}

const clean = (value: unknown) => String(value ?? '').trim();

export function reportIdentityKey(report: ReportLabelSource): string {
  return [
    clean(report.date),
    clean(report.title).toLowerCase(),
    clean(report.hospital).toLowerCase(),
    clean(report.specimen).toLowerCase(),
  ].join('\u0001');
}

export function countReportResults(labs: readonly LabReportRef[] = []): Map<string, number> {
  const counts = new Map<string, number>();
  for (const lab of labs) {
    const id = clean(lab?.reportId);
    if (!id) continue;
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  return counts;
}

/** 选择器统一排序：日期倒序、新存优先，最后按 id 稳定排序。 */
export function sortReportsForPicker<T extends ReportLabelSource>(reports: readonly T[]): T[] {
  return reports.slice().sort((a, b) =>
    clean(b.date).localeCompare(clean(a.date))
    || (b.createdAt || 0) - (a.createdAt || 0)
    || a.id.localeCompare(b.id));
}

/**
 * 为报告生成可区分标签。传入顺序决定同组内序号（建议先经 sortReportsForPicker）。
 * 相同判定只看原始日期/标题/医院/样本，因此缺字段的报告也会被归到一起并按序号区分。
 */
export function buildReportLabels(
  reports: readonly ReportLabelSource[],
  labs: readonly LabReportRef[] = [],
): ReportLabelEntry[] {
  const counts = countReportResults(labs);
  const totals = new Map<string, number>();
  for (const report of reports) {
    const key = reportIdentityKey(report);
    totals.set(key, (totals.get(key) || 0) + 1);
  }
  const seen = new Map<string, number>();
  return reports.map((report) => {
    const key = reportIdentityKey(report);
    const total = totals.get(key) || 1;
    const index = (seen.get(key) || 0) + 1;
    seen.set(key, index);
    const date = clean(report.date) || '日期待确认';
    const title = clean(report.title) || '未命名报告';
    const hospital = clean(report.hospital) || '医院未填';
    const specimen = clean(report.specimen) || '样本未填';
    const resultCount = counts.get(report.id) || 0;
    const duplicate = total > 1;
    let label = `${date}　${title}　·　${hospital}　·　${specimen}　·　${resultCount} 项结果`;
    if (duplicate) label += `　·　第 ${index}/${total} 份`;
    return {
      id: report.id,
      date,
      title,
      hospital,
      specimen,
      resultCount,
      duplicateIndex: index,
      duplicateTotal: total,
      duplicateKey: key,
      label,
      titleWithIndex: duplicate ? `${title}（第 ${index}/${total} 份）` : title,
    };
  });
}

export function reportLabelMap(
  reports: readonly ReportLabelSource[],
  labs: readonly LabReportRef[] = [],
): Map<string, ReportLabelEntry> {
  const map = new Map<string, ReportLabelEntry>();
  for (const entry of buildReportLabels(reports, labs)) map.set(entry.id, entry);
  return map;
}
