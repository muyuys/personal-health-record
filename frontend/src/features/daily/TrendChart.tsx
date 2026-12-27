// 通用趋势折线图：统一委托给 EChart，具备交互 tooltip、dataZoom 缩放、
// 自动周/月聚合与断点补空（取代原静态 SVG 实现）。
import { EChart, type EChartPoint } from '../../lib/EChart';

export type ChartPoint = EChartPoint;

export function TrendChart({
  points,
  low = null,
  high = null,
  target = null,
  unit = '',
  name = '指标',
  height = 260,
  emptyText = '还没有记录',
  zoom = true,
  aggregate = true,
  gapDays = 14,
}: {
  points: ChartPoint[];
  low?: number | null;
  high?: number | null;
  target?: number | null;
  unit?: string;
  name?: string;
  height?: number;
  emptyText?: string;
  zoom?: boolean;
  aggregate?: boolean;
  gapDays?: number;
}) {
  return (
    <EChart
      points={points}
      low={low}
      high={high}
      target={target}
      unit={unit}
      name={name}
      height={height}
      emptyText={emptyText}
      zoom={zoom}
      aggregate={aggregate}
      gapDays={gapDays}
    />
  );
}
