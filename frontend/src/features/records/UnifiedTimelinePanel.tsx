// 统一健康时间轴视图：按年月串联就诊（可展开挂接报告/检验/用药）、报告、用药与日常记录，支持多维筛选。
import { useMemo, useState } from 'react';
import { useStore } from '../../store/useStore';
import { readCustomThemes } from '../themes/themesModel';
import {
  buildUnifiedTimeline,
  extractTimelineFacetOptions,
  type TimelineFilter,
  type TimelineNode,
} from './timelineModel';

const KIND_LABEL: Record<TimelineNode['kind'], string> = {
  visit: '就诊',
  report: '报告',
  med: '用药',
  symptom: '症状',
  vital: '体征',
  weight: '体重',
  sleep: '睡眠',
};

export function UnifiedTimelinePanel({
  onOpenVisit,
  onOpenReport,
  onOpenMed,
  go,
}: {
  onOpenVisit: (id: string) => void;
  onOpenReport: (id: string) => void;
  onOpenMed: (id: string) => void;
  go: (to: string) => void;
}) {
  const { data } = useStore();
  const [filter, setFilter] = useState<TimelineFilter>({ includeDaily: true });
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const themes = useMemo(() => readCustomThemes(data), [data]);
  const facets = useMemo(
    () => (data ? extractTimelineFacetOptions(data) : { hospitals: [], departments: [], medNames: [], metricNames: [] }),
    [data],
  );
  const groups = useMemo(
    () => (data ? buildUnifiedTimeline(data, filter) : []),
    [data, filter],
  );

  if (!data) return null;

  const openNode = (node: TimelineNode) => {
    if (node.kind === 'visit') onOpenVisit(node.id);
    else if (node.kind === 'report') onOpenReport(node.id);
    else if (node.kind === 'med') onOpenMed(node.id.replace(/:ev:.*$/, ''));
    else if (node.kind === 'symptom') go('daily?seg=symptoms');
    else if (node.kind === 'vital') go('daily?seg=vitals');
    else if (node.kind === 'weight') go('daily?seg=body');
    else if (node.kind === 'sleep') go('daily?seg=sleep');
  };

  return (
    <div className="stack">
      <section className="card" style={{ padding: 'var(--sp-3)' }}>
        <div className="form-grid">
          <label className="field"><span>健康主题</span>
            <select value={filter.themeId || ''} onChange={(e) => setFilter((f) => ({ ...f, themeId: e.target.value || undefined }))}>
              <option value="">全部主题</option>
              {themes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <label className="field"><span>医院</span>
            <select value={filter.hospital || ''} onChange={(e) => setFilter((f) => ({ ...f, hospital: e.target.value || undefined }))}>
              <option value="">全部医院</option>
              {facets.hospitals.map((h) => <option key={h} value={h}>{h}</option>)}
            </select>
          </label>
          <label className="field"><span>科室</span>
            <select value={filter.department || ''} onChange={(e) => setFilter((f) => ({ ...f, department: e.target.value || undefined }))}>
              <option value="">全部科室</option>
              {facets.departments.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </label>
          <label className="field"><span>药品</span>
            <select value={filter.medName || ''} onChange={(e) => setFilter((f) => ({ ...f, medName: e.target.value || undefined }))}>
              <option value="">全部药品</option>
              {facets.medNames.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
          <label className="field"><span>检验指标</span>
            <select value={filter.metricName || ''} onChange={(e) => setFilter((f) => ({ ...f, metricName: e.target.value || undefined }))}>
              <option value="">全部指标</option>
              {facets.metricNames.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <label className="field" style={{ justifyContent: 'flex-end' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={filter.includeDaily !== false}
                style={{ width: 'auto' }}
                onChange={(e) => setFilter((f) => ({ ...f, includeDaily: e.target.checked }))}
              />
              包含日常体征/症状/睡眠
            </span>
          </label>
        </div>
      </section>

      {groups.length === 0 ? (
        <div className="card" style={{ padding: 'var(--sp-4)' }}>
          <p className="hint" style={{ margin: 0 }}>没有符合当前筛选条件的时间轴记录。</p>
        </div>
      ) : (
        groups.map((group) => (
          <section key={group.month} className="card" style={{ padding: 'var(--sp-3)' }}>
            <h3 style={{ margin: '0 0 10px', fontSize: 15 }}>{group.month}</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, borderLeft: '2px solid var(--line)', paddingLeft: 12 }}>
              {group.nodes.map((node) => {
                const key = `${node.kind}:${node.id}:${node.date}`;
                const isOpen = !!expanded[key];
                return (
                  <div key={key} style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--bg-sunken)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <div>
                        <span className="chip chip-sm">{KIND_LABEL[node.kind]}</span>{' '}
                        <b>{node.title}</b>
                        {node.date && <span className="hint" style={{ marginLeft: 8 }}>{node.date}</span>}
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        {node.children.length > 0 && (
                          <button
                            type="button"
                            className="btn-plain"
                            onClick={() => setExpanded((prev) => ({ ...prev, [key]: !prev[key] }))}
                          >
                            {isOpen ? '收起关联' : `展开关联（${node.children.length}）`}
                          </button>
                        )}
                        <button type="button" className="btn-plain" onClick={() => openNode(node)}>
                          查看原记录 →
                        </button>
                      </div>
                    </div>
                    {node.subtitle && <p className="hint" style={{ margin: '4px 0 0' }}>{node.subtitle}</p>}
                    {node.summary && <p style={{ margin: '4px 0 0', fontSize: 13 }}>{node.summary}</p>}
                    {isOpen && node.children.length > 0 && (
                      <ul style={{ margin: '8px 0 0', paddingLeft: 16, fontSize: 12.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {node.children.map((ch, idx) => (
                          <li key={idx}>
                            <b>{ch.title}</b>{ch.detail ? `：${ch.detail}` : ''}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ))
      )}
    </div>
  );
}
