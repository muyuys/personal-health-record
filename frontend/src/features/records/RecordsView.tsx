// 就医记录页：完整复刻旧前端 renderRecords（js/app.views.records.js:555）。
// 统一的时间线：就诊 + 报告 + 无报告归属的检验 + 用药；
// 顶部 全部/就诊/报告/用药 分段筛选（带计数）+ 搜索/日期筛选面板；
// 结果按年份分组、每页 20 条；页头四按钮（指标趋势 / 搜索 / 存一份报告 / 记一次就诊）。
import { useEffect, useMemo, useRef, useState } from 'react';
import { useHead } from '../../components/head';
import { Icon } from '../../components/icons';
import { useStore } from '../../store/useStore';
import { getActiveProfile } from '../../api/profile';
import { api } from '../../api/client';
import { RecCard } from './RecCard';
import { UnifiedTimelinePanel } from './UnifiedTimelinePanel';
import { MedManagementPanel } from '../meds/MedManagementPanel';
import { InboxPanel } from '../reports/InboxPanel';
import { useReportModal } from '../reports/ReportModal';
import { useMedModal } from '../meds/MedModal';
import { useGlobalSearchModal } from '../common/GlobalSearchModal';
import {
  REC_TYPES,
  filterEvents,
  recordCounts,
  recordEvents,
  recentSorted,
  isISODate,
  type RecEvent,
  type RecType,
  type RecordsQuery,
} from './recordsEvents';

const REC_PAGE_SIZE = 20;
const VALID_TYPES = new Set<RecType>(['all', 'visit', 'report', 'med']);

function parseRecordsQuery(query?: Record<string, string>, fallbackType?: RecType): RecordsQuery {
  const rawT = query?.t as RecType | undefined;
  const t: RecType = rawT && VALID_TYPES.has(rawT) ? rawT : fallbackType || 'all';
  const p = Math.max(1, parseInt(query?.p || '1', 10) || 1);
  return {
    t,
    q: query?.q || '',
    from: query?.from || '',
    to: query?.to || '',
    p,
  };
}

function buildRecordsPath(state: RecordsQuery): string {
  const params = new URLSearchParams();
  if (state.t && state.t !== 'all') params.set('t', state.t);
  if (state.q) params.set('q', state.q);
  if (state.from) params.set('from', state.from);
  if (state.to) params.set('to', state.to);
  if (state.p > 1) params.set('p', String(state.p));
  const qs = params.toString();
  return qs ? `records?${qs}` : 'records';
}

interface Props {
  go: (to: string) => void;
  onOpenVisit: (id: string, back?: string) => void;
  onNewVisit: () => void;
  flash?: { kind: string; id: string } | null;
  initialType?: RecType;
  initialAction?: 'new-report';
  routeQuery?: Record<string, string>;
}

export function RecordsView({
  go,
  onOpenVisit,
  onNewVisit,
  flash,
  initialType,
  initialAction,
  routeQuery,
}: Props) {
  const { setHead } = useHead();
  const { data, loading, error, reload } = useStore();
  const openReport = useReportModal();
  const openMed = useMedModal();
  const openSearch = useGlobalSearchModal(go);

  const goMetric = (name: string) => {
    go(name ? `metrics?key=${encodeURIComponent(name)}` : 'metrics');
  };
  const openReportView = (id: string) => {
    const rep = data?.reports.find((r) => r.id === id) || null;
    if (rep) openReport({ mode: 'view', report: rep, onSaved: () => void reload(), onDeleted: () => void reload(), goMetric });
  };
  const openReportNew = () => {
    openReport({ mode: 'edit', onSaved: () => void reload() });
  };
  const openMedView = (id: string) => {
    const med = data?.medications.find((m) => m.id === id) || null;
    if (med) openMed({ mode: 'view', med, onSaved: () => void reload(), onDeleted: () => void reload() });
  };
  const openMedNew = () => {
    openMed({ mode: 'edit', onSaved: () => void reload() });
  };

  const searchRef = useRef(openSearch);
  const openReportNewRef = useRef(openReportNew);
  const onNewVisitRef = useRef(onNewVisit);
  searchRef.current = openSearch;
  openReportNewRef.current = openReportNew;
  onNewVisitRef.current = onNewVisit;

  const [q, setQ] = useState<RecordsQuery>(() => parseRecordsQuery(routeQuery, initialType));
  const [viewMode, setViewMode] = useState<'list' | 'timeline' | 'meds'>('list');
  const [searchInput, setSearchInput] = useState<string>(() => routeQuery?.q || '');
  const [panelOpen, setPanelOpen] = useState(false);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [memberName, setMemberName] = useState('我的档案');

  // 搜索框 300ms 防抖：打字瞬时响应，减少高频过滤与 history.replaceState
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setQ((s) => (s.q === searchInput ? s : { ...s, q: searchInput, p: 1 }));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // 外部路由或「清空筛选」变更 q.q 时反向同步到输入框
  useEffect(() => {
    setSearchInput((cur) => (cur === q.q ? cur : q.q));
  }, [q.q]);

  // 路由切换（如 #/reports、#/meds 或带 query 返回）时同步筛选态
  const routeKey = JSON.stringify({
    t: routeQuery?.t || '',
    q: routeQuery?.q || '',
    from: routeQuery?.from || '',
    to: routeQuery?.to || '',
    p: routeQuery?.p || '',
    initialType: initialType || '',
  });
  const prevRouteKeyRef = useRef(routeKey);
  useEffect(() => {
    if (prevRouteKeyRef.current === routeKey) return;
    prevRouteKeyRef.current = routeKey;
    const next = parseRecordsQuery(routeQuery, initialType);
    setQ((prev) =>
      prev.t === next.t &&
      prev.q === next.q &&
      prev.from === next.from &&
      prev.to === next.to &&
      prev.p === next.p
        ? prev
        : next,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey]);

  // 筛选条件与页码同步到 URL hash（用 replaceState 避免触发 hashchange 死循环）
  useEffect(() => {
    const nextHash = '#/' + buildRecordsPath(q);
    if (typeof window !== 'undefined' && window.location.hash !== nextHash) {
      window.history.replaceState(window.history.state, '', nextHash);
    }
  }, [q]);

  // 路由为 #/new-report 时自动拉起新建报告弹层
  const newReportHandledRef = useRef(false);
  useEffect(() => {
    if (initialAction === 'new-report' && !newReportHandledRef.current) {
      newReportHandledRef.current = true;
      openReportNewRef.current();
    } else if (initialAction !== 'new-report') {
      newReportHandledRef.current = false;
    }
  }, [initialAction]);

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

  const counts = useMemo(
    () => (data ? recordCounts(data, q) : { all: 0, visit: 0, report: 0, med: 0 }),
    [data, q],
  );
  const filtered = !!(q.q || q.from || q.to);
  const panelShown = panelOpen || filtered;

  useEffect(() => {
    setHead({
      eyebrow: `当前档案 · ${memberName}`,
      title: '就医记录',
      sub: '同一次看病，资料、用药、安排都在一条里',
      actions: (
        <>
          <button className="btn btn-ghost" type="button" onClick={() => go('metrics')}>
            <Icon name="trend" />
            指标趋势
          </button>
          <button
            className="icon-btn"
            type="button"
            aria-label="搜索档案"
            title="搜索档案（/）"
            onClick={() => searchRef.current()}
          >
            <Icon name="search" />
          </button>
          <button className="btn btn-secondary" type="button" onClick={() => openReportNewRef.current()}>
            <Icon name="file" />
            存一份报告
          </button>
          <button className="btn btn-primary" type="button" onClick={() => onNewVisitRef.current()}>
            <Icon name="plus" />
            记一次就诊
          </button>
        </>
      ),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberName]);

  if (loading && !data) return <p className="hint">加载中…</p>;
  if (error && !data)
    return (
      <div className="notice notice--danger" role="alert">
        <span>加载失败：{error}</span>
        <button className="btn-plain" type="button" onClick={() => void reload()}>
          重试
        </button>
      </div>
    );
  if (!data) return null;

  const list = filterEvents(recordEvents(data, q), q);
  const { dated, undated } = recentSorted(list);
  const ordered = undated.concat(dated);
  const pages = Math.max(1, Math.ceil(list.length / REC_PAGE_SIZE));
  const page = Math.min(q.p, pages);
  const rows = ordered.slice((page - 1) * REC_PAGE_SIZE, page * REC_PAGE_SIZE);

  // 年分组：日期未确认独立一组，排在所有年份之前
  const groups: { key: string; items: RecEvent[] }[] = [];
  let cur: { key: string; items: RecEvent[] } | null = null;
  rows.forEach((e) => {
    const key = isISODate(e.date) ? e.date.slice(0, 4) + ' 年' : '日期未确认';
    if (!cur || cur.key !== key) {
      cur = { key, items: [] };
      groups.push(cur);
    }
    cur.items.push(e);
  });

  const tierCount =
    q.t === 'visit'
      ? counts.visit
      : q.t === 'report'
      ? counts.report
      : q.t === 'med'
      ? counts.med
      : counts.all;
  const summaryText = q.q || q.from || q.to || q.t !== 'all' ? `已筛选 · 共 ${tierCount} 条` : '';

  const openEvent = (ev: RecEvent) => {
    if (ev.kind === 'visit') onOpenVisit(ev.id, buildRecordsPath(q));
    else if (ev.kind === 'med') openMedView(ev.id);
    else if (ev.kind === 'report') openReportView(ev.id);
    else if (ev.kind === 'lab') go('labs-all');
  };

  const switchType = (t: RecType) => setQ((s) => ({ ...s, t, p: 1 }));

  const isEmpty = list.length === 0;
  const countsAny = counts.all > 0;

  return (
    <div className="stack">
      <div className="chip-tabs" role="tablist" aria-label="记录视图模式">
        <button type="button" role="tab" aria-selected={viewMode === 'list'} className={'chip-tab' + (viewMode === 'list' ? ' is-on' : '')} onClick={() => setViewMode('list')}>
          就医记录列表
        </button>
        <button type="button" role="tab" aria-selected={viewMode === 'timeline'} className={'chip-tab' + (viewMode === 'timeline' ? ' is-on' : '')} onClick={() => setViewMode('timeline')}>
          统一健康时间轴
        </button>
        <button type="button" role="tab" aria-selected={viewMode === 'meds'} className={'chip-tab' + (viewMode === 'meds' ? ' is-on' : '')} onClick={() => setViewMode('meds')}>
          用药管理与打卡
        </button>
      </div>

      {viewMode === 'timeline' && (
        <UnifiedTimelinePanel
          onOpenVisit={(id) => onOpenVisit(id, buildRecordsPath(q))}
          onOpenReport={openReportView}
          onOpenMed={openMedView}
          go={go}
        />
      )}

      {viewMode === 'meds' && (
        <MedManagementPanel onOpenMed={openMedView} onNewMed={openMedNew} />
      )}

      {viewMode === 'list' && (
        <>
      <div className="seg-row">
        <div
          className="seg seg--fill"
          role="tablist"
          aria-label="按类型筛选"
          style={{ gridTemplateColumns: `repeat(${REC_TYPES.length},minmax(0,1fr))` }}
        >
          {REC_TYPES.map(([v, label]) => (
            <button
              key={v}
              className={'seg-btn' + (q.t === v ? ' is-on' : '')}
              type="button"
              role="tab"
              aria-selected={q.t === v}
              onClick={() => switchType(v)}
            >
              {label}
              <span className="seg-n">{counts[v]}</span>
            </button>
          ))}
        </div>
        <div className="seg-tools">
          <button
            className={'btn ' + (inboxOpen ? 'btn-primary' : 'btn-secondary')}
            type="button"
            onClick={() => setInboxOpen((v) => !v)}
          >
            资料箱
          </button>
          <button
            className={'btn ' + (filtered ? 'btn-primary' : 'btn-secondary')}
            type="button"
            aria-label="按关键词与日期筛选"
            aria-expanded={panelShown}
            aria-controls="recFilterPanel"
            aria-pressed={filtered}
            onClick={() => setPanelOpen((v) => !v)}
          >
            筛选
          </button>
        </div>
      </div>

      {inboxOpen && <InboxPanel />}

      <div id="recFilterPanel" hidden={!panelShown}>
        <div className="card" style={{ padding: 'var(--sp-4)' }}>
          <div className="form-grid record-filter-fields">
            <div className="field">
              <label htmlFor="recQ">搜索</label>
              <input
                id="recQ"
                type="search"
                value={searchInput}
                placeholder="医院、诊断、药名、报告名"
                autoComplete="off"
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="recFrom">从</label>
              <input
                id="recFrom"
                type="date"
                value={q.from}
                onChange={(e) => setQ((s) => ({ ...s, from: e.target.value, p: 1 }))}
              />
            </div>
            <div className="field">
              <label htmlFor="recTo">至</label>
              <input
                id="recTo"
                type="date"
                value={q.to}
                onChange={(e) => setQ((s) => ({ ...s, to: e.target.value, p: 1 }))}
              />
            </div>
          </div>
          <div className="form-actions" style={{ marginTop: 'var(--sp-3)' }}>
            <button
              className="btn btn-secondary"
              type="button"
              onClick={() => setQ((s) => ({ ...s, q: '', from: '', to: '', p: 1 }))}
            >
              清空筛选
            </button>
          </div>
        </div>
      </div>

      <p className="hint" id="recSummary">
        {summaryText}
      </p>

      <div id="recList">
        {isEmpty ? (
          <RecordsEmpty q={q} countsAny={countsAny} filtered={filtered} onNewVisit={onNewVisit} onNewReport={openReportNew} onNewMed={openMedNew} onClear={() => setQ((s) => ({ ...s, q: '', from: '', to: '', p: 1 }))} />
        ) : (
          <div
            className="rec-group-wrap"
            style={{ display: 'flex', flexDirection: 'column', gap: 'var(--sp-6)' }}
          >
            {groups.map((g) => (
              <section className="rec-group" key={g.key}>
                <div className="rec-group-head">
                  <h2>{g.key}</h2>
                  <span>{g.items.length} 条</span>
                </div>
                {g.items.map((e) => (
                  <RecCard
                    key={e.kind + ':' + (e.id || e.date + e.title)}
                    ev={e}
                    onOpen={openEvent}
                    onMore={() => openEvent(e)}
                    flash={!!(flash && flash.kind === e.kind && flash.id === e.id)}
                    highlight={q.q}
                  />
                ))}
              </section>
            ))}
          </div>
        )}
      </div>

      {pages > 1 ? (
        <div className="pager" style={{ marginTop: 'var(--sp-6)' }}>
          <span className="pager-info">
            第 {page} / {pages} 页
          </span>
          <span className="pager-ctl">
            <button
              className={'pager-btn' + (page <= 1 ? ' is-dis' : '')}
              type="button"
              disabled={page <= 1}
              onClick={() => setQ((s) => ({ ...s, p: page - 1 }))}
            >
              上一页
            </button>
            <button
              className={'pager-btn' + (page >= pages ? ' is-dis' : '')}
              type="button"
              disabled={page >= pages}
              onClick={() => setQ((s) => ({ ...s, p: page + 1 }))}
            >
              下一页
            </button>
          </span>
        </div>
      ) : null}

      <p className="hint">
        检验指标趋势在 <a href="#/themes">健康主题 → 检验指标</a>；这里只看「什么时候发生了什么」。
      </p>
        </>
      )}
    </div>
  );
}

function RecordsEmpty({
  q,
  countsAny,
  filtered,
  onNewVisit,
  onNewReport,
  onNewMed,
  onClear,
}: {
  q: RecordsQuery;
  countsAny: boolean;
  filtered: boolean;
  onNewVisit: () => void;
  onNewReport: () => void;
  onNewMed: () => void;
  onClear: () => void;
}) {
  if (countsAny && filtered) {
    return (
      <div className="empty-state">
        <div className="es-icon"><Icon name="search" /></div>
        <p className="es-title">当前筛选下没有记录</p>
        <p className="es-desc">换个关键词，或者把日期范围放宽一点。</p>
        <div className="es-actions" style={{ justifyContent: 'center' }}>
          <button className="btn btn-secondary" type="button" onClick={onClear}>
            清空筛选
          </button>
        </div>
      </div>
    );
  }
  if (q.t === 'visit') {
    return (
      <div className="empty-state">
        <div className="es-icon"><Icon name="file" /></div>
        <p className="es-title">还没记过就诊</p>
        <p className="es-desc">一次门诊只需要日期和一句记录，其余以后可以补。</p>
        <div className="es-actions" style={{ justifyContent: 'center' }}>
          <button className="btn btn-primary" type="button" onClick={onNewVisit}>
            <Icon name="plus" />
            记一次就诊
          </button>
        </div>
      </div>
    );
  }
  if (q.t === 'report') {
    return (
      <div className="empty-state">
        <div className="es-icon"><Icon name="file" /></div>
        <p className="es-title">还没存过报告</p>
        <p className="es-desc">拍一张化验单就能先存下原件，名称和日期之后再补。</p>
        <div className="es-actions" style={{ justifyContent: 'center' }}>
          <button className="btn btn-primary" type="button" onClick={onNewReport}>
            <Icon name="plus" />
            存一份报告
          </button>
        </div>
      </div>
    );
  }
  if (q.t === 'med') {
    return (
      <div className="empty-state">
        <div className="es-icon"><Icon name="pill" /></div>
        <p className="es-title">还没记过用药</p>
        <p className="es-desc">药名和当前状态就能先存一条，剂量和频次可以以后补。</p>
        <div className="es-actions" style={{ justifyContent: 'center' }}>
          <button className="btn btn-primary" type="button" onClick={onNewMed}>
            <Icon name="plus" />
            记一次用药
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="empty-state">
      <div className="es-icon"><Icon name="file" /></div>
      <p className="es-title">还没有任何记录</p>
      <p className="es-desc">看完门诊先记一句，报告可以先存原件。</p>
      <div className="es-actions" style={{ justifyContent: 'center' }}>
        <button className="btn btn-primary" type="button" onClick={onNewVisit}>
          <Icon name="plus" />
          记一次就诊
        </button>
      </div>
    </div>
  );
}
