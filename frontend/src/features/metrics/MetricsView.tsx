// 指标趋势：复刻旧前端 js/app.views.metrics.js 的指标工作台。
// 左侧指标索引（搜索 + 来源筛选），右侧统计 + ECharts 趋势 + 时间筛选 + 逐次记录分页。
// 聚合逻辑复用旧核心 assets/metrics.js（window.HealthMetrics），保证「同名同单位」口径一致。
import { useEffect, useMemo, useRef, useState } from 'react';
import { useHead } from '../../components/head';
import { Icon } from '../../components/icons';
import { useStore } from '../../store/useStore';
import { getActiveProfile } from '../../api/profile';
import { api } from '../../api/client';
import { EChart } from '../../lib/EChart';
import { useImportModal } from './ImportModal';
import { collectLabsStd, type StdGroup } from './labsStd';
import { dailyMeasurements } from '../daily/measurements';
import {
  pickLatestMeasurement,
  reliableMeasurementTime,
  sortMeasurements,
  unambiguousDailySeries,
} from '../../lib/measurementOrder';
import type { WindowMetricGroup, WindowMetricsRecord } from '../../lib/globals.d';
import { CompareMedEvents } from './CompareMedEvents';
import { CompareOutlierPanel, CompareRangePanel } from './CompareRange';
import { ComparePanel } from './ComparePanel';
import { LabDepthPanel } from './LabDepthPanel';
import { AnnualComparePanel } from './AnnualComparePanel';
import { EventCorrelationPanel } from './EventCorrelationPanel';
import { useReportModal } from '../reports/ReportModal';

const PAGE = 20;
const pad = (n: number) => String(n).padStart(2, '0');
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

function metricNumber(v: number | null | undefined): string {
  return v === null || v === undefined || !Number.isFinite(v) ? '—' : String(Number(Number(v).toPrecision(10)));
}
function metricResult(row: WindowMetricsRecord): string {
  return row.value === null ? row.qualitative || '—' : (row.comparator || '') + metricNumber(row.value);
}
function rangeText(row: WindowMetricsRecord): string {
  if (row.low === null && row.high === null) return '未记录';
  return `${row.low === null ? '—' : metricNumber(row.low)} – ${row.high === null ? '—' : metricNumber(row.high)}`;
}

const KIND_OPTS: [string, string][] = [
  ['labs', '检验'], ['weights', '体重与身体成分'], ['body', '身体围度'], ['vitals', '生命体征'], ['sleepLogs', '睡眠'],
];

// 检验指标的「说明对象」分类展示顺序（与后端 CATEGORY_ORDER 对应）
const LAB_CAT_ORDER = ['血常规', '肝功能', '肾功能', '血脂', '糖代谢', '电解质', '心血管', '维生素与微量元素'];
const labCatRank = (c: string) => {
  const i = LAB_CAT_ORDER.indexOf(c);
  return i < 0 ? LAB_CAT_ORDER.length : i;
};

function findGroupByKey(groups: WindowMetricGroup[], rawTarget: string): WindowMetricGroup | undefined {
  const target = rawTarget.trim();
  if (!target) return undefined;
  const lower = target.toLowerCase();

  // 1) 精确匹配 g.key 或 g.label
  const exact = groups.find((g) => g.key === target || g.label === target);
  if (exact) return exact;

  // 2) 匹配标准指标原始项名 / 别名（StdGroup.sourceNames）或 records 中的原始 name/rawName
  const byAlias = groups.find((g) => {
    const sg = g as StdGroup;
    if (sg.sourceNames?.some((n) => n === target || n.toLowerCase() === lower)) return true;
    return g.records.some((r) => {
      const rn = typeof r.name === 'string' ? r.name.trim() : '';
      const rrn = typeof r.rawName === 'string' ? r.rawName.trim() : '';
      return (rn && rn.toLowerCase() === lower) || (rrn && rrn.toLowerCase() === lower);
    });
  });
  if (byAlias) return byAlias;

  // 3) 大小写无关精确匹配
  const ciExact = groups.find((g) => g.label.toLowerCase() === lower || g.key.toLowerCase() === lower);
  if (ciExact) return ciExact;

  // 4) 包含匹配
  return groups.find(
    (g) =>
      g.label.toLowerCase().includes(lower) ||
      lower.includes(g.label.toLowerCase()) ||
      (g as StdGroup).sourceNames?.some((n) => n.toLowerCase().includes(lower)),
  );
}

export function MetricsView({ go, initialKey }: { go: (to: string) => void; initialKey?: string }) {
  const { data, reload } = useStore();
  const openReport = useReportModal();
  const [annDate, setAnnDate] = useState(todayISO);
  const [annLabel, setAnnLabel] = useState('');
  const [annBusy, setAnnBusy] = useState(false);
  const { setHead } = useHead();
  const importModal = useImportModal();
  const HM = window.HealthMetrics;

  const groups = useMemo<WindowMetricGroup[]>(() => {
    if (!data || !HM) return [];
    const nonLab = HM.collect(dailyMeasurements(data));
    // 检验指标改用「标准指标」聚合（跨单位/方法按基准单位对齐）
    const labStd = collectLabsStd(data.labs, data.reports);
    return [...labStd, ...nonLab].sort(
      (a, b) => (a.kind === 'labs' ? 0 : 1) - (b.kind === 'labs' ? 0 : 1) ||
        b.records.length - a.records.length || a.label.localeCompare(b.label, 'zh'),
    );
  }, [data, HM]);

  const [q, setQ] = useState('');
  const [kind, setKind] = useState('');
  const [labCat, setLabCat] = useState('');
  const [selectedKey, setSelectedKey] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [period, setPeriod] = useState<'all' | '90' | '365' | 'custom'>('all');
  const [page, setPage] = useState(1);
  const [picking, setPicking] = useState(false);
  const compareRef = useRef<HTMLDivElement | null>(null);
  const [memberName, setMemberName] = useState('我的档案');
  const lastKeyRef = useRef('');
  const appliedInitialKeyRef = useRef<string | null>(null);

  const selected = groups.find((g) => g.key === selectedKey) || groups[0];

  // 深链参数 #/metrics?key=...：在 groups 就绪或 initialKey 变化时定位目标指标
  useEffect(() => {
    if (!initialKey || !groups.length) return;
    if (appliedInitialKeyRef.current === initialKey) return;
    appliedInitialKeyRef.current = initialKey;
    const matched = findGroupByKey(groups, initialKey);
    if (!matched) return;
    setSelectedKey(matched.key);
    setKind((curKind) => (curKind && matched.kind !== curKind ? '' : curKind));
    setLabCat((curCat) => (curCat && !(matched.kind === 'labs' && matched.category === curCat) ? '' : curCat));
    setQ((curQ) => {
      const needle = curQ.trim().toLowerCase();
      if (!needle) return curQ;
      const hay = [matched.label, matched.unit, matched.category, matched.detail].join(' ').toLowerCase();
      return hay.includes(needle) ? curQ : '';
    });
  }, [groups, initialKey]);

  const handleSelectMetric = (key: string) => {
    setSelectedKey(key);
    setPicking(false);
    appliedInitialKeyRef.current = key;
    if (typeof window !== 'undefined') {
      const nextHash = `#/metrics?key=${encodeURIComponent(key)}`;
      if (window.location.hash !== nextHash) {
        window.history.replaceState(null, '', nextHash);
      }
    }
  };

  const goCompare = () => {
    setPicking(false);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        compareRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
  };

  useEffect(() => {
    let alive = true;
    const pid = getActiveProfile();
    api.ai
      .profiles()
      .then((res) => {
        if (!alive) return;
        const m = (res.profiles as any[]).find((x) => x.id === pid);
        setMemberName(m?.name || (pid === 'default' ? '我的档案' : '成员档案'));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (selected && selected.key !== lastKeyRef.current) { setPage(1); lastKeyRef.current = selected.key; }
  }, [selected]);

  useEffect(() => {
    setHead({
      eyebrow: `当前档案 · ${memberName}`,
      title: '指标趋势',
      sub: '按指标汇总记录，查看每一次结果和变化。',
      actions: (
        <>
          <button className="btn btn-ghost" type="button" onClick={() => go('labs-unmapped')}>指标维护</button>
          <button className="btn btn-ghost" type="button" onClick={() => go('labs-all')}>全部检验记录</button>
          <button
            className="btn btn-secondary"
            type="button"
            onClick={goCompare}
            aria-label="进入多指标对比，保留当前已选选项并跳到对比图"
          >
            多指标对比 ↓
          </button>
          <button className="btn btn-primary" type="button" onClick={() => importModal({ mode: 'text' })}><Icon name="plus" />录入检验</button>
        </>
      ),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberName]);

  const visible = groups.filter((g) => {
    if (kind && g.kind !== kind) return false;
    if (labCat && !(g.kind === 'labs' && g.category === labCat)) return false;
    const needle = q.trim().toLowerCase();
    if (!needle) return true;
    return [g.label, g.unit, g.category, g.detail].join(' ').toLowerCase().includes(needle);
  });

  // 左侧列表分组：检验项按「说明对象」分类分组；其他来源不分组
  type ListSection = { key: string; title: string; items: WindowMetricGroup[] };
  const sections = useMemo<ListSection[]>(() => {
    const labItems = visible.filter((g) => g.kind === 'labs');
    const otherItems = visible.filter((g) => g.kind !== 'labs');
    const out: ListSection[] = [];
    const byCat = new Map<string, WindowMetricGroup[]>();
    for (const g of labItems) {
      const c = g.category || '其他检验';
      if (!byCat.has(c)) byCat.set(c, []);
      byCat.get(c)!.push(g);
    }
    const cats = [...byCat.keys()].sort((a, b) => labCatRank(a) - labCatRank(b) || a.localeCompare(b, 'zh'));
    for (const c of cats) out.push({ key: 'cat:' + c, title: c, items: byCat.get(c)!.sort((a, b) => b.records.length - a.records.length || a.label.localeCompare(b.label, 'zh')) });
    if (otherItems.length) out.push({ key: 'other', title: '其他健康指标', items: otherItems });
    return out;
  }, [visible]);

  // 可用分类（给下拉）
  const labCats = useMemo(() => {
    const s = new Set<string>();
    for (const g of groups) if (g.kind === 'labs' && g.category) s.add(g.category);
    return [...s].sort((a, b) => labCatRank(a) - labCatRank(b) || a.localeCompare(b, 'zh'));
  }, [groups]);

  const records = selected ? HM.filter(selected.records, from, to) : [];
  const stats = selected ? HM.summary(records) : null;
  const totalPages = Math.max(1, Math.ceil(records.length / PAGE));
  const curPage = Math.min(Math.max(1, page), totalPages);
  // 明细倒序：日期优先，同日仅在双方都有可靠且不相等时刻时按时刻倒序，并列保持原顺序。
  const orderedRecords = selected ? sortMeasurements(records, 'desc', selected.kind) : [];
  const pageRows = orderedRecords.slice((curPage - 1) * PAGE, curPage * PAGE);
  // 趋势点：同日多条且时刻可靠互异时取当天最后一次；先后未确定或时刻重复的日期不画。
  const chartSeries = selected && stats
    ? unambiguousDailySeries(stats.numeric, (r) => (typeof r.value === 'number' ? r.value : null), selected.kind)
    : { points: [] as { date: string; value: number }[], omitted: [] as WindowMetricsRecord[] };
  const recordDayCount = new Set(records.map((r) => r.date)).size;
  const omittedDayCount = new Set(chartSeries.omitted.map((r) => r.date)).size;
  const latestTime = stats?.latest ? reliableMeasurementTime(stats.latest, selected?.kind) : '';
  const prevTime = stats?.previous ? reliableMeasurementTime(stats.previous, selected?.kind) : '';
  const latestCandidates = stats?.latestCandidates ?? [];
  const candidateDate = latestCandidates[0]?.date ?? '';
  const candidateDayCount = candidateDate ? records.filter((r) => r.date === candidateDate).length : 0;

  const applyPeriod = (p: 'all' | '90' | '365') => {
    setPeriod(p);
    if (p === 'all') { setFrom(''); setTo(''); }
    else {
      const end = todayISO();
      const start = new Date(end + 'T00:00:00');
      start.setDate(start.getDate() - Number(p) + 1);
      setFrom(`${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`);
      setTo(end);
    }
    setPage(1);
  };

  if (!groups.length) {
    return (
      <div className="stack">
        <div className="metric-empty" style={{ padding: '40px 20px', textAlign: 'center' }}>
          <h2>还没有可汇总的指标</h2>
          <p className="hint">录入检验结果、体重或生命体征后，就能按指标查看变化。仅保存报告图片或文字不会自动生成指标。</p>
          <button className="btn btn-primary" type="button" onClick={() => importModal({ mode: 'text' })}>录入检验结果</button>
        </div>
      </div>
    );
  }

  return (
    <div className={'metric-workspace' + (picking ? ' is-picking' : '')}>
      <button
        type="button"
        className="metric-mobile-toggle"
        aria-expanded={picking}
        aria-controls="metricIndexPanel"
        onClick={() => setPicking((v) => !v)}
      >
        <span className="metric-mobile-toggle-label">
          <strong>{selected.label}</strong>
          <small>{[selected.category, selected.unit].filter(Boolean).join(' · ') || '点击切换指标'}</small>
        </span>
        <span className="metric-mobile-toggle-act">
          {picking ? '收起列表' : `切换指标（共 ${groups.length} 项）`}
        </span>
      </button>

      <aside id="metricIndexPanel" className="metric-index" aria-label="指标列表">
        <div className="metric-index-head">
          <div className="metric-index-title-row">
            <h2>选择指标 <small>{groups.length}</small></h2>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {picking && (
                <button type="button" className="btn btn-ghost metric-index-close" onClick={() => setPicking(false)}>
                  完成
                </button>
              )}
            </span>
          </div>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索指标名称" aria-label="搜索指标名称" />
          <select value={kind} onChange={(e) => { setKind(e.target.value); setLabCat(''); }} aria-label="按指标来源筛选">
            <option value="">全部来源</option>
            {KIND_OPTS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
          {(kind === '' || kind === 'labs') && labCats.length > 0 && (
            <select value={labCat} onChange={(e) => setLabCat(e.target.value)} aria-label="按检验分类筛选">
              <option value="">全部分类</option>
              {labCats.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          )}
        </div>
        <div className="metric-index-list">
          {visible.length === 0 ? <p className="metric-no-results">没有匹配的指标，试试其他名称或来源。</p> : sections.map((sec) => (
            <div key={sec.key} className="metric-index-section">
              <div className="metric-index-cat" style={{
                position: 'sticky', top: 0, zIndex: 1,
                padding: '6px 8px 4px', fontSize: 11, fontWeight: 600, letterSpacing: '.02em',
                color: 'var(--pine-2)', background: 'var(--bg, #fff)',
                borderBottom: '1px solid var(--line-soft)',
              }}>{sec.title}<span style={{ color: 'var(--ink-4)', fontWeight: 400, marginLeft: 6 }}>{sec.items.length}</span></div>
              {sec.items.map((g) => {
                const pick = pickLatestMeasurement(g.records, g.kind);
                const preview = pick.latest
                  ? metricResult(pick.latest)
                  : pick.candidates.length
                    ? pick.candidates.map((r) => metricResult(r)).join(' / ')
                    : '—';
                const on = g.key === selected?.key;
                return (
                  <button key={g.key} type="button" onClick={() => handleSelectMetric(g.key)} title={g.label}
                    className={'metric-index-row' + (on ? ' is-selected' : '')} aria-current={on ? 'true' : undefined}
                    style={{
                      display: 'flex', justifyContent: 'space-between', width: '100%', textAlign: 'left',
                      padding: '8px 8px 8px 14px', border: 'none', borderBottom: '1px solid var(--line-soft)',
                      background: on ? 'var(--bg-hover)' : 'transparent', cursor: 'pointer',
                      borderLeft: on ? '2px solid var(--pine-600)' : '2px solid transparent',
                    }}>
                    <span className="metric-index-name">{g.label}
                      <small style={{ display: 'block', color: 'var(--ink-4)', fontSize: 11 }}>
                        {[g.unit || '无单位', g.detail].filter(Boolean).join(' · ')}
                      </small>
                    </span>
                    <span className="metric-index-value" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {preview}
                      <small style={{ display: 'block', color: 'var(--ink-4)', fontSize: 11 }}>{g.records.length} 条</small>
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </aside>

      <section className="metric-detail" aria-label="指标详情">
        <header className="metric-detail-head">
          <div>
            <h2>{selected.label}</h2>
            <p className="hint">{[selected.category, selected.unit || '单位未记录', selected.detail].filter(Boolean).join(' · ')}</p>
          </div>
          <span className="hint">{selected.records.length} 条历史记录</span>
        </header>

        <div className="metric-time-controls">
          <label>
            从
            <input
              type="date"
              value={from}
              onChange={(e) => {
                const v = e.target.value;
                setFrom(v);
                setPeriod(!v && !to ? 'all' : 'custom');
              }}
              aria-label="起始日期"
            />
          </label>
          <label>
            至
            <input
              type="date"
              value={to}
              onChange={(e) => {
                const v = e.target.value;
                setTo(v);
                setPeriod(!from && !v ? 'all' : 'custom');
              }}
              aria-label="结束日期"
            />
          </label>
          <button className="btn btn-secondary" type="button" onClick={() => setPage(1)}>应用</button>
          <div className="metric-quick" role="group" aria-label="快捷时间范围">
            <button type="button" className={period === 'all' ? 'is-on' : ''} aria-pressed={period === 'all'} onClick={() => applyPeriod('all')}>全部</button>
            <button type="button" className={period === '90' ? 'is-on' : ''} aria-pressed={period === '90'} onClick={() => applyPeriod('90')}>近 90 天</button>
            <button type="button" className={period === '365' ? 'is-on' : ''} aria-pressed={period === '365'} onClick={() => applyPeriod('365')}>近一年</button>
          </div>
        </div>

        {stats && (
          <div className="metric-statistics">
            <div>
              <span>
                {stats.latest
                  ? `最近结果　${stats.latest.date}${latestTime ? ' ' + latestTime : ''}`
                  : latestCandidates.length
                    ? `最近日期　${candidateDate} · 当日 ${candidateDayCount || latestCandidates.length} 条（先后未确定）`
                    : '最近结果'}
              </span>
              {stats.latest ? (
                <strong>
                  {metricResult(stats.latest)}
                  {stats.latest.value !== null && selected.unit ? <small className="metric-unit">{selected.unit}</small> : null}
                </strong>
              ) : latestCandidates.length ? (
                <strong className="metric-extremes" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  {latestCandidates.map((r) => (
                    <span key={r.id}>
                      {metricResult(r)}
                      {r.value !== null && selected.unit ? <small className="metric-unit">{selected.unit}</small> : null}
                      <small style={{ marginLeft: 6, fontWeight: 400, color: 'var(--ink-4)' }}>{r.source || '来源未记录'}</small>
                    </span>
                  ))}
                </strong>
              ) : (
                <strong>—</strong>
              )}
            </div>
            <div>
              <span>较上一条{stats.previous ? `　${stats.previous.date}${prevTime ? ' ' + prevTime : ''}` : ''}</span>
              <strong>
                {stats.delta === null ? '—' : (stats.delta > 0 ? '+' : '') + metricNumber(stats.delta)}
                {stats.delta !== null && selected.unit ? <small className="metric-unit">{selected.unit}</small> : null}
              </strong>
            </div>
            <div>
              <span>筛选范围内最低 / 最高</span>
              <strong className="metric-extremes">
                {metricNumber(stats.min)} / {metricNumber(stats.max)}
                {selected.unit ? <small className="metric-unit">{selected.unit}</small> : null}
              </strong>
            </div>
          </div>
        )}
        {stats && latestCandidates.length > 0 && (
          <p className="metric-chart-note hint" style={{ marginTop: 4 }}>
            最近日期有多条结果且先后未确定：并列展示各条结果与来源，不推断谁先谁后，也不计算「较上一条」差值。
          </p>
        )}

        <div style={{ margin: '8px 0' }}>
          {records.length === 0 ? (
            <p className="metric-no-results">当前时间范围没有数据。</p>
          ) : !stats?.numeric.length ? (
            <p className="metric-no-results">该指标为定性结果，按日期查看下方明细，不转换为数值曲线。</p>
          ) : chartSeries.points.length === 0 ? (
            <p className="metric-no-results">同一天有多条结果，日粒度曲线无法区分日内先后，未绘制曲线；请查看下方逐次记录。</p>
          ) : chartSeries.points.length === 1 && chartSeries.omitted.length > 0 ? (
            <p className="metric-no-results">
              当前筛选范围实际有 {recordDayCount} 个记录日、{records.length} 条记录；其中 {omittedDayCount} 个日期因同日先后未确定或时刻重复未绘制，仅剩 1 个可绘制日期，不足两天，无法连线，暂不展示曲线；请查看下方逐次记录。
            </p>
          ) : (
            <EChart
              points={chartSeries.points}
              low={stats.sharedRange?.low ?? null}
              high={stats.sharedRange?.high ?? null}
              unit={selected.unit}
              name={selected.label}
              height={window.innerWidth < 700 ? 220 : 270}
              allowExport
              linkGroup="health-metrics"
              annotations={
                Array.isArray((data?.organizer as { chartAnnotations?: unknown } | undefined)?.chartAnnotations)
                  ? ((data?.organizer as { chartAnnotations?: { date: string; label: string }[] }).chartAnnotations || [])
                  : []
              }
              onPointClick={(clickedDate) => {
                if (selected.kind !== 'labs' || !data) return;
                const hit = records.find((r) => r.date === clickedDate && (r as { reportId?: string }).reportId);
                const rid = (hit as { reportId?: string } | undefined)?.reportId;
                const rep = rid ? data.reports.find((rp) => rp.id === rid) : data.reports.find((rp) => rp.date === clickedDate);
                if (rep) {
                  openReport({ mode: 'view', report: rep, onSaved: () => void reload(), onDeleted: () => void reload() });
                }
              }}
            />
          )}
        </div>
        <p className="metric-chart-note hint" style={{ marginTop: 4 }}>
          {(() => {
            const g = selected as StdGroup;
            const parts: string[] = [];
            if (stats?.variedRange) parts.push('各次参考范围不同，请以明细中各自的范围为准。');
            else if (stats?.sharedRange) parts.push('底色为这些记录共同的参考范围。');
            if (g.mixedUnits) parts.push(`该指标各次原始单位不同，已统一换算到基准单位 ${selected.unit} 后对比。`);
            if (g.methods && g.methods.length > 1) parts.push(`检测方法不同（${g.methods.join('、')}），结果可比性有限。`);
            else if (g.methods && g.methods.length === 1) parts.push(`测定方法：${g.methods[0]}。`);
            if (chartSeries.omitted.length) {
              const days = Array.from(new Set(chartSeries.omitted.map((r) => r.date)));
              parts.push(`同一天有多条结果且先后未确定或时刻重复的日期（${days.join('、')}）未绘制到曲线，避免显示虚假的当日先后；列表按日期与可靠时刻排列，无可靠时刻时并列展示。`);
            }
            parts.push('按日曲线每天只取一个点：同一天有多条数值结果且时刻可靠、互不重复时，取当天最后一次；先后未确定或时刻重复的日期不绘制。');
            parts.push('连接线仅辅助观察，未测日期不补值。');
            return parts.join(' ');
          })()}
        </p>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 6, fontSize: 12 }}>
          <span className="hint">自定义事件标注：</span>
          <input type="date" aria-label="标注日期" value={annDate} onChange={(e) => setAnnDate(e.target.value)} style={{ padding: '2px 6px' }} />
          <input type="text" aria-label="标注说明" placeholder="如：开始控糖 / 调整降压药" value={annLabel} onChange={(e) => setAnnLabel(e.target.value)} style={{ padding: '2px 8px', minWidth: 160 }} />
          <button
            type="button"
            className="btn btn-secondary btn-mini"
            disabled={annBusy || !annLabel.trim() || !data}
            onClick={async () => {
              if (!data || !annLabel.trim()) return;
              setAnnBusy(true);
              try {
                const prev = Array.isArray((data.organizer as { chartAnnotations?: unknown } | undefined)?.chartAnnotations)
                  ? ((data.organizer as { chartAnnotations?: { date: string; label: string }[] }).chartAnnotations || [])
                  : [];
                await api.putOrganizer({ chartAnnotations: [...prev, { date: annDate, label: annLabel.trim() }] }, data.snapshotVersion);
                setAnnLabel('');
                await reload();
              } finally {
                setAnnBusy(false);
              }
            }}
          >
            ＋ 添加标注
          </button>
          <span className="hint">（点击趋势图数据点可直接查看对应报告原件）</span>
        </div>

        <CompareMedEvents data={data} from={from} to={to} records={records} />
        <CompareOutlierPanel records={records} kind={selected.kind} unit={selected.unit} label={selected.label} />

        <div className="metric-history-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginTop: 16 }}>
          <h3 style={{ margin: 0, fontSize: 'var(--fs-h2)' }}>逐次记录</h3>
          <span className="hint">{records.length} 条 · {stats?.days ?? 0} 个记录日</span>
        </div>
        <div className="metric-table-wrap" style={{ overflow: 'auto' }}>
          <table className="metric-table data">
            <thead><tr><th>日期</th><th>结果{selected.unit ? `（${selected.unit}）` : ''}</th><th>参考范围</th><th>来源 / 备注</th></tr></thead>
            <tbody>
              {pageRows.map((row) => {
                const exact = !row.comparator || row.comparator === '=';
                const hi = row.flag === 'H' || (exact && row.value !== null && row.high !== null && row.value > row.high);
                const lo = row.flag === 'L' || (exact && row.value !== null && row.low !== null && row.value < row.low);
                const sr = row as unknown as StdGroup['records'][number];
                const recTime = reliableMeasurementTime(row, selected.kind);
                return (
                  <tr key={row.id}>
                    <td className="date">
                      {row.date}
                      {recTime ? <small style={{ display: 'block', color: 'var(--ink-4)', fontSize: 11 }}>{recTime}</small> : null}
                    </td>
                    <td className={'metric-result' + (hi || lo ? ' is-flagged' : '')} style={hi || lo ? { color: '#B4553F', fontWeight: 600 } : undefined}>
                      {metricResult(row)}{hi ? ' ↑' : lo ? ' ↓' : ''}
                      {sr.converted && sr.rawValue !== null && sr.rawValue !== undefined ? (
                        <small style={{ display: 'block', color: 'var(--ink-4)', fontSize: 11 }}>原始 {row.comparator}{metricNumber(sr.rawValue)} {sr.rawUnit}</small>
                      ) : null}
                    </td>
                    <td data-label="参考范围">{rangeText(row)}</td>
                    <td data-label="来源 / 备注">{row.source || '—'}{sr.method ? <small style={{ color: 'var(--ink-4)' }}>　{sr.method}</small> : null}{row.note ? <small style={{ color: 'var(--ink-4)' }}>　{row.note}</small> : null}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {totalPages > 1 && (
          <div className="metric-pagination" style={{ display: 'flex', gap: 10, justifyContent: 'center', alignItems: 'center', marginTop: 12 }}>
            <button className="btn" type="button" disabled={curPage === 1} onClick={() => setPage((p) => p - 1)}>上一页</button>
            <span className="hint">{curPage} / {totalPages}</span>
            <button className="btn" type="button" disabled={curPage === totalPages} onClick={() => setPage((p) => p + 1)}>下一页</button>
          </div>
        )}
        <CompareRangePanel
          records={records}
          kind={selected.kind}
          unit={selected.unit}
          from={from}
          to={to}
          label={selected.label}
        />
        {selected.kind === 'labs' && data && (
          <LabDepthPanel
            metricName={selected.label}
            labs={data.labs}
            reports={data.reports}
            visits={data.visits}
            medications={data.medications}
            organizer={(data as { organizer?: Record<string, unknown> }).organizer}
          />
        )}
        {data && (
          <EventCorrelationPanel
            data={data}
            metricName={selected.label}
            unit={selected.unit}
          />
        )}
        <div ref={compareRef} style={{ scrollMarginTop: 72 }}>
          <ComparePanel groups={groups} activeKey={selected.key} from={from} to={to} />
        </div>
        {data && (
          <AnnualComparePanel
            reports={data.reports}
            labs={data.labs}
            onOpenUnmapped={() => go('labs-unmapped')}
          />
        )}
      </section>
    </div>
  );
}
