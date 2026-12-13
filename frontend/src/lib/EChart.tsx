// ECharts 折线图 React 封装：复刻旧前端 js/app.chart.js 的 echartsChart 视觉
// （时间轴折线、参考区间底色带、越界点标红、目标虚线、断档灰底）。
// 图表库由 index.html 里的 /assets/vendor/echarts.min.js 提供，挂到 window.echarts。
import { useEffect, useRef } from 'react';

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
  gapFill: 'rgba(165,170,159,0.055)',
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

export interface EChartPoint { date: string; value: number }

export interface EChartProps {
  points: EChartPoint[];
  low?: number | null;
  high?: number | null;
  target?: number | null;
  unit?: string;
  name?: string;
  height?: number;
  emptyText?: string;
  /** 是否启用底部 dataZoom 滑动条（可拖拽选择时间范围） */
  zoom?: boolean;
}

export function EChart({ points, low, high, target, unit = '', name = '指标', height, emptyText, zoom = false }: EChartProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const instRef = useRef<any>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const echarts = window.echarts;
    const clean = (points || [])
      .map((p) => ({ ts: dayTs(p.date), value: Number(p.value) }))
      .filter((p) => Number.isFinite(p.ts) && Number.isFinite(p.value))
      .sort((a, b) => a.ts - b.ts);

    if (!echarts || !clean.length) {
      host.innerHTML = `<div class="empty" style="padding:24px;color:var(--ink-5);text-align:center">${clean.length ? '图表组件未加载' : (emptyText || '这项还没有可画的数据')}</div>`;
      host.style.height = '';
      return;
    }
    const singleTs = clean[0].ts === clean[clean.length - 1].ts;
    if (clean.length === 1 || singleTs) {
      const p0 = clean[clean.length - 1];
      host.innerHTML = `<div class="empty" style="padding:24px 12px;color:var(--ink-5);text-align:center">只有 ${fmtYMD(p0.ts)} 这一次记录（${Math.round(p0.value * 100) / 100}${unit ? ' ' + unit : ''}）。再记一次，才看得出是升还是降。</div>`;
      host.style.height = '';
      return;
    }
    host.innerHTML = '';

    const H = height || (window.innerWidth < 700 ? 230 : 280);
    const h = Math.max(1.5, Math.min(2.6, (clean.length ? 2 : 2)));
    const data = clean.map((p) => {
      const over = (low != null && p.value < low) || (high != null && p.value > high);
      const pt: any = { value: [p.ts, p.value], tip: fmtYMD(p.ts), dv: String(p.value) };
      if (over) pt.itemStyle = { color: THEME.warn, borderColor: THEME.warn };
      return pt;
    });

    // 点密度：稀疏时用空心圆环 + 渐变面积，密集时改用小实心点，避免糊成一团
    const sparse = clean.length <= 40;
    const symbolSize = clean.length > 120 ? 3 : clean.length > 60 ? 4 : 5.5;
    const lineW = Math.max(1.6, Math.min(2.6, h));
    // 面积渐变：从线附近淡淡的松绿铺到透明，给折线一点视觉分量
    const areaGradient = echarts.graphic && echarts.graphic.LinearGradient
      ? new echarts.graphic.LinearGradient(0, 0, 0, 1, [
          { offset: 0, color: 'rgba(47,107,87,0.20)' },
          { offset: 1, color: 'rgba(47,107,87,0.01)' },
        ])
      : 'rgba(47,107,87,0.12)';

    const series: any = {
      name, type: 'line', data, showSymbol: true, symbolSize,
      symbol: 'circle', smooth: false, connectNulls: false,
      lineStyle: {
        width: lineW, color: THEME.pine, cap: 'round', join: 'round',
        shadowColor: 'rgba(47,107,87,0.18)', shadowBlur: 6, shadowOffsetY: 3,
      },
      // 稀疏时空心圆环（白心 + 松绿描边），密集时实心小点
      itemStyle: sparse
        ? { color: '#fff', borderColor: THEME.pine, borderWidth: 1.6 }
        : { color: THEME.pine, borderWidth: 0 },
      // 可见且数据点不多时，给折线下方铺一层淡面积（越界红点不铺，保持清爽）
      areaStyle: sparse && clean.length > 2 ? { color: areaGradient, opacity: 1 } : undefined,
      emphasis: { focus: 'series', scale: 1.2, itemStyle: { borderWidth: 2 } },
    };
    const markAreas: any[] = [];
    if (low != null && high != null) {
      markAreas.push([{ yAxis: low, itemStyle: { color: THEME.band } }, { yAxis: high }]);
      series.markLine = { silent: true, symbol: 'none', data: [
        { yAxis: low, lineStyle: { color: THEME.bandEdge, type: [4, 4], width: 1 }, label: { show: false } },
        { yAxis: high, lineStyle: { color: THEME.bandEdge, type: [4, 4], width: 1 }, label: { show: false } },
      ] };
    }
    if (target != null) {
      series.markLine = series.markLine || { silent: true, symbol: 'none', data: [] };
      series.markLine.data.push({ yAxis: target, lineStyle: { color: THEME.target, type: [5, 4], width: 1, opacity: 0.8 },
        label: { show: true, position: 'insideEndTop', formatter: `目标 ${Number(target).toFixed(1)}`, color: THEME.target, fontSize: 9.5 } });
    }
    const minTs = clean[0].ts;
    const maxTs = clean[clean.length - 1].ts;
    const totalSpan = (maxTs - minTs) / DAY;
    // 实时读取当前 dataZoom 可视跨度（天）：窗口窄显示到日，宽显示到月。
    // 由 axisLabel.formatter 每次调用时读取，避免依赖 datazoom 事件时序。
    const liveSpan = (): number => {
      try {
        const inst: any = instRef.current;
        const dz = inst && inst.getOption ? inst.getOption().dataZoom : null;
        if (Array.isArray(dz) && dz.length) {
          const d = dz[0] || {};
          const startPct = typeof d.start === 'number' ? d.start : 0;
          const endPct = typeof d.end === 'number' ? d.end : 100;
          const s = (totalSpan * Math.max(0, endPct - startPct)) / 100;
          if (Number.isFinite(s) && s > 0) return s;
        }
      } catch { /* ignore */ }
      return totalSpan;
    };
    const option = {
      animationDuration: 300,
      color: THEME.palette,
      grid: { left: 46, right: 18, top: 28, bottom: zoom ? 64 : 44, containLabel: false },
      ...(zoom
        ? {
            dataZoom: [
              { type: 'inside', throttle: 60 },
              {
                type: 'slider',
                height: 18,
                bottom: 14,
                borderColor: THEME.grid,
                backgroundColor: THEME.gapFill,
                fillerColor: 'rgba(47,107,87,0.12)',
                handleStyle: { color: THEME.pine, borderColor: THEME.pine },
                moveHandleStyle: { color: THEME.bandEdge },
                dataBackground: { lineStyle: { color: THEME.bandEdge }, areaStyle: { color: THEME.gridSoft } },
                selectedDataBackground: { lineStyle: { color: THEME.pine }, areaStyle: { color: 'rgba(47,107,87,0.15)' } },
                textStyle: { color: THEME.axisText, fontSize: 10 },
                labelFormatter: (_v: number, s: string) => s,
              },
            ],
          }
        : {}),
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'line', lineStyle: { color: THEME.bandEdge, type: 'dashed' } },
        backgroundColor: 'rgba(255,255,255,0.97)', borderColor: '#E2DDD0', borderWidth: 1,
        textStyle: { color: '#1B1E1B', fontSize: 11.5 },
        formatter: (params: any) => {
          const hit = (params || []).filter((p: any) => p.value != null && Number.isFinite(Number(Array.isArray(p.value) ? p.value[1] : p.value)));
          if (!hit.length) return '';
          const first = hit[0];
          const date = (first.data && first.data.tip) || fmtYMD(first.axisValue);
          const lines = hit.map((p: any) => {
            const v = Array.isArray(p.value) ? p.value[1] : p.value;
            const shown = p.data && p.data.dv !== undefined ? p.data.dv : v;
            const dot = `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${p.color};margin-right:5px"></span>`;
            return `${dot}<b>${shown}${unit ? ' ' + unit : ''}</b>`;
          }).join('<br/>');
          return `<div style="font-weight:600;margin-bottom:3px">${date}</div>${lines}`;
        },
      },
      xAxis: {
        type: 'time',
        ...(singleTs ? { min: clean[0].ts - 3 * DAY, max: clean[0].ts + 3 * DAY } : { boundaryGap: ['3%', '3%'] }),
        axisLine: { lineStyle: { color: THEME.grid } }, axisTick: { show: false }, splitLine: { show: false },
        // 标签格式随「当前可视窗口跨度」自适应：窗口窄则显示到日（M-D），宽则到月（Y-M）。
        axisLabel: { color: THEME.axisText, fontSize: 10.5, hideOverlap: true, formatter: (ts: number) => axisLabelAdaptive(ts, liveSpan()) },
      },
      yAxis: {
        type: 'value', scale: true, axisLine: { show: false }, axisTick: { show: false },
        splitLine: { lineStyle: { color: THEME.gridSoft } }, axisLabel: { color: THEME.labelText, fontSize: 10 },
      },
      series: [{ ...series, markArea: markAreas.length ? { silent: true, data: markAreas } : undefined }],
    };

    const existing = echarts.getInstanceByDom?.(host);
    if (existing) { try { existing.dispose(); } catch { /* ignore */ } }
    const inst = echarts.init(host, null, { renderer: 'canvas' });
    instRef.current = inst;
    inst.setOption(option, true);
    host.style.height = H + 'px';
    inst.resize();

    // 拖动/缩放后重新计算 x 轴标签（formatter 会按新窗口跨度自适应）。用重设 axisLabel 触发重绘。
    const onZoom = () => {
      try {
        inst.setOption({ xAxis: { axisLabel: { formatter: (ts: number) => axisLabelAdaptive(ts, liveSpan()) } } });
      } catch { /* ignore */ }
    };
    inst.on?.('datazoom', onZoom);

    const ro = new ResizeObserver(() => { try { inst.resize(); } catch { /* ignore */ } });
    ro.observe(host);
    return () => { ro.disconnect(); };
  }, [points, low, high, target, unit, name, height, emptyText, zoom]);

  useEffect(() => () => { try { instRef.current?.dispose?.(); } catch { /* ignore */ } instRef.current = null; }, []);

  return <div ref={hostRef} className="metric-chart" />;
}
