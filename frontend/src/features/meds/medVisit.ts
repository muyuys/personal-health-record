// 用药关联就诊的展示标签：同日多次就诊时补充医院、科室、已知时间或摘要，并用序号区分。
export interface VisitLabelInput {
  id?: string;
  date?: string;
  visitType?: string;
  hospital?: string;
  department?: string;
  chief?: string;
  diagnosis?: string;
  summary?: string;
  note?: string;
  time?: string;
  visitTime?: string;
}

const cleanText = (value: unknown): string => String(value ?? '').trim();

function snippet(value: string, max = 14): string {
  if (!value) return '';
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/** 返回 id -> 标签，输入顺序即同日序号顺序。 */
export function visitDisplayLabels(visits: VisitLabelInput[] | null | undefined): Map<string, string> {
  const list = Array.isArray(visits) ? visits : [];
  const dateCounts = new Map<string, number>();
  for (const v of list) {
    const key = cleanText(v.date);
    dateCounts.set(key, (dateCounts.get(key) || 0) + 1);
  }
  const seen = new Map<string, number>();
  const labels = new Map<string, string>();
  for (const v of list) {
    const id = cleanText(v.id);
    if (!id) continue;
    const rawDate = cleanText(v.date);
    const dateMatch = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}:\d{2}))?/.exec(rawDate);
    const date = dateMatch ? dateMatch[1] : (rawDate || '日期未填');
    const time = cleanText(v.time) || cleanText(v.visitTime) || (dateMatch && dateMatch[2]) || '';
    const type = cleanText(v.visitType) || '就诊';
    const orgParts = [cleanText(v.hospital), cleanText(v.department)].filter(Boolean);
    const fallback = snippet(
      cleanText(v.chief) || cleanText(v.diagnosis) || cleanText(v.summary) || cleanText(v.note),
    );
    const org = orgParts.length
      ? orgParts.join(' · ')
      : (fallback || `编号 ${id.slice(-4)}`);
    const dateKey = cleanText(v.date);
    const total = dateCounts.get(dateKey) || 1;
    let dup = '';
    if (total > 1) {
      const n = (seen.get(dateKey) || 0) + 1;
      seen.set(dateKey, n);
      dup = `（同日第 ${n}/${total} 条）`;
    }
    labels.set(id, `${date}${time ? ` ${time}` : ''} ${type} · ${org}${dup}`);
  }
  return labels;
}
