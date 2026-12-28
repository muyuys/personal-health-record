// 多指标选择与对比图：同单位、同样本才共用数值轴，不同单位或样本分开成图。
import { useState } from 'react';
import { EChart } from '../../lib/EChart';
import { buildCompareGroups } from './CompareModel';
import type { WindowMetricGroup } from '../../lib/globals.d';

export function ComparePanel({
  groups,
  activeKey,
  from,
  to,
}: {
  groups: WindowMetricGroup[];
  activeKey: string;
  from: string;
  to: string;
}) {
  const [keys, setKeys] = useState<string[]>(() => (activeKey ? [activeKey] : []));
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');

  const exists = (key: string) => groups.some((g) => g.key === key);
  const selectedKeys = keys.filter(exists);
  const toggle = (key: string) => {
    setKeys((cur) => (cur.includes(key) ? cur.filter((item) => item !== key) : [...cur, key]));
  };

  const needle = q.trim().toLowerCase();
  const filtered = needle
    ? groups.filter((g) =>
        [g.label, g.unit, g.category, g.detail, g.key].join(' ').toLowerCase().includes(needle),
      )
    : groups;

  const compare = buildCompareGroups(groups, selectedKeys, from, to);
  const height = typeof window !== 'undefined' && window.innerWidth < 700 ? 230 : 280;

  return (
    <section
      aria-label="多指标对比"
      style={{ marginTop: 20, borderTop: '1px solid var(--line-soft)', paddingTop: 14 }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', gap: 6 }}>
        <h3 style={{ margin: 0, fontSize: 'var(--fs-h2)' }}>多指标对比</h3>
        <span className="hint">按指标、单位、样本分组；不同单位或样本分别成图，不共用数值轴。</span>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
        {selectedKeys.length === 0 ? (
          <span className="hint">尚未选择指标。</span>
        ) : (
          selectedKeys.map((key) => {
            const g = groups.find((item) => item.key === key);
            if (!g) return null;
            return (
              <span
                key={key}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '3px 4px 3px 9px',
                  borderRadius: 14,
                  background: 'var(--bg-hover, #F3F1EA)',
                  border: '1px solid var(--line-soft)',
                  fontSize: 12,
                }}
              >
                <span>{g.label}{g.unit ? `（${g.unit}）` : ''}</span>
                <button
                  type="button"
                  onClick={() => toggle(key)}
                  aria-label={`移除 ${g.label}`}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    cursor: 'pointer',
                    color: 'var(--ink-4)',
                    fontSize: 14,
                    lineHeight: 1,
                    padding: '0 3px',
                  }}
                >
                  ×
                </button>
              </span>
            );
          })
        )}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
        <button
          type="button"
          className="btn btn-secondary"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? '收起指标选择' : `选择对比指标（共 ${groups.length} 项）`}
        </button>
        {activeKey && !selectedKeys.includes(activeKey) && (
          <button type="button" className="btn btn-ghost" onClick={() => toggle(activeKey)}>
            加入当前指标
          </button>
        )}
      </div>

      {open && (
        <div
          style={{
            marginTop: 8,
            border: '1px solid var(--line-soft)',
            borderRadius: 8,
            padding: 8,
            background: 'var(--bg, #fff)',
          }}
        >
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索指标名称、分类、单位或样本"
            aria-label="搜索对比指标"
            style={{ width: '100%', marginBottom: 6, boxSizing: 'border-box' }}
          />
          <div
            style={{
              maxHeight: 220,
              overflowY: 'auto',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))',
              gap: '2px 10px',
            }}
          >
            {filtered.length === 0 ? (
              <span className="hint">没有匹配的指标。</span>
            ) : (
              filtered.map((g) => (
                <label
                  key={g.key}
                  style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 2px', fontSize: 12.5, cursor: 'pointer' }}
                  title={`${g.label} · ${g.unit || '无单位'}${g.kind === 'labs' && g.detail ? ` · ${g.detail}` : ''}`}
                >
                  <input type="checkbox" checked={keys.includes(g.key)} onChange={() => toggle(g.key)} />
                  <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {g.label}
                    <small style={{ color: 'var(--ink-4)', marginLeft: 4 }}>
                      {[g.unit || '无单位', g.kind === 'labs' ? g.detail : ''].filter(Boolean).join(' · ')}
                    </small>
                  </span>
                </label>
              ))
            )}
          </div>
        </div>
      )}

      {selectedKeys.length < 2 ? (
        <p className="hint" style={{ margin: '10px 0 0' }}>
          再选择至少一个指标即可生成对比图；原始单项视图保留在上方。
        </p>
      ) : compare.groups.length === 0 ? (
        <p className="metric-no-results">
          所选指标在当前时间范围内没有可绘制的数值曲线
          {compare.skipped.length ? `（${compare.skipped.map((s) => `${s.label}：${s.reason}`).join('；')}）` : ''}。
        </p>
      ) : (
        <>
          {compare.groups.map((group) => {
            const isSparseWithOmission = (s: (typeof group.series)[number]) =>
              s.points.length === 1 && s.omitted.length > 0;
            const drawn = group.series.filter((s) => !isSparseWithOmission(s));
            const sparse = group.series.filter(isSparseWithOmission);
            const multi = drawn.length > 1;
            const single = drawn[0];
            return (
              <div
                key={group.key}
                style={{
                  marginTop: 12,
                  border: '1px solid var(--line-soft)',
                  borderRadius: 10,
                  padding: '8px 10px',
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', gap: 4 }}>
                  <strong style={{ fontSize: 13 }}>
                    单位：{group.unit}
                    {group.kind === 'labs' ? ` · 样本：${group.specimen}` : ''}
                  </strong>
                  <span className="hint">
                    {drawn.length === 0
                      ? '本次未绘制曲线'
                      : `本图 ${drawn.length} 项指标${multi ? '（同单位同样本，共用数值轴）' : '（同组仅一项，单独绘制）'}`}
                  </span>
                </div>
                {drawn.length > 0 && (
                  <div style={{ margin: '6px 0 2px' }}>
                    {multi ? (
                      <EChart
                        series={drawn.map((s) => ({ name: s.label, points: s.points }))}
                        unit={group.unit}
                        height={height}
                      />
                    ) : (
                      <EChart points={single.points} unit={single.unit} name={single.label} height={height} />
                    )}
                  </div>
                )}
                {sparse.length > 0 && (
                  <p className="metric-no-results" style={{ margin: '2px 0' }}>
                    {sparse
                      .map(
                        (s) =>
                          `${s.label}：实际 ${s.recordCount} 条记录、${s.points.length} 个可绘制日期（${s.omittedDayCount} 个日期因同日先后未确定或时刻重复未绘制）`,
                      )
                      .join('；')}
                    。不足两天无法连线，暂不展示曲线，也不推断变化。
                  </p>
                )}
                {group.series.some((s) => s.omitted.length > 0) && (
                  <p className="hint" style={{ margin: '2px 0' }}>
                    同日先后未确定或时刻重复未绘制：
                    {group.series
                      .filter((s) => s.omitted.length > 0)
                      .map((s) => `${s.label}（${s.omittedDayCount} 个日期）`)
                      .join('、')}
                    。
                  </p>
                )}
              </div>
            );
          })}
          {compare.skipped.length > 0 && (
            <p className="metric-chart-note hint" style={{ marginTop: 6 }}>
              未绘制：{compare.skipped.map((s) => `${s.label}（${s.reason}）`).join('；')}。
            </p>
          )}
          <p className="metric-chart-note hint" style={{ marginTop: 4 }}>
            对比图沿用逐日取值与同日先后规则，每天只取一个点；连接线仅辅助观察，未测日期不补值；不同单位或样本分开绘制，不共用数值轴。仅对照已记录数值，不判断因果或医学结论。
          </p>
        </>
      )}
    </section>
  );
}
