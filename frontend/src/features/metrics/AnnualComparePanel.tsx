// 多份体检报告横向对比表（保留原始单位、样本类型与参考范围）。
import { useMemo, useState } from 'react';
import type { Lab, Report } from '../../api/types';
import { buildAnnualCompareMatrix } from './annualCompare';

const TREND_LABEL = {
  up: '↑ 上升',
  down: '↓ 下降',
  stable: '基本稳定',
  none: '—',
} as const;

export function AnnualComparePanel({
  reports,
  labs,
  onOpenUnmapped,
}: {
  reports: Report[];
  labs: Lab[];
  onOpenUnmapped: () => void;
}) {
  const reportsWithLabs = useMemo(() => {
    const counts = new Map<string, number>();
    for (const l of labs) {
      if (l.reportId) counts.set(l.reportId, (counts.get(l.reportId) ?? 0) + 1);
    }
    return reports
      .filter((r) => (counts.get(r.id) ?? 0) > 0)
      .slice()
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  }, [reports, labs]);

  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    reportsWithLabs.slice(0, 3).map((r) => r.id),
  );

  const toggleReport = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const matrix = useMemo(
    () => buildAnnualCompareMatrix(selectedIds, reports, labs),
    [selectedIds, reports, labs],
  );

  if (reportsWithLabs.length < 2) {
    return (
      <section className="card" style={{ padding: 'var(--sp-3)', marginTop: 12 }}>
        <div className="card-head">
          <h2>年度体检横向对比</h2>
          <button type="button" className="btn-plain" onClick={onOpenUnmapped}>指标别名与单位核对 →</button>
        </div>
        <p className="hint" style={{ margin: 0 }}>至少需要 2 份含检验结果的报告才能进行横向对比。</p>
      </section>
    );
  }

  return (
    <section className="card" style={{ padding: 'var(--sp-3)', marginTop: 12 }}>
      <div className="card-head" style={{ marginBottom: 8 }}>
        <div>
          <h2 style={{ margin: 0 }}>年度体检与多报告横向对比</h2>
          <p className="hint" style={{ margin: '2px 0 0' }}>按「项目 + 原始单位 + 样本类型」对齐，不同单位不混比；保留各自参考范围。</p>
        </div>
        <button type="button" className="btn-plain" onClick={onOpenUnmapped}>指标别名与单位核对 →</button>
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
        {reportsWithLabs.slice(0, 12).map((r) => {
          const active = selectedIds.includes(r.id);
          return (
            <button
              key={r.id}
              type="button"
              className={'chip-tab' + (active ? ' is-on' : '')}
              onClick={() => toggleReport(r.id)}
            >
              {r.date || '无日期'} · {r.title || '报告'}{r.hospital ? ` (${r.hospital})` : ''}
            </button>
          );
        })}
      </div>

      {matrix.columns.length < 2 ? (
        <p className="hint" style={{ margin: 0 }}>请至少勾选 2 份报告进行横向对比。</p>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table className="imp-table" style={{ width: '100%' }}>
            <thead>
              <tr>
                <th>指标（单位 / 样本）</th>
                {matrix.columns.map((c) => (
                  <th key={c.reportId}>
                    {c.year || c.date}<br />
                    <small style={{ fontWeight: 400 }}>{c.date}{c.hospital ? ` · ${c.hospital}` : ''}</small>
                  </th>
                ))}
                <th>变化趋势</th>
              </tr>
            </thead>
            <tbody>
              {matrix.rows.map((row) => (
                <tr key={row.key}>
                  <td>
                    <b>{row.name}</b>
                    <div className="hint" style={{ margin: 0 }}>
                      {[row.unit || '无单位', row.specimen].filter(Boolean).join(' · ')}
                    </div>
                  </td>
                  {matrix.columns.map((c) => {
                    const cell = row.cells[c.reportId];
                    if (!cell) return <td key={c.reportId} className="hint">—</td>;
                    const ref = cell.low !== null || cell.high !== null
                      ? `${cell.low ?? '—'}–${cell.high ?? '—'}`
                      : '';
                    return (
                      <td key={c.reportId} style={cell.abnormal ? { color: '#B4553F', fontWeight: 600 } : undefined}>
                        {cell.retests && cell.retests.length >= 2 ? (
                          <div>
                            {cell.retests.map((rt, idx) => (
                              <span key={idx}>
                                {idx > 0 ? ' / ' : ''}
                                {rt.value !== null ? rt.value : rt.qualitative || '—'}
                                {rt.flag ? ` ${rt.flag === 'H' ? '↑' : rt.flag === 'L' ? '↓' : rt.flag}` : ''}
                              </span>
                            ))}
                            <span className="chip chip-sm" style={{ marginLeft: 4 }}>复测×{cell.retests.length}</span>
                          </div>
                        ) : (
                          <>
                            {cell.value !== null ? cell.value : cell.qualitative || '—'}
                            {cell.flag ? ` ${cell.flag === 'H' ? '↑' : cell.flag === 'L' ? '↓' : cell.flag}` : ''}
                          </>
                        )}
                        {ref && <div className="hint" style={{ margin: 0, fontWeight: 400 }}>参考 {ref}</div>}
                      </td>
                    );
                  })}
                  <td>{TREND_LABEL[row.trend]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
