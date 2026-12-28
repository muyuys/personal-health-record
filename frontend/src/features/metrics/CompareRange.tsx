// 两个时间范围的记录变化对照 + 超参考范围记录追踪（仅描述记录，不判断因果）。
import { useState } from 'react';
import {
  collectOutOfRange,
  formatMetricNumber,
  formatMetricResult,
  formatRangeText,
  summarizeRange,
  type RangeSummary,
} from './CompareModel';
import type { WindowMetricsRecord } from '../../lib/globals.d';

const shiftDate = (date: string, days: number): string => {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

function previousRange(from: string, to: string): { from: string; to: string } {
  const f = Date.parse(from + 'T00:00:00Z');
  const t = Date.parse(to + 'T00:00:00Z');
  if (!Number.isFinite(f) || !Number.isFinite(t) || t < f || !from || !to) return { from: '', to: '' };
  const span = Math.round((t - f) / 864e5) + 1;
  return { from: shiftDate(from, -span), to: shiftDate(from, -1) };
}

export function CompareRangePanel({
  records,
  kind,
  unit,
  from,
  to,
  label,
}: {
  records: WindowMetricsRecord[];
  kind: string;
  unit: string;
  from: string;
  to: string;
  label: string;
}) {
  const [aFrom, setAFrom] = useState(from);
  const [aTo, setATo] = useState(to);
  const [bFrom, setBFrom] = useState(() => previousRange(from, to).from);
  const [bTo, setBTo] = useState(() => previousRange(from, to).to);

  const a = summarizeRange(records, kind, aFrom, aTo);
  const b = summarizeRange(records, kind, bFrom, bTo);

  const signed = (n: number) => (n > 0 ? '+' : '') + formatMetricNumber(n);
  const deltaNumber = (x: number | null, y: number | null) => (x === null || y === null ? '—' : signed(y - x));
  const deltaMean = (x: number | null, y: number | null) =>
    x === null || y === null ? '—' : signed(Number((y - x).toFixed(2)));
  const fmtMean = (v: number | null) => (v === null ? '—' : formatMetricNumber(Number(v.toFixed(2))));
  const rangeText = (summary: RangeSummary) => {
    if (!summary.from && !summary.to) return '全部记录';
    return `${summary.from || '最早'} 至 ${summary.to || '最新'}`;
  };
  const latestText = (summary: RangeSummary) => {
    if (summary.latest) return `${formatMetricResult(summary.latest)}（${summary.latest.date}）`;
    if (summary.latestCandidates.length) {
      return `${summary.latestCandidates[0].date} 当日 ${summary.latestCandidates.length} 条（先后未确定）`;
    }
    return '—';
  };
  const latestDelta = (x: RangeSummary, y: RangeSummary) => {
    if (!x.latest || !y.latest || x.latest.value === null || y.latest.value === null) return '—';
    return signed(y.latest.value - x.latest.value);
  };

  const rows: { name: string; a: string; b: string; delta: string }[] = [
    { name: '记录条数', a: String(a.count), b: String(b.count), delta: signed(b.count - a.count) },
    { name: '记录日数', a: String(a.dayCount), b: String(b.dayCount), delta: signed(b.dayCount - a.dayCount) },
    { name: '数值记录数', a: String(a.numericCount), b: String(b.numericCount), delta: signed(b.numericCount - a.numericCount) },
    { name: '最近结果', a: latestText(a), b: latestText(b), delta: latestDelta(a, b) },
    { name: '最低值', a: formatMetricNumber(a.min), b: formatMetricNumber(b.min), delta: deltaNumber(a.min, b.min) },
    { name: '最高值', a: formatMetricNumber(a.max), b: formatMetricNumber(b.max), delta: deltaNumber(a.max, b.max) },
    { name: '平均值', a: fmtMean(a.mean), b: fmtMean(b.mean), delta: deltaMean(a.mean, b.mean) },
    {
      name: '超参考范围次数',
      a: `${a.outOfRangeTotal}${a.outOfRangeTotal ? `（高 ${a.outOfRangeHigh} / 低 ${a.outOfRangeLow}）` : ''}`,
      b: `${b.outOfRangeTotal}${b.outOfRangeTotal ? `（高 ${b.outOfRangeHigh} / 低 ${b.outOfRangeLow}）` : ''}`,
      delta: signed(b.outOfRangeTotal - a.outOfRangeTotal),
    },
  ];

  const dateInputStyle = { marginLeft: 4 };
  return (
    <section
      aria-label="两个时间范围记录变化对照"
      style={{ marginTop: 20, borderTop: '1px solid var(--line-soft)', paddingTop: 14 }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', gap: 6 }}>
        <h3 style={{ margin: 0, fontSize: 'var(--fs-h2)' }}>两个时间范围记录变化对照</h3>
        <span className="hint">{label}{unit ? ` · ${unit}` : ''}</span>
      </div>

      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '8px 18px',
          marginTop: 8,
          fontSize: 12.5,
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 6px' }}>
          <strong>范围 A</strong>
          <label>
            从
            <input type="date" value={aFrom} onChange={(e) => setAFrom(e.target.value)} aria-label="范围A起始日期" style={dateInputStyle} />
          </label>
          <label>
            至
            <input type="date" value={aTo} onChange={(e) => setATo(e.target.value)} aria-label="范围A结束日期" style={dateInputStyle} />
          </label>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 6px' }}>
          <strong>范围 B</strong>
          <label>
            从
            <input type="date" value={bFrom} onChange={(e) => setBFrom(e.target.value)} aria-label="范围B起始日期" style={dateInputStyle} />
          </label>
          <label>
            至
            <input type="date" value={bTo} onChange={(e) => setBTo(e.target.value)} aria-label="范围B结束日期" style={dateInputStyle} />
          </label>
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => { setAFrom(from); setATo(to); }}
        >
          范围A = 当前筛选
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => { const prev = previousRange(aFrom, aTo); setBFrom(prev.from); setBTo(prev.to); }}
        >
          范围B = A 之前等长时段
        </button>
      </div>

      <div className="metric-table-wrap" style={{ overflow: 'auto', marginTop: 8 }}>
        <table className="metric-table data">
          <thead>
            <tr>
              <th>项目</th>
              <th>范围A<br /><small>{rangeText(a)}</small></th>
              <th>范围B<br /><small>{rangeText(b)}</small></th>
              <th>变化（B − A）</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.name}>
                <td data-label="项目">{row.name}</td>
                <td data-label="范围A">{row.a}</td>
                <td data-label="范围B">{row.b}</td>
                <td data-label="变化" style={{ fontWeight: 600 }}>{row.delta}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="metric-chart-note hint" style={{ marginTop: 4 }}>
        变化 = 范围B − 范围A，仅对照两个范围内已记录的结果与记录条数；最近结果沿用同日先后规则（当日多条且先后未确定时并列提示，不算差值）；不代表因果、疗效或医学结论。
      </p>
    </section>
  );
}

export function CompareOutlierPanel({
  records,
  kind,
  unit,
  label,
}: {
  records: WindowMetricsRecord[];
  kind: string;
  unit: string;
  label: string;
}) {
  const rows = collectOutOfRange(records, kind);
  const high = rows.filter((item) => item.side === 'high').length;
  const low = rows.length - high;

  return (
    <section aria-label="超参考范围记录追踪" style={{ marginTop: 18 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', gap: 6 }}>
        <h3 style={{ margin: 0, fontSize: 'var(--fs-h2)' }}>超参考范围记录追踪</h3>
        <span className="hint">
          {label} · 当前时间范围共 {rows.length} 条{rows.length ? `（高于上限 ${high} · 低于下限 ${low}）` : ''}
        </span>
      </div>

      {rows.length === 0 ? (
        <p className="metric-no-results" style={{ marginTop: 6 }}>
          当前时间范围内没有标记为超出参考范围的记录。
        </p>
      ) : (
        <div className="metric-table-wrap" style={{ overflow: 'auto', marginTop: 8 }}>
          <table className="metric-table data">
            <thead>
              <tr>
                <th>日期</th>
                <th>结果{unit ? `（${unit}）` : ''}</th>
                <th>参考范围</th>
                <th>方向</th>
                <th>来源 / 备注</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ record, side }) => (
                <tr key={record.id}>
                  <td className="date" data-label="日期">{record.date}</td>
                  <td
                    className="metric-result is-flagged"
                    data-label="结果"
                    style={{ color: '#B4553F', fontWeight: 600 }}
                  >
                    {formatMetricResult(record)}{side === 'high' ? ' ↑ 高于上限' : ' ↓ 低于下限'}
                  </td>
                  <td data-label="参考范围">{formatRangeText(record)}</td>
                  <td data-label="方向">{side === 'high' ? '高于上限' : '低于下限'}</td>
                  <td data-label="来源 / 备注">
                    {record.source || '—'}
                    {record.note ? <small style={{ color: 'var(--ink-4)' }}>　{record.note}</small> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="metric-chart-note hint" style={{ marginTop: 4 }}>
        仅按记录自带的 H/L 标记或精确数值与参考范围比较判断（含比较符结果或未记录参考范围时不做推断）；排序沿用逐次记录同日规则，仅描述记录本身，不判断因果或医学结论。
      </p>
    </section>
  );
}
