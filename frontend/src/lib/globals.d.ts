// 全局脚本注入的类型声明（来自 frontend/public/assets/*.js，在 index.html 里以 <script> 引入）
export interface WindowMetricsRecord {
  id: string;
  date: string;
  value: number | null;
  low: number | null;
  high: number | null;
  note: string;
  createdAt: number;
  qualitative?: string;
  comparator?: string;
  flag?: string;
  reportId?: string;
  source?: string;
  order?: number;
  /** 检验采样时刻（ISO 日期/日期时间），仅当其日期匹配且有可靠时分才用于同日排序 */
  observedAt?: string;
  /** 体征测量时刻（可选 HH:mm），仅在严格 HH:mm 时用于同日排序 */
  measuredTime?: string;
  [k: string]: unknown;
}

export interface WindowMetricGroup {
  key: string;
  kind: string;
  label: string;
  unit: string;
  category: string;
  detail: string;
  records: WindowMetricsRecord[];
}

export interface HealthMetricsGlobal {
  collect(data: Record<string, unknown>): WindowMetricGroup[];
  labKey(row: Record<string, unknown>, report?: Record<string, unknown>): string;
  filter(records: WindowMetricsRecord[], from?: string, to?: string): WindowMetricsRecord[];
  summary(records: WindowMetricsRecord[]): {
    latest: WindowMetricsRecord | null;
    /** 最近日期无法区分先后时的并列候选（latest 为 null）；唯一最近时为 [] */
    latestCandidates: WindowMetricsRecord[];
    count: number;
    days: number;
    numeric: WindowMetricsRecord[];
    min: number | null;
    max: number | null;
    previous: WindowMetricsRecord | null;
    delta: number | null;
    sharedRange: { low: number; high: number } | null;
    variedRange: boolean;
  };
  finite(v: unknown): boolean;
  dateOK(v: unknown): boolean;
}

/** LabParse.text()/csv() 返回的一条可写入记录（assets/parse.js）。 */
export interface ParsedLabRow {
  kind: string;
  date: string;
  observedAt?: string;
  category: string;
  name: string;
  value: number | null;
  unit: string;
  low: number | null;
  high: number | null;
  flag: string;
  cmp: string;
  qualitative: string;
  conf: string;              // high / mid / low
  problems: string[];
  note: string;
  raw: string;
  no: number;
}

export interface LabParseResult {
  rows: ParsedLabRow[];
  skipped: { line: string; why: string; no: number }[];
  date?: string;
  meta?: { specimen?: string; apply?: string };
  delim?: string;
  error?: string;
}

export interface LabParseGlobal {
  text(raw: string, opts?: { date?: string }): LabParseResult;
  csv(raw: string, opts?: { date?: string }): LabParseResult;
  auto(raw: string, opts?: { date?: string }): LabParseResult;
  sniffDelim(raw: string): string | undefined;
  splitRows(raw: string, delim?: string): string[][];
  matchCategory(name: string): string | undefined;
  parseRange(s: string): { low: number | null; high: number | null } | null;
  parseValue(s: string): { v: number | null; flag: string; cmp: string } | null;
  isUnit(s: string): boolean;
  findDate(s: string): string | undefined;
  CATS: string[];
}

declare global {
  interface Window {
    HealthMetrics: HealthMetricsGlobal;
    LabParse?: LabParseGlobal;
    echarts: any;
  }
}

export {};
