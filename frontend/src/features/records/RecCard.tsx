// 记录卡：逐条对齐旧前端 recCardHTML（js/app.views.records.js:280）。
// 首页「最近记录」与就医记录时间线共用。
import type { ReactNode } from 'react';
import { Icon } from '../../components/icons';
import { dateParts, type RecEvent } from './recordsEvents';

function todayISO(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

interface Props {
  ev: RecEvent;
  onOpen: (ev: RecEvent) => void;
  onMore?: (ev: RecEvent) => void;
  compact?: boolean;
  flash?: boolean;
  /** 当前搜索关键词，用于高亮命中的检验项目 */
  highlight?: string;
}

function highlightText(text: string, query?: string): ReactNode {
  const kw = String(query || '').trim();
  if (!kw) return text;
  const lower = text.toLowerCase();
  const needle = kw.toLowerCase();
  const out: ReactNode[] = [];
  let start = 0;
  let idx = lower.indexOf(needle);
  let key = 0;
  while (idx >= 0) {
    if (idx > start) out.push(text.slice(start, idx));
    out.push(<mark key={key++}>{text.slice(idx, idx + needle.length)}</mark>);
    start = idx + needle.length;
    idx = lower.indexOf(needle, start);
  }
  if (start < text.length) out.push(text.slice(start));
  return out;
}

export function RecCard({ ev, onOpen, onMore, compact, flash, highlight }: Props) {
  const p = dateParts(ev.date, todayISO());

  const dateBlock = p.unknown ? (
    <div className="rc-date">
      <span className="ts rc-date-unknown">
        日期未确认
      </span>
    </div>
  ) : (
    <div className="rc-date">
      <span className="rc-year">{p.year}</span>
      <span>{p.md}</span>
      <span className="rc-wd">{p.wd}</span>
    </div>
  );

  const inner = (
    <>
      {dateBlock}
      <div className="rc-body">
        {ev.chip ? (
          <div>
            <span className="chip chip--type">{ev.chip}</span>
          </div>
        ) : null}
        <p className="rc-title">{ev.title || '未命名'}</p>
        {ev.summary ? (
          <p className="rc-sum">{ev.summary}</p>
        ) : (
          <p className="rc-sum is-empty">未填写记录内容</p>
        )}
        {ev.meta ? <p className="rc-meta">{ev.meta}</p> : null}
        {ev.hits && ev.hits.length > 0 ? (
          <p className="rc-meta rc-hits">
            命中检验：
            {ev.hits.map((name, i) => (
              <span key={name + ':' + i} className="chip chip-sm" style={{ marginRight: 4 }}>
                {highlightText(name, highlight)}
              </span>
            ))}
          </p>
        ) : null}
      </div>
    </>
  );

  const showMore = !!onMore && ['visit', 'report', 'med'].includes(ev.kind);

  return (
    <div
      className={
        'rec-card' + (compact ? ' rec-card--compact' : '') + (flash ? ' is-flash' : '')
      }
    >
      <button className="rc-main" type="button" onClick={() => onOpen(ev)}>
        {inner}
      </button>
      {showMore ? (
        <div className="rc-side">
          <button
            className="icon-btn"
            type="button"
            aria-label={`更多操作：${ev.title || ''}`}
            onClick={(e) => {
              e.stopPropagation();
              onMore!(ev);
            }}
          >
            <Icon name="more" />
          </button>
        </div>
      ) : null}
    </div>
  );
}
