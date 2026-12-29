// ECharts 折线图 React 封装：复刻旧前端 js/app.chart.js 的 echartsChart 视觉与核心规则：
//   1. x 轴采用 time 轴，真实反映采样间隔；
//   2. 断点补空：相邻两点间隔超过阈值（默认 14 天，按聚合粒度自适应）插入 null 断线，并铺极淡灰底（gapFill）；
//   3. 自动周/月聚合：按「每点至少 6px」选粒度（day / week / month），缩放后自动切回更细粒度；
//   4. 交互缩放：默认启用 dataZoom（滚轮/手势缩放 + 底部滑块）。
//
// 两种用法：
//   单序列 —— 传 points（可带 low/high/target 参考带与目标线）
//   多序列 —— 传 series（身体围度胸/腰/臀三线共用一条 y 轴对比；参考带/目标线不适用）
import { useEffect, useRef, useState } from 'react';

const THEME = {
  pine: '#2F6B57',
  warn: '#B4553F',
  grid: '#E2DDD0',
  gridSoft: '#F0EBE0',
  band: 'rgba(237,243,236,0.85)',
  bandEdge: '#B9CDBD',
  target: '#A9752F',
  axisText: '#8C9188',
  labelText: '#A5AA9F',
  gapFill: 'rgba(165,170,159,0.065)',
  palette: ['#2F6B57', '#A9752F', '#5B7DA8', '#8A5B7A', '#6B8A5B', '#B4553F'],
};
const DAY = 864e5;
const p2 = (n: number) => String(n).padStart(2, '0');
const dayTs = (d: string) => Date.parse(String(d) + 'T00:00:00');
const fmtYMD = (ts: number) => { const d = new Date(ts); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
const fmtYM = (ts: number) => { const d = new Date(ts); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}`; };
const fmtMD = (ts: number) => { const d = new Date(ts); return `${d.getMonth() + 1}-${p2(d.getDate())}`; };
// 依「当前可视跨度」自适应标签：跨度 > 300 天显示年-月；否则显示月-日。
const axisLabelAdaptive = (ts: number, spanDays: number) => (spanDays > 300 ? fmtYM(ts) : fmtMD(ts));
const escHtml = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] || ch));

type BucketKind = 'day' | 'week' | 'month';

function bucketFor(spanDays: number, widthPx: number): BucketKind {
  const need = (spanDays * 6) / Math.max(widthPx || 900, 240);
  if (need <= 1) return 'day';
  if (need <= 7) return 'week';
  return 'month';
}

function bucketDays(kind: BucketKind): number {
  return kind === 'day' ? 1 : kind === 'week' ? 7 : 30;
}

function bucketNoteGraphic(kind: BucketKind, hasMerged: boolean) {
  const text = hasMerged ? (kind === 'week' ? '按周均值' : kind === 'month' ? '按月均值' : '') : '';
  return [
    {
      id: 'bucketNote',
      type: 'text',
      left: 52,
      top: 6,
      silent: true,
      style: {
        text,
        fill: THEME.labelText,
        fontSize: 9.5,
      },
    },
  ];
}

export interface EChartPoint { date: string; value: number }

/** 多序列用法的一条线。color 缺省时按 THEME.palette 顺序取色。 */
export interface EChartSeries {
  name: string;
  points: EChartPoint[];
  color?: string;
}

export interface EChartAnnotation {
  date: string;
  label: string;
  color?: string;
}

export interface EChartProps {
  /** 单序列数据（与 series 二选一；两者都传时以 series 为准） */
  points?: EChartPoint[];
  /** 多序列数据（共用一条 y 轴，用于同量级指标前后对比） */
  series?: EChartSeries[];
  low?: number | null;
  high?: number | null;
  target?: number | null;
  unit?: string;
  name?: string;
  height?: number;
  emptyText?: string;
  /** 是否启用 dataZoom（滚轮/手势缩放 + 底部滑动条），默认 true */
  zoom?: boolean;
  /** 是否在跨度过大时自动按周/月均值聚合，默认 true */
  aggregate?: boolean;
  /** 相邻两点间隔超过多少天视为断档并断线补空，默认 14 */
  gapDays?: number;
  /** 同一天有多条记录时是否只保留最后一条，默认 false */
  onePerDay?: boolean;
  /** 自定义重要事件竖线标注 */
  annotations?: EChartAnnotation[];
  /** 点击数据点回调（如直达报告原件） */
  onPointClick?: (date: string, value: number) => void;
  /** 多指标联动游标分组名 */
  linkGroup?: string;
  /** 显示导出 PNG 与全屏/横屏切换工具条 */
  allowExport?: boolean;
}

interface CleanPoint { ts: number; value: number }
interface AggPoint { ts: number; value: number; n: number; first: number; last: number }

function cleanPoints(points: EChartPoint[] | undefined, onePerDay: boolean): CleanPoint[] {
  const sorted = (points || [])
    .map((p) => ({ ts: dayTs(p.date), value: Number(p.value) }))
    .filter((p) => Number.isFinite(p.ts) && Number.isFinite(p.value))
    .sort((a, b) => a.ts - b.ts);
  if (!onePerDay) return sorted;
  const out: CleanPoint[] = [];
  for (const p of sorted) {
    if (out.length && out[out.length - 1].ts === p.ts) out[out.length - 1] = p;
    else out.push(p);
  }
  return out;
}

function aggregatePoints(pts: CleanPoint[], kind: BucketKind): AggPoint[] {
  if (kind === 'day') {
    return pts.map((p) => ({ ts: p.ts, value: p.value, n: 1, first: p.ts, last: p.ts }));
  }
  const map = new Map<number, { sum: number; n: number; tsSum: number; first: number; last: number }>();
  for (const p of pts) {
    const d = new Date(p.ts);
    const key = kind === 'week'
      ? Math.floor((p.ts - 4 * DAY) / (7 * DAY)) // 对齐到周一
      : d.getFullYear() * 12 + d.getMonth();
    let g = map.get(key);
    if (!g) {
      g = { sum: 0, n: 0, tsSum: 0, first: p.ts, last: p.ts };
      map.set(key, g);
    }
    g.sum += p.value;
    g.n += 1;
    g.tsSum += p.ts;
    if (p.ts < g.first) g.first = p.ts;
    if (p.ts > g.last) g.last = p.ts;
  }
  return Array.from(map.values())
    .map((g) => ({
      ts: Math.round(g.tsSum / g.n),
      value: Math.round((g.sum / g.n) * 1000) / 1000,
      n: g.n,
      first: g.first,
      last: g.last,
    }))
    .sort((a, b) => a.ts - b.ts);
}

export function EChart({
  points,
  series,
  low,
  high,
  target,
  unit = '',
  name = '指标',
  height,
  emptyText,
  zoom = true,
  aggregate = true,
  gapDays = 14,
  onePerDay = false,
  annotations,
  onPointClick,
  linkGroup,
  allowExport = false,
}: EChartProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const instRef = useRef<any>(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const echarts = window.echarts;

    const multi = Array.isArray(series) && series.length > 0;
    const lines = (multi
      ? series!.map((s, i) => ({ name: s.name, color: s.color || THEME.palette[i % THEME.palette.length], clean: cleanPoints(s.points, onePerDay) }))
      : [{ name, color: THEME.pine, clean: cleanPoints(points, onePerDay) }]
    ).filter((l) => l.clean.length);

    if (!echarts || !lines.length) {
      if (instRef.current) { try { instRef.current.dispose(); } catch { /* ignore */ } instRef.current = null; }
      host.innerHTML = `<div class="empty" style="padding:24px;color:var(--ink-5);text-align:center">${lines.length ? '图表组件未加载' : (emptyText || '这项还没有可画的数据')}</div>`;
      host.style.height = '';
      return;
    }

    const first = lines[0];
    const allTs = lines.flatMap((l) => l.clean.map((p) => p.ts));
    const minTs = Math.min(...allTs);
    const maxTs = Math.max(...allTs);
    const distinctDays = new Set(allTs).size;

    if (distinctDays < 2) {
      if (instRef.current) { try { instRef.current.dispose(); } catch { /* ignore */ } instRef.current = null; }
      const p0 = first.clean[first.clean.length - 1];
      const label = multi ? lines.map((l) => l.name).join(' / ') : '';
      host.innerHTML = `<div class="empty" style="padding:24px 12px;color:var(--ink-5);text-align:center">只有 ${fmtYMD(p0.ts)} 这一次记录${multi ? `（${escHtml(label)}）` : `（${Math.round(p0.value * 100) / 100}${unit ? ' ' + escHtml(unit) : ''}）`}。再记一次，才看得出是升还是降。</div>`;
      host.style.height = '';
      return;
    }
    host.innerHTML = '';

    const H = height || (window.innerWidth < 700 ? 230 : 280);
    const totalSpan = (maxTs - minTs) / DAY;
    const gapBase = Number.isFinite(gapDays) ? gapDays : 14;
    const chartWidth = host.clientWidth || 900;
    let curBucket: BucketKind = aggregate ? bucketFor(totalSpan, chartWidth) : 'day';

    // 面积渐变：从线附近淡淡的松绿铺到透明，给折线一点视觉分量（仅单序列稀疏时用）
    const areaGradient = echarts.graphic && echarts.graphic.LinearGradient
      ? new echarts.graphic.LinearGradient(0, 0, 0, 1, [
          { offset: 0, color: 'rgba(47,107,87,0.20)' },
          { offset: 1, color: 'rgba(47,107,87,0.01)' },
        ])
      : 'rgba(47,107,87,0.12)';

    const buildForBucket = (kind: BucketKind) => {
      const gapLimitDays = Math.max(gapBase, bucketDays(kind) * 2);
      const aggList = lines.map((l) => aggregatePoints(l.clean, kind));
      const hasMerged = aggList.some((agg) => agg.some((p) => p.n > 1));
      const densest = Math.max(...aggList.map((a) => a.length));
      const sparse = densest <= 40;
      const symbolSize = densest > 120 ? 3 : densest > 60 ? 4 : 5.5;

      const builtSeries = lines.map((l, idx) => {
        const agg = aggList[idx];
        let dec = 0;
        for (const p of l.clean) {
          const str = String(p.value);
          const dot = str.indexOf('.');
          if (dot >= 0) dec = Math.max(dec, str.length - dot - 1);
        }
        dec = Math.min(Math.max(dec, kind === 'day' ? 0 : 1), 2);

        const data: any[] = [];
        agg.forEach((p, i) => {
          if (i > 0) {
            const prev = agg[i - 1];
            // 断点补空：超过阈值的空白段插 null，connectNulls:false 时不画伪连线
            if ((p.ts - prev.ts) / DAY > gapLimitDays) {
              data.push([prev.ts + (p.ts - prev.ts) / 2, null]);
            }
          }
          const over = !multi && ((low != null && p.value < low) || (high != null && p.value > high));
          const tip = kind === 'day' || p.n === 1
            ? fmtYMD(p.ts)
            : `${fmtYMD(p.first)} ~ ${fmtYMD(p.last)}（${p.n} 次均值）`;
          const dv = !aggregate ? String(p.value) : p.value.toFixed(dec);
          const pt: any = { value: [p.ts, p.value], tip, dv };
          if (over) pt.itemStyle = { color: THEME.warn, borderColor: THEME.warn };
          data.push(pt);
        });

        const s: any = {
          name: l.name,
          type: 'line',
          data,
          showSymbol: true,
          symbolSize,
          symbol: 'circle',
          smooth: kind !== 'day' && hasMerged,
          connectNulls: false,
          lineStyle: {
            width: kind === 'day' ? 2 : 2.2,
            color: l.color,
            cap: 'round',
            join: 'round',
            shadowColor: 'rgba(47,107,87,0.16)',
            shadowBlur: 5,
            shadowOffsetY: 2,
          },
          itemStyle: sparse
            ? { color: '#fff', borderColor: l.color, borderWidth: 1.6 }
            : { color: l.color, borderWidth: 0 },
          areaStyle: !multi && sparse && agg.length > 2 ? { color: areaGradient, opacity: 1 } : undefined,
          emphasis: { focus: 'series', scale: 1.2, itemStyle: { borderWidth: 2 } },
          z: 5 + idx,
        };

        if (idx === 0) {
          const markAreas: any[] = [];
          if (!multi && low != null && high != null) {
            markAreas.push([{ yAxis: low, itemStyle: { color: THEME.band } }, { yAxis: high }]);
            s.markLine = {
              silent: true,
              symbol: 'none',
              data: [
                { yAxis: low, lineStyle: { color: THEME.bandEdge, type: [4, 4], width: 1 }, label: { show: false } },
                { yAxis: high, lineStyle: { color: THEME.bandEdge, type: [4, 4], width: 1 }, label: { show: false } },
              ],
            };
          }
          if (!multi && target != null) {
            s.markLine = s.markLine || { silent: true, symbol: 'none', data: [] };
            s.markLine.data.push({
              yAxis: target,
              lineStyle: { color: THEME.target, type: [5, 4], width: 1, opacity: 0.8 },
              label: { show: true, position: 'insideEndTop', formatter: `目标 ${Number(target).toFixed(1)}`, color: THEME.target, fontSize: 9.5 },
            });
          }
          // 断档处铺一层极淡灰底：一眼看出这段是「没测」，不是「没变化」
          const anchor = aggList[0];
          for (let i = 1; i < anchor.length; i += 1) {
            const prev = anchor[i - 1];
            if ((anchor[i].ts - prev.ts) / DAY > gapLimitDays) {
              markAreas.push([{ xAxis: prev.ts, itemStyle: { color: THEME.gapFill } }, { xAxis: anchor[i].ts }]);
            }
          }
          if (markAreas.length) s.markArea = { silent: true, data: markAreas };
        }
        return s;
      });

      return { builtSeries, hasMerged };
    };

    const liveSpan = (): number => {
      try {
        const inst: any = instRef.current;
        const dz = inst && inst.getOption ? inst.getOption().dataZoom : null;
        if (Array.isArray(dz) && dz.length) {
          const d = dz[0] || {};
          const a = Number(d.startValue);
          const b = Number(d.endValue);
          if (Number.isFinite(a) && Number.isFinite(b) && b > a) return (b - a) / DAY;
          const startPct = typeof d.start === 'number' ? d.start : 0;
          const endPct = typeof d.end === 'number' ? d.end : 100;
          const s = (totalSpan * Math.max(0, endPct - startPct)) / 100;
          if (Number.isFinite(s) && s > 0) return s;
        }
      } catch { /* ignore */ }
      return totalSpan;
    };

    const initial = buildForBucket(curBucket);
    const option: any = {
      animationDuration: 300,
      color: lines.map((l) => l.color),
      grid: { left: 46, right: 18, top: 28, bottom: zoom ? 64 : 44, containLabel: false },
      ...(zoom
        ? {
            dataZoom: [
              { type: 'inside', throttle: 60 },
              {
                type: 'slider',
                height: 16,
                bottom: 12,
                borderColor: THEME.grid,
                backgroundColor: 'transparent',
                fillerColor: 'rgba(47,107,87,0.10)',
                handleStyle: { color: '#fff', borderColor: THEME.pine },
                moveHandleStyle: { color: THEME.bandEdge },
                dataBackground: { lineStyle: { color: THEME.bandEdge }, areaStyle: { color: 'rgba(185,205,189,0.25)' } },
                selectedDataBackground: { lineStyle: { color: THEME.pine }, areaStyle: { color: 'rgba(47,107,87,0.15)' } },
                textStyle: { color: THEME.axisText, fontSize: 9.5 },
                labelFormatter: (v: number) => fmtYM(v),
              },
            ],
          }
        : {}),
      legend: multi
        ? { top: 2, right: 8, textStyle: { color: '#4A5248', fontSize: 10.5 }, itemWidth: 14, itemHeight: 8 }
        : undefined,
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'line', lineStyle: { color: THEME.bandEdge, type: 'dashed' } },
        backgroundColor: 'rgba(255,255,255,0.97)',
        borderColor: '#E2DDD0',
        borderWidth: 1,
        textStyle: { color: '#1B1E1B', fontSize: 11.5 },
        formatter: (params: any) => {
          const hit = (params || []).filter((p: any) => {
            const v = Array.isArray(p.value) ? p.value[1] : p.value;
            return v !== null && v !== undefined && Number.isFinite(Number(v));
          });
          if (!hit.length) return '';
          const firstHit = hit[0];
          const date = (firstHit.data && firstHit.data.tip) || fmtYMD(firstHit.axisValue);
          const rows = hit.map((p: any) => {
            const v = Array.isArray(p.value) ? p.value[1] : p.value;
            const shown = p.data && p.data.dv !== undefined ? p.data.dv : v;
            const dot = `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${p.color};margin-right:5px"></span>`;
            const label = multi ? `${escHtml(p.seriesName)}　` : '';
            return `${dot}${label}<b>${escHtml(shown)}${unit ? ' ' + escHtml(unit) : ''}</b>`;
          }).join('<br/>');
          return `<div style="font-weight:600;margin-bottom:3px">${escHtml(date)}</div>${rows}`;
        },
      },
      xAxis: {
        type: 'time',
        boundaryGap: ['3%', '3%'],
        axisLine: { lineStyle: { color: THEME.grid } },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: {
          color: THEME.axisText,
          fontSize: 10.5,
          hideOverlap: true,
          formatter: (ts: number) => axisLabelAdaptive(ts, liveSpan()),
        },
      },
      yAxis: {
        type: 'value',
        scale: true,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: THEME.gridSoft } },
        axisLabel: { color: THEME.labelText, fontSize: 10 },
      },
      graphic: bucketNoteGraphic(curBucket, initial.hasMerged),
      series: initial.builtSeries,
    };

    // 自定义重要事件竖线标注
    if (annotations && annotations.length > 0 && initial.builtSeries.length > 0) {
      const firstSeries = initial.builtSeries[0] as any;
      const existingData = Array.isArray(firstSeries.markLine?.data) ? firstSeries.markLine.data : [];
      const annLines = annotations
        .map((a) => ({ ts: dayTs(a.date), label: a.label, color: a.color || '#A9752F' }))
        .filter((a) => Number.isFinite(a.ts))
        .map((a) => ({
          xAxis: a.ts,
          name: a.label,
          lineStyle: { color: a.color, type: 'dashed', width: 1.2 },
          label: { formatter: a.label, color: a.color, fontSize: 10, position: 'insideEndTop' },
        }));
      if (annLines.length) {
        firstSeries.markLine = {
          ...(firstSeries.markLine || { symbol: ['none', 'none'], silent: true }),
          data: [...existingData, ...annLines],
        };
      }
    }

    const existing = echarts.getInstanceByDom?.(host);
    if (existing) { try { existing.dispose(); } catch { /* ignore */ } }
    const inst = echarts.init(host, null, { renderer: 'canvas' });
    instRef.current = inst;
    if (linkGroup) {
      inst.group = linkGroup;
      try { echarts.connect?.(linkGroup); } catch { /* ignore */ }
    }
    inst.setOption(option, true);
    host.style.height = (expanded ? Math.max(420, window.innerHeight - 130) : H) + 'px';
    inst.resize();

    if (onPointClick) {
      inst.on?.('click', (params: any) => {
        const val = Array.isArray(params?.value) ? params.value : null;
        if (val && typeof val[0] === 'number' && typeof val[1] === 'number') {
          onPointClick(fmtYMD(val[0]), val[1]);
        }
      });
    }

    // 缩放后跨度变化：同步更新 x 轴标签粒度，并在需要时自动切换周/月/日聚合粒度
    let zoomTimer: ReturnType<typeof setTimeout> | null = null;
    const onZoom = () => {
      if (zoomTimer) return;
      zoomTimer = setTimeout(() => {
        zoomTimer = null;
        try {
          const span = liveSpan();
          const patch: any = {
            xAxis: { axisLabel: { formatter: (ts: number) => axisLabelAdaptive(ts, span) } },
          };
          const nextBucket: BucketKind = aggregate ? bucketFor(span, host.clientWidth || chartWidth) : 'day';
          if (nextBucket !== curBucket) {
            curBucket = nextBucket;
            const rebuilt = buildForBucket(nextBucket);
            patch.series = rebuilt.builtSeries;
            patch.graphic = bucketNoteGraphic(nextBucket, rebuilt.hasMerged);
          }
          inst.setOption(patch);
        } catch { /* ignore */ }
      }, 120);
    };
    inst.on?.('datazoom', onZoom);

    const ro = new ResizeObserver(() => { try { inst.resize(); } catch { /* ignore */ } });
    ro.observe(host);
    return () => {
      if (zoomTimer) clearTimeout(zoomTimer);
      ro.disconnect();
    };
  }, [points, series, low, high, target, unit, name, height, emptyText, zoom, aggregate, gapDays, onePerDay, annotations, onPointClick, linkGroup, expanded]);

  useEffect(() => () => { try { instRef.current?.dispose?.(); } catch { /* ignore */ } instRef.current = null; }, []);

  const exportPng = () => {
    const inst = instRef.current;
    if (!inst || typeof inst.getDataURL !== 'function') return;
    const url = inst.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#ffffff' });
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(name || 'health-trend').replace(/[\\/:*?"<>|]/g, '_')}.png`;
    a.click();
  };

  const wrapperStyle = expanded
    ? {
        position: 'fixed' as const,
        inset: 0,
        zIndex: 1200,
        background: 'var(--bg, #ffffff)',
        padding: 16,
        display: 'flex',
        flexDirection: 'column' as const,
        gap: 8,
      }
    : undefined;

  return (
    <div style={wrapperStyle}>
      {allowExport ? (
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginBottom: 4 }}>
          <button type="button" className="btn btn-secondary btn-mini" onClick={exportPng}>
            导出图片
          </button>
          <button type="button" className="btn btn-secondary btn-mini" onClick={() => setExpanded((v) => !v)}>
            {expanded ? '退出全屏' : '横屏 / 全屏查看'}
          </button>
        </div>
      ) : null}
      <div ref={hostRef} className="metric-chart" />
    </div>
  );
}
