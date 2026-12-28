// 体征专用趋势图（Task 039）：按自然日聚合，避免同日多条被画成虚假的日内变化；
// 只有一天（尤其同日多条）时不画折线，改为说明记录天数与条数。共享 EChart / TrendChart 不做改动。
import { EChart } from '../../lib/EChart';

export interface VitalsTrendChartProps {
  points: { date: string; value: number }[];
  dayCount: number;
  recordCount: number;
  low: number;
  high: number;
  unit: string;
  name: string;
  emptyText: string;
}

export function VitalsTrendChart({ points, dayCount, recordCount, low, high, unit, name, emptyText }: VitalsTrendChartProps) {
  if (!dayCount || !points.length) {
    return (
      <div className="empty" style={{ padding: '24px 12px', color: 'var(--ink-5)', textAlign: 'center', lineHeight: 1.7 }}>
        {emptyText}
      </div>
    );
  }

  if (dayCount < 2) {
    const p = points[0];
    const value = Math.round(p.value * 100) / 100;
    return (
      <div className="empty" style={{ padding: '24px 12px', color: 'var(--ink-5)', textAlign: 'center', lineHeight: 1.7 }}>
        <div>仅 {p.date} 这一天有记录：共 {dayCount} 天 · {recordCount} 条记录</div>
        <div style={{ marginTop: 4 }}>
          {recordCount > 1
            ? '同日多条不画趋势线，避免把同日复测当成升降变化；按天看趋势需至少两天记录。'
            : `（${value}${unit ? ' ' + unit : ''}）再记一天，才看得出是升还是降。`}
        </div>
      </div>
    );
  }

  return (
    <EChart
      points={points}
      low={low}
      high={high}
      unit={unit}
      name={name}
      emptyText={emptyText}
      onePerDay
    />
  );
}
