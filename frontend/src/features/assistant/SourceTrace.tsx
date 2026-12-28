// AI 回答引用核对与来源详情：只信任后端返回的 sources[].ref，全部按安全文本渲染，不注入 HTML。
import { useMemo, type ReactNode } from 'react';
import { Icon } from '../../components/icons';

export interface AiSource {
  ref: string;
  kind: string;
  id: string;
  date: string;
  label: string;
  record: Record<string, unknown>;
  pinned?: boolean;
  imageProvided?: boolean;
}

export const AI_SOURCE_KINDS: Record<string, string> = {
  labs: '检验',
  reports: '报告',
  visits: '就诊',
  medications: '用药',
  allergies: '过敏',
  familyHistory: '家族史',
  surgeries: '手术',
  vitals: '体征',
  symptoms: '症状',
  weights: '体重',
  body: '身体围度',
  sleepLogs: '睡眠',
  dietDays: '饮食',
  dietWeeks: '饮食周记',
  todoItems: '待办',
  profile: '个人资料',
  document: '文档',
};

const SOURCE_REF_PATTERN = /^S[1-9]\d*$/;
const CITATION_PATTERN = '(?:\\[([Ss]\\d+)\\]|【([Ss]\\d+)】|［([Ss]\\d+)］)';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sourceText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(sourceText).filter(Boolean).join('、');
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return String(value);
  }
}

/** 只接受后端返回、且带合法 ref/kind/id/record 的来源；重复或残缺条目不作为可验证引用。 */
export function verifiedSources(input: unknown): AiSource[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const result: AiSource[] = [];
  for (const raw of input) {
    if (!isRecord(raw)) continue;
    const ref = typeof raw.ref === 'string' ? raw.ref : '';
    if (!SOURCE_REF_PATTERN.test(ref) || seen.has(ref)) continue;
    const kind = typeof raw.kind === 'string' ? raw.kind.trim() : '';
    const id = typeof raw.id === 'string' || typeof raw.id === 'number' ? String(raw.id).trim() : '';
    const record = raw.record;
    if (!kind || !id || !isRecord(record)) continue;
    seen.add(ref);
    result.push({
      ref,
      kind,
      id,
      date: typeof raw.date === 'string' ? raw.date : '',
      label: typeof raw.label === 'string' ? raw.label : '',
      record,
      pinned: raw.pinned === true,
      imageProvided: raw.imageProvided === true,
    });
  }
  return result;
}

export function verifiedSourceMap(input: unknown): Map<string, AiSource> {
  return new Map(verifiedSources(input).map((source) => [source.ref, source]));
}

export function sourceDate(source: AiSource): string {
  const record = isRecord(source.record) ? source.record : {};
  const candidates = [
    source.date,
    record.date,
    record.startDate,
    record.weekStart,
    record.observedAt,
    record.infoDate,
    record.reviewDate,
  ];
  for (const candidate of candidates) {
    const text = sourceText(candidate).trim();
    if (text) return text;
  }
  return '';
}

export function sourceTitle(source: AiSource): string {
  return source.label.trim() || AI_SOURCE_KINDS[source.kind] || source.kind || '记录';
}

export function countUnverifiedCitations(answer: unknown, sources: Map<string, AiSource> | AiSource[]): number {
  const map = sources instanceof Map ? sources : verifiedSourceMap(sources);
  const pattern = new RegExp(CITATION_PATTERN, 'g');
  const text = String(answer ?? '');
  let count = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const ref = match[1] || match[2] || match[3] || '';
    if (!map.has(ref)) count += 1;
  }
  return count;
}

const FIELD_LABELS: Record<string, string> = {
  date: '日期',
  category: '分类',
  name: '名称',
  value: '结果',
  unit: '单位',
  low: '参考下限',
  high: '参考上限',
  qualitative: '定性结果',
  flag: '标记',
  note: '备注',
  reportId: '关联报告',
  reportIds: '关联报告',
  observedAt: '观察时间',
  title: '报告名称',
  panel: '项目组套',
  specimen: '样本',
  hospital: '医院/机构',
  visitType: '就诊类型',
  department: '科室',
  doctor: '医生',
  chief: '主诉',
  diagnosis: '诊断',
  summary: '摘要',
  dose: '剂量',
  frequency: '频次',
  route: '给药途径',
  status: '状态',
  startDate: '开始日期',
  endDate: '结束日期',
  purpose: '用途',
  infoDate: '信息来源日期',
  sourceRef: '来源',
  toVerify: '待核对',
  visitId: '关联就诊',
  relation: '关系',
  condition: '情况',
  severity: '严重程度',
  reaction: '反应',
  measuredTime: '测量时间',
  systolic: '收缩压',
  diastolic: '舒张压',
  pulse: '脉搏',
  temperature: '体温',
  spo2: '血氧饱和度',
  glucose: '血糖',
  glucoseTag: '血糖场景',
  kg: '体重(kg)',
  waist: '腰围(cm)',
  tag: '标签',
  bodyFat: '体脂率',
  muscle: '肌肉量',
  bmi: 'BMI',
  visceralFat: '内脏脂肪',
  bmr: '基础代谢',
  bone: '骨量',
  chest: '胸围(cm)',
  hip: '臀围(cm)',
  part: '部位',
  trigger: '诱因',
  hours: '小时',
  minutes: '分钟',
  score: '评分',
  bedtime: '入睡时间',
  wake: '起床时间',
  source: '来源',
  meal: '餐次',
  morningWeight: '晨起体重',
  weightNote: '体重备注',
  sleep: '睡眠',
  hunger: '饥饿感',
  ankle: '水肿',
  breakfast: '早餐',
  lunch: '午餐',
  dinner: '晚餐',
  snack: '加餐',
  kcalCenter: '热量中心值',
  kcalLow: '热量下限',
  kcalHigh: '热量上限',
  budget: '预算',
  completeness: '完整度',
  nutrition: '营养素',
  photo: '照片',
  weekStart: '周开始',
  weekEnd: '周结束',
  reviewDate: '复盘日期',
  weightDays: '称重天数',
  weightAvg: '平均体重',
  weightPrevAvg: '上周平均体重',
  completeDays: '完整天数',
  energy: '精力',
  observeMiss: '遗漏观察',
  observeHabit: '习惯观察',
  observeDiff: '差异观察',
  nextFocus: '下阶段重点',
  adjust: '调整',
  text: '内容',
  groupName: '分组',
  meta: '说明',
  dueDate: '到期日期',
  followType: '随访类型',
  batchId: '批次',
  metricId: '指标编号',
  sourceId: '来源编号',
  stdName: '标准指标名',
  stdCategory: '标准分类',
  method: '测定方法',
  textContent: '正文',
};

const FIELD_ORDER: Record<string, string[]> = {
  labs: ['date', 'category', 'name', 'observedAt', 'reportId', 'source', 'note', 'metricId', 'sourceId', 'batchId', 'stdName', 'stdCategory', 'method'],
  reports: ['date', 'title', 'panel', 'specimen', 'hospital', 'note'],
  visits: ['date', 'hospital', 'department', 'doctor', 'visitType', 'chief', 'diagnosis', 'summary', 'note', 'reportId', 'reportIds'],
  medications: ['name', 'dose', 'frequency', 'route', 'status', 'startDate', 'endDate', 'purpose', 'note', 'infoDate', 'sourceRef', 'toVerify', 'visitId'],
  allergies: ['name', 'category', 'severity', 'reaction', 'note'],
  familyHistory: ['relation', 'condition', 'note'],
  surgeries: ['date', 'name', 'hospital', 'note'],
  vitals: ['date', 'measuredTime', 'systolic', 'diastolic', 'pulse', 'temperature', 'spo2', 'glucose', 'glucoseTag', 'note'],
  symptoms: ['date', 'part', 'severity', 'trigger', 'note'],
  weights: ['date', 'kg', 'waist', 'tag', 'bodyFat', 'muscle', 'bmi', 'visceralFat', 'bmr', 'bone', 'note'],
  body: ['date', 'chest', 'waist', 'hip', 'note'],
  sleepLogs: ['date', 'hours', 'minutes', 'score', 'bedtime', 'wake', 'note', 'source'],
  dietDays: ['date', 'meal', 'morningWeight', 'weightNote', 'waist', 'sleep', 'hunger', 'ankle', 'breakfast', 'lunch', 'dinner', 'snack', 'kcalCenter', 'kcalLow', 'kcalHigh', 'budget', 'completeness', 'nutrition', 'summary', 'note', 'photo'],
  dietWeeks: ['weekStart', 'weekEnd', 'reviewDate', 'weightDays', 'weightAvg', 'weightPrevAvg', 'waist', 'completeDays', 'kcalCenter', 'kcalLow', 'kcalHigh', 'ankle', 'energy', 'observeMiss', 'observeHabit', 'observeDiff', 'nextFocus', 'adjust', 'note'],
  todoItems: ['text', 'groupName', 'dueDate', 'meta', 'followType', 'flag', 'visitId'],
};

export interface SourceField {
  key: string;
  label: string;
  value: string;
}

/** 把来源记录整理为只读字段；所有值都是纯文本，由 React 转义显示。 */
export function sourceFields(source: AiSource): SourceField[] {
  const record = isRecord(source.record) ? source.record : {};
  const kind = source.kind;

  if (kind === 'profile') {
    return Object.keys(record)
      .filter((key) => {
        const value = record[key];
        return value !== null && value !== undefined && value !== '';
      })
      .map((key) => ({ key, label: FIELD_LABELS[key] || key, value: sourceText(record[key]) }));
  }

  if (kind === 'document') {
    const text = sourceText(record.text);
    if (!text) return [];
    const clipped = text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
    const fields: SourceField[] = [{ key: 'text', label: '正文', value: clipped }];
    if (record.truncated === true) fields.push({ key: 'truncated', label: '说明', value: '原始文档较长，正文已截断' });
    return fields;
  }

  const fields: SourceField[] = [];
  const used = new Set<string>();
  const push = (key: string, label: string, value: string) => {
    if (value !== '') fields.push({ key, label, value });
  };
  const take = (key: string, label = FIELD_LABELS[key] || key) => {
    if (used.has(key)) return;
    used.add(key);
    push(key, label, sourceText(record[key]));
  };

  if (kind === 'labs') {
    const unit = sourceText(record.unit);
    const valueRaw = record.value;
    const qualitative = sourceText(record.qualitative);
    const comparator = sourceText(record.comparator);
    let result = '';
    if (valueRaw !== undefined && valueRaw !== null && valueRaw !== '') {
      result = `${comparator}${sourceText(valueRaw)}${unit ? ` ${unit}` : ''}`;
    } else if (qualitative) {
      result = unit ? `${qualitative} ${unit}` : qualitative;
    }
    ['value', 'qualitative', 'unit', 'comparator'].forEach((key) => used.add(key));
    used.add('result');
    used.add('range');

    take('date');
    take('category');
    take('name', '项目');
    if (result) push('result', '结果', result);
    const low = record.low;
    const high = record.high;
    const hasLow = low !== undefined && low !== null && low !== '';
    const hasHigh = high !== undefined && high !== null && high !== '';
    ['low', 'high'].forEach((key) => used.add(key));
    if (hasLow || hasHigh) {
      push('range', '参考范围', `${hasLow ? sourceText(low) : '—'} – ${hasHigh ? sourceText(high) : '—'}`);
    }
    const rawFlag = sourceText(record.flag);
    const flag = rawFlag === 'H' ? 'H（偏高）' : rawFlag === 'L' ? 'L（偏低）' : rawFlag;
    used.add('flag');
    push('flag', '异常提示', flag);
  }

  const order = FIELD_ORDER[kind] || Object.keys(record);
  order.forEach((key) => take(key));
  Object.keys(record).forEach((key) => {
    if (!used.has(key) && key !== 'id') take(key);
  });
  return fields;
}

function prettyRecord(record: Record<string, unknown>): string {
  try {
    return JSON.stringify(record, null, 2) || '';
  } catch {
    return '';
  }
}

/** 来源卡片：展示 ref、日期、类型与字段，详情可在助手页内原地展开。 */
export function SourceCard({
  source,
  active,
  onOpen,
}: {
  source: AiSource;
  active: boolean;
  onOpen: (source: AiSource) => void;
}) {
  const date = sourceDate(source);
  const fields = sourceFields(source);
  const raw = prettyRecord(source.record);
  const kindLabel = AI_SOURCE_KINDS[source.kind] || source.kind || '记录';

  return (
    <>
      <div className="ai-source-head">
        <span className="ai-source-ref">{source.ref}</span>
        <span className="ai-source-title">{[date, sourceTitle(source)].filter(Boolean).join(' · ') || '未标注日期'}</span>
        <span className="ai-source-kind">{kindLabel}</span>
      </div>
      {fields.length > 0 ? (
        <div className="ai-source-fields">
          {fields.map((field) => (
            <span key={field.key}>
              <i>{field.label}</i>
              {field.value}
            </span>
          ))}
        </div>
      ) : null}
      <div className="ai-source-meta">
        <button
          type="button"
          className="btn-plain"
          style={{ fontSize: 12, padding: 0, color: 'var(--pine-600, #173f33)' }}
          aria-expanded={active}
          onClick={() => onOpen(source)}
        >
          {active ? '正在查看来源' : '查看来源详情'}
        </button>
        {source.pinned ? <span>提问时点名引用</span> : null}
        {source.imageProvided ? <span>原件图片已随上下文提供</span> : null}
      </div>
      {raw ? (
        <details className="ai-source-raw">
          <summary>查看原始记录</summary>
          <pre>{raw}</pre>
        </details>
      ) : null}
    </>
  );
}

/** 来源详情：在助手页原地显示记录日期、结构化资料与原始记录文本。 */
export function SourceDetail({ source, onClose }: { source: AiSource; onClose: () => void }) {
  const date = sourceDate(source);
  const fields = sourceFields(source);
  const raw = prettyRecord(source.record);
  const kindLabel = AI_SOURCE_KINDS[source.kind] || source.kind || '记录';

  return (
    <section
      className="ai-source-detail"
      aria-label={`来源详情 ${source.ref}`}
      style={{
        marginTop: 12,
        padding: '12px 14px',
        border: '1px solid var(--line, #dfe4db)',
        borderRadius: 10,
        background: 'var(--bg-card, #fff)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="ai-source-head">
            <span className="ai-source-ref">{source.ref}</span>
            <span className="ai-source-title">{[date, sourceTitle(source)].filter(Boolean).join(' · ') || '未标注日期'}</span>
            <span className="ai-source-kind">{kindLabel}</span>
          </div>
          <div className="ai-source-meta">
            <span>记录日期：{date || '未标注'}</span>
            {source.pinned ? <span>本次提问点名引用</span> : null}
            {source.imageProvided ? <span>报告图片已随上下文提供</span> : null}
          </div>
        </div>
        <button type="button" className="icon-btn" aria-label="关闭来源详情" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      {fields.length > 0 ? (
        <div className="ai-source-fields" style={{ margin: '8px 0 0' }}>
          {fields.map((field) => (
            <span key={field.key}>
              <i>{field.label}</i>
              <span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{field.value}</span>
            </span>
          ))}
        </div>
      ) : (
        <p className="hint" style={{ margin: '8px 0 0' }}>这份来源没有可展示的字段。</p>
      )}
      {raw ? (
        <details className="ai-source-raw">
          <summary>查看原始记录</summary>
          <pre>{raw}</pre>
        </details>
      ) : null}
    </section>
  );
}

type AnswerBlock =
  | { type: 'paragraph'; text: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'quote'; text: string }
  | { type: 'code'; text: string }
  | { type: 'hr' };

function parseAnswerBlocks(input: string): AnswerBlock[] {
  const lines = String(input || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks: AnswerBlock[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let quote: string[] = [];
  let code: string[] | null = null;
  let fence = '';

  const flushParagraph = () => {
    if (paragraph.length) {
      blocks.push({ type: 'paragraph', text: paragraph.join('\n') });
      paragraph = [];
    }
  };
  const flushList = () => {
    if (list && list.items.length) blocks.push({ type: 'list', ordered: list.ordered, items: list.items });
    list = null;
  };
  const flushQuote = () => {
    if (quote.length) {
      blocks.push({ type: 'quote', text: quote.join('\n') });
      quote = [];
    }
  };
  const flushAll = () => {
    flushParagraph();
    flushList();
    flushQuote();
  };

  for (const line of lines) {
    if (code) {
      const trimmed = line.trim();
      if (trimmed.startsWith('```') || (fence === '~~~' && trimmed.startsWith('~~~'))) {
        blocks.push({ type: 'code', text: code.join('\n') });
        code = null;
        fence = '';
      } else {
        code.push(line);
      }
      continue;
    }

    const fenceMatch = /^\s*(```|~~~)/.exec(line);
    if (fenceMatch) {
      flushAll();
      code = [];
      fence = fenceMatch[1];
      continue;
    }

    if (!line.trim()) {
      flushAll();
      continue;
    }

    const heading = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      flushAll();
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2] });
      continue;
    }

    if (/^\s{0,3}((?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(line)) {
      flushAll();
      blocks.push({ type: 'hr' });
      continue;
    }

    const unordered = /^\s*[-*+•]\s+(.+)$/.exec(line);
    const ordered = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    if (unordered || ordered) {
      flushParagraph();
      flushQuote();
      const isOrdered = Boolean(ordered);
      if (list && list.ordered !== isOrdered) flushList();
      if (!list) list = { ordered: isOrdered, items: [] };
      list.items.push((unordered ? unordered[1] : ordered![1]).trim());
      continue;
    }

    const quoted = /^\s*>\s?(.*)$/.exec(line);
    if (quoted) {
      flushParagraph();
      flushList();
      quote.push(quoted[1]);
      continue;
    }

    flushList();
    flushQuote();
    paragraph.push(line);
  }

  if (code) blocks.push({ type: 'code', text: code.join('\n') });
  flushAll();
  return blocks;
}

const INLINE_TOKEN = /(\[[Ss]\d+\]|【[Ss]\d+】|［[Ss]\d+］|\*\*[^*\n]+?\*\*|__[^_\n]+?__|`[^`\n]+?`|\[[^\]\n]+?\]\(https?:\/\/[^\s)]+\))/g;

function renderInline(
  text: string,
  map: Map<string, AiSource>,
  activeRef: string | undefined,
  onOpenSource: (source: AiSource) => void,
  keyPrefix: string,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  const re = new RegExp(INLINE_TOKEN.source, 'g');
  let last = 0;
  let idx = 0;
  let match: RegExpExecArray | null;

  const pushText = (value: string) => {
    if (!value) return;
    nodes.push(
      <span key={`${keyPrefix}-t${idx++}`} style={{ whiteSpace: 'pre-wrap' }}>
        {value}
      </span>,
    );
  };

  while ((match = re.exec(text)) !== null) {
    if (match.index > last) pushText(text.slice(last, match.index));
    const token = match[0];
    const citation = /^[\[【［]([Ss]\d+)[\]】］]$/.exec(token);
    if (citation) {
      const ref = citation[1];
      const source = map.get(ref);
      if (source) {
        const active = activeRef === ref;
        const dateLabel = sourceDate(source) || '日期未标注';
        const title = sourceTitle(source);
        nodes.push(
          <button
            key={`${keyPrefix}-c${idx++}`}
            type="button"
            className={`ai-cite${active ? ' is-active' : ''}`}
            aria-pressed={active}
            aria-label={`查看来源 ${ref}：${dateLabel} · ${title}`}
            title={`查看来源 ${ref} · ${dateLabel} · ${title}`}
            style={{
              margin: '0 1px',
              padding: '0 2px',
              border: 0,
              borderRadius: 4,
              background: active ? 'var(--bg-selected, #e8efe8)' : 'transparent',
              color: 'var(--pine-600, #173f33)',
              font: 'inherit',
              fontWeight: 600,
              cursor: 'pointer',
              textDecoration: 'underline',
              textUnderlineOffset: 2,
            }}
            onClick={() => onOpenSource(source)}
          >
            [{ref}]
          </button>,
        );
      } else {
        nodes.push(
          <span
            key={`${keyPrefix}-u${idx++}`}
            className="ai-cite-unverified"
            title={`未验证引用：本次检索来源中没有 ${ref}`}
            aria-label={`未验证引用 ${ref}`}
            style={{ color: 'var(--st-danger, #B4553F)', borderBottom: '1px dotted currentColor', cursor: 'help' }}
          >
            [{ref}]
          </span>,
        );
      }
    } else if (token.startsWith('**') || token.startsWith('__')) {
      const inner = token.slice(2, -2);
      const boldKey = `${keyPrefix}-b${idx++}`;
      nodes.push(<strong key={boldKey}>{renderInline(inner, map, activeRef, onOpenSource, boldKey)}</strong>);
    } else if (token.startsWith('`')) {
      nodes.push(<code key={`${keyPrefix}-k${idx++}`}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('[')) {
      const link = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(token);
      if (link) {
        nodes.push(
          <a key={`${keyPrefix}-a${idx++}`} href={link[2]} target="_blank" rel="noreferrer noopener">
            {link[1]}
          </a>,
        );
      } else {
        pushText(token);
      }
    } else {
      pushText(token);
    }
    last = re.lastIndex;
  }
  if (last < text.length) pushText(text.slice(last));
  return nodes;
}

function renderBlock(
  block: AnswerBlock,
  index: number,
  map: Map<string, AiSource>,
  activeRef: string | undefined,
  onOpenSource: (source: AiSource) => void,
): ReactNode {
  const inline = (text: string, prefix: string) => renderInline(text, map, activeRef, onOpenSource, prefix);
  switch (block.type) {
    case 'paragraph':
      return <p key={`block-${index}`}>{inline(block.text, `p${index}`)}</p>;
    case 'heading': {
      const content = inline(block.text, `h${index}`);
      if (block.level <= 3) return <h3 key={`block-${index}`}>{content}</h3>;
      if (block.level <= 5) return <h4 key={`block-${index}`}>{content}</h4>;
      return <h5 key={`block-${index}`}>{content}</h5>;
    }
    case 'list': {
      const items = block.items.map((item, itemIndex) => (
        <li key={itemIndex}>{inline(item, `l${index}-${itemIndex}`)}</li>
      ));
      return block.ordered ? <ol key={`block-${index}`}>{items}</ol> : <ul key={`block-${index}`}>{items}</ul>;
    }
    case 'quote':
      return <blockquote key={`block-${index}`}>{inline(block.text, `q${index}`)}</blockquote>;
    case 'code':
      return (
        <pre className="md-pre" key={`block-${index}`}>
          <code>{block.text}</code>
        </pre>
      );
    case 'hr':
      return <hr key={`block-${index}`} />;
    default:
      return null;
  }
}

/** 安全回答渲染：Markdown 常用结构转成 React 文本节点，不拼接或注入 HTML；引用编号按 sources 校验后显示。 */
export function AnswerWithSources({
  answer,
  sources,
  activeRef,
  onOpenSource,
}: {
  answer: string;
  sources: AiSource[];
  activeRef?: string;
  onOpenSource: (source: AiSource) => void;
}) {
  const map = useMemo(() => new Map(sources.map((source) => [source.ref, source])), [sources]);
  const blocks = useMemo(() => parseAnswerBlocks(answer || ''), [answer]);
  return <>{blocks.map((block, index) => renderBlock(block, index, map, activeRef, onOpenSource))}</>;
}
