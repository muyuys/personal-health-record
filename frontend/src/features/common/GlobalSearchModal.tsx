// 全局搜索弹层：跨就诊、报告、用药、健康主题、检验指标实时检索，点击直达。
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../../components/icons';
import { useModal } from '../../components/Modal';
import { useStore } from '../../store/useStore';
import { ARCHIVE } from '../../lib/archive';
import { getActiveProfile } from '../../api/profile';
import { hasUnsavedDraft } from '../../lib/leaveGuard';
import { useReportModal } from '../reports/ReportModal';
import { useMedModal } from '../meds/MedModal';
import { medStatusLabel } from '../records/recordsEvents';
import { labComparator } from '../metrics/labImport';
import { reliableMeasurementTime, uncertainSameDayLabIds } from '../../lib/measurementOrder';
import type { Lab, Medication, Report, Visit } from '../../api/types';
import {
  buildPresetFilters,
  clearSearchHistory,
  DEFAULT_SEARCH_FILTER,
  extractHospitals,
  getSearchHistory,
  hasActiveSearchCondition,
  highlightParts,
  pushSearchHistory,
  runGlobalSearch,
  type SearchFilter,
  type SearchModule,
} from './globalSearchEngine';

interface AIssue {
  id: string;
  name: string;
  head?: string;
  need?: string;
  userNote?: string;
  lastDate?: string;
  evidence?: { type: string; text: string }[];
}

const ISSUES: AIssue[] = (ARCHIVE.issues ?? []) as unknown as AIssue[];

interface Props {
  go: (to: string) => void;
  close: () => void;
  initialKw?: string;
}

const LIMIT_PER_GROUP = 8;
const SEARCH_MARK_KEY = 'healthSearchEntry';
// 关键词只留在内存；history.state 仅记录随机令牌，避免敏感词持久化或跨成员恢复。
const searchMemory = new Map<string, { kw: string; profile: string }>();
const handledPops = new WeakSet<object>();
let activeSearchClose: (() => void) | null = null;

function newSearchToken(): string {
  return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function readHistoryState(): Record<string, unknown> {
  const state = typeof window !== 'undefined' && window.history ? window.history.state : null;
  return state && typeof state === 'object' ? { ...(state as Record<string, unknown>) } : {};
}

function markSearchEntry(token: string): void {
  if (typeof window === 'undefined' || !window.history || typeof window.history.replaceState !== 'function') return;
  try {
    window.history.replaceState({ ...readHistoryState(), [SEARCH_MARK_KEY]: token }, '', window.location.href);
  } catch {
    // 忽略历史状态写入失败
  }
}

function clearSearchMark(token: string): void {
  if (typeof window === 'undefined' || !window.history || typeof window.history.replaceState !== 'function') return;
  const state = readHistoryState();
  if (state[SEARCH_MARK_KEY] !== token) return;
  delete state[SEARCH_MARK_KEY];
  try {
    window.history.replaceState(Object.keys(state).length ? state : null, '', window.location.href);
  } catch {
    // 忽略历史状态写入失败
  }
}

function readSearchMark(): string {
  const token = readHistoryState()[SEARCH_MARK_KEY];
  return typeof token === 'string' ? token : '';
}

function searchLabValue(l: Lab): string {
  if (typeof l.value === 'number' && Number.isFinite(l.value)) {
    return (labComparator(l) || '') + String(Number(l.value.toPrecision(10)));
  }
  return l.qualitative || '—';
}

export function GlobalSearchModal({ go, close, initialKw }: Props) {
  const { data, reload } = useStore();
  const openReport = useReportModal();
  const openMed = useMedModal();
  const [kw, setKw] = useState(initialKw || '');
  const [filter, setFilter] = useState<SearchFilter>(() => ({ ...DEFAULT_SEARCH_FILTER, keyword: initialKw || '' }));
  const [history, setHistory] = useState<string[]>(() => getSearchHistory(getActiveProfile()));
  const inputRef = useRef<HTMLInputElement>(null);
  const tokenRef = useRef('');
  if (!tokenRef.current) tokenRef.current = newSearchToken();
  const kwRef = useRef(kw);
  kwRef.current = kw;
  const keepEntryRef = useRef(false);

  const hospitals = useMemo(() => extractHospitals(data), [data]);
  const presets = useMemo(() => buildPresetFilters(), []);

  const updateFilter = (patch: Partial<SearchFilter>) => {
    setFilter((prev) => {
      const next = { ...prev, ...patch };
      if (patch.keyword !== undefined) {
        setKw(patch.keyword);
        kwRef.current = patch.keyword;
        searchMemory.set(tokenRef.current, { kw: patch.keyword, profile: getActiveProfile() });
        markSearchEntry(tokenRef.current);
      }
      return next;
    });
  };

  const recordHistory = (text: string) => {
    if (text.trim()) setHistory(pushSearchHistory(getActiveProfile(), text));
  };

  const renderHighlight = (text: string) => {
    if (!filter.keyword.trim()) return text;
    return highlightParts(text, filter.keyword).map((part, idx) =>
      part.hit ? <mark key={idx} style={{ background: '#fef08a', padding: '0 2px', borderRadius: 2 }}>{part.text}</mark> : <span key={idx}>{part.text}</span>,
    );
  };

  useEffect(() => {
    const token = tokenRef.current;
    activeSearchClose = close;
    searchMemory.set(token, { kw: kwRef.current, profile: getActiveProfile() });
    markSearchEntry(token);
    return () => {
      if (activeSearchClose === close) activeSearchClose = null;
      if (keepEntryRef.current) return;
      searchMemory.delete(token);
      clearSearchMark(token);
    };
  }, [close]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const reportById = useMemo(
    () => new Map((data?.reports ?? []).map((r) => [r.id, r])),
    [data],
  );

  const activeFilter = useMemo(() => ({ ...filter, keyword: kw }), [filter, kw]);
  const hasCondition = hasActiveSearchCondition(activeFilter);
  const results = useMemo(() => runGlobalSearch(data, ISSUES, activeFilter), [data, activeFilter]);

  const uncertainLabIds = useMemo(() => uncertainSameDayLabIds(data?.labs ?? []), [data]);

  const total = results.total;

  const leavesPage = (target: string) =>
    typeof location === 'undefined' || (location.hash || '') !== '#/' + target;

  const openVisitItem = (v: Visit) => {
    const target = 'visit/' + v.id;
    keepEntryRef.current = leavesPage(target);
    close();
    go(target);
  };

  const openReportItem = (r: Report) => {
    openReport({
      mode: 'view',
      report: r,
      onSaved: () => void reload(),
      onDeleted: () => void reload(),
      goMetric: (name) => {
        close();
        go(name ? `metrics?key=${encodeURIComponent(name)}` : 'metrics');
      },
    });
  };

  const openMedItem = (m: Medication) => {
    openMed({
      mode: 'view',
      med: m,
      onSaved: () => void reload(),
      onDeleted: () => void reload(),
    });
  };

  const openThemeItem = (issue: AIssue) => {
    const target = 'theme/' + issue.id;
    keepEntryRef.current = leavesPage(target);
    close();
    go(target);
  };

  const openLabItem = (l: Lab) => {
    const params = new URLSearchParams();
    const name = String(l.stdName || l.name || '').trim();
    if (name) params.set('name', name);
    const unit = String(l.unit || '').trim();
    if (unit) params.set('unit', unit);
    const qs = params.toString();
    const target = qs ? `labs-all?${qs}` : 'labs-all';
    keepEntryRef.current = leavesPage(target);
    close();
    go(target);
  };

  return (
    <>
      <div className="modal-head">
        <div>
          <h2>搜索档案</h2>
          <p>检索就诊、报告、用药、健康主题与检验指标（快捷键 /）</p>
        </div>
        <button className="modal-close" type="button" aria-label="关闭" onClick={close}>
          <Icon name="close" />
        </button>
      </div>

      <div className="field" style={{ marginBottom: 'var(--sp-3)' }}>
        <input
          ref={inputRef}
          type="search"
          value={kw}
          placeholder="输入医院、诊断、药名、报告名、主题或检验指标…"
          autoComplete="off"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && kw.trim()) recordHistory(kw);
          }}
          onChange={(e) => {
            const v = e.target.value;
            setKw(v);
            kwRef.current = v;
            searchMemory.set(tokenRef.current, { kw: v, profile: getActiveProfile() });
            markSearchEntry(tokenRef.current);
          }}
        />
      </div>

      {/* 组合筛选栏 */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 'var(--sp-3)', alignItems: 'center', fontSize: 12 }}>
        <select
          aria-label="筛选模块"
          value={filter.module}
          onChange={(e) => updateFilter({ module: e.target.value as SearchModule })}
          style={{ padding: '4px 8px' }}
        >
          <option value="all">全部模块</option>
          <option value="visits">就诊</option>
          <option value="reports">报告</option>
          <option value="labs">检验指标</option>
          <option value="meds">用药</option>
          <option value="themes">健康主题</option>
        </select>
        {hospitals.length > 0 ? (
          <select
            aria-label="筛选医院"
            value={filter.hospital}
            onChange={(e) => updateFilter({ hospital: e.target.value })}
            style={{ padding: '4px 8px', maxWidth: 160 }}
          >
            <option value="">全部医院</option>
            {hospitals.map((h) => <option key={h} value={h}>{h}</option>)}
          </select>
        ) : null}
        <input type="date" aria-label="开始日期" value={filter.dateFrom} onChange={(e) => updateFilter({ dateFrom: e.target.value })} style={{ padding: '3px 6px' }} />
        <span>至</span>
        <input type="date" aria-label="结束日期" value={filter.dateTo} onChange={(e) => updateFilter({ dateTo: e.target.value })} style={{ padding: '3px 6px' }} />
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
          <input type="checkbox" checked={filter.abnormalOnly} onChange={(e) => updateFilter({ abnormalOnly: e.target.checked })} />
          仅异常检验
        </label>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
          <input type="checkbox" checked={filter.unlinkedReportsOnly} onChange={(e) => updateFilter({ unlinkedReportsOnly: e.target.checked })} />
          未关联就诊报告
        </label>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
          <input type="checkbox" checked={filter.activeMedsOnly} onChange={(e) => updateFilter({ activeMedsOnly: e.target.checked })} />
          仅当前在服
        </label>
        <select
          aria-label="排序方式"
          value={filter.sort}
          onChange={(e) => updateFilter({ sort: e.target.value as 'date_desc' | 'date_asc' })}
          style={{ padding: '4px 8px' }}
        >
          <option value="date_desc">最新优先</option>
          <option value="date_asc">最早优先</option>
        </select>
        {hasCondition ? (
          <button
            type="button"
            className="btn btn-secondary btn-mini"
            onClick={() => {
              setFilter({ ...DEFAULT_SEARCH_FILTER });
              setKw('');
              kwRef.current = '';
            }}
          >
            重置
          </button>
        ) : null}
      </div>

      {/* 常用组合快捷查询 */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 'var(--sp-3)', alignItems: 'center' }}>
        <span className="hint" style={{ fontSize: 12 }}>快捷检索：</span>
        {presets.map((p) => (
          <button
            key={p.label}
            type="button"
            className="chip chip-sm"
            style={{ cursor: 'pointer', border: '1px solid var(--border)' }}
            onClick={() => updateFilter({ ...DEFAULT_SEARCH_FILTER, ...p.patch })}
          >
            {p.label}
          </button>
        ))}
        {history.length > 0 ? (
          <>
            <span className="hint" style={{ fontSize: 12, marginLeft: 6 }}>最近搜索：</span>
            {history.slice(0, 4).map((h) => (
              <button
                key={h}
                type="button"
                className="chip chip-sm"
                style={{ cursor: 'pointer' }}
                onClick={() => updateFilter({ keyword: h })}
              >
                {h}
              </button>
            ))}
            <button
              type="button"
              className="btn btn-secondary btn-mini"
              style={{ fontSize: 11, padding: '2px 6px' }}
              onClick={() => { clearSearchHistory(getActiveProfile()); setHistory([]); }}
            >
              清空
            </button>
          </>
        ) : null}
      </div>

      <div style={{ maxHeight: 'min(52vh, 430px)', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 'var(--sp-4)' }}>
        {!hasCondition ? (
          <div style={{ padding: 'var(--sp-4) 0' }}>
            <p className="hint" style={{ textAlign: 'center' }}>
              输入关键词或选择上方条件即可跨模块组合检索本机档案
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--sp-2)', justifyContent: 'center', marginTop: 'var(--sp-3)' }}>
              <span className="chip chip-sm">就诊 {data?.visits.length ?? 0}</span>
              <span className="chip chip-sm">报告 {data?.reports.length ?? 0}</span>
              <span className="chip chip-sm">用药 {data?.medications.length ?? 0}</span>
              <span className="chip chip-sm">主题 {ISSUES.length}</span>
              <span className="chip chip-sm">检验 {data?.labs.length ?? 0}</span>
            </div>
          </div>
        ) : total === 0 ? (
          <div className="empty-state" style={{ padding: 'var(--sp-5) var(--sp-3)' }}>
            <div className="es-icon"><Icon name="search" /></div>
            <p className="es-title">没有找到符合当前条件的档案记录</p>
            <p className="es-desc">试试放宽日期或医院筛选，或换用更短的关键词。</p>
          </div>
        ) : (
          <>
            {kw.trim() ? (
              <p className="hint" style={{ margin: 0, fontSize: 12 }}>
                共找到 <b>{total}</b> 条匹配「{renderHighlight(kw.trim())}」的记录（按{filter.sort === 'date_asc' ? '最早优先' : '最新优先'}排序）
              </p>
            ) : (
              <p className="hint" style={{ margin: 0, fontSize: 12 }}>
                共筛选出 <b>{total}</b> 条记录
              </p>
            )}
            {results.visits.length > 0 && (
              <section>
                <div className="section-head" style={{ marginTop: 0, marginBottom: 'var(--sp-2)' }}>
                  <h3>就诊记录</h3>
                  <span className="hint">{results.visits.length} 条</span>
                </div>
                <div className="card" style={{ padding: 'var(--sp-1) var(--sp-3)' }}>
                  {results.visits.slice(0, LIMIT_PER_GROUP).map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      className="row"
                      style={{ width: '100%', textAlign: 'left', background: 'transparent', border: 0, cursor: 'pointer' }}
                      onClick={() => openVisitItem(v)}
                    >
                      <div className="row-main">
                        <p className="row-title">
                          {[v.department, v.hospital].filter(Boolean).join(' · ') || v.visitType || '就诊记录'}
                        </p>
                        <p className="row-sub">
                          {[v.date || '日期未确认', v.diagnosis || v.summary || v.chief].filter(Boolean).join(' · ')}
                        </p>
                      </div>
                      <span className="chip chip-sm">{v.visitType || '就诊'}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {results.reports.length > 0 && (
              <section>
                <div className="section-head" style={{ marginTop: 0, marginBottom: 'var(--sp-2)' }}>
                  <h3>检查报告</h3>
                  <span className="hint">{results.reports.length} 份</span>
                </div>
                <div className="card" style={{ padding: 'var(--sp-1) var(--sp-3)' }}>
                  {results.reports.slice(0, LIMIT_PER_GROUP).map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      className="row"
                      style={{ width: '100%', textAlign: 'left', background: 'transparent', border: 0, cursor: 'pointer' }}
                      onClick={() => openReportItem(r)}
                    >
                      <div className="row-main">
                        <p className="row-title">{r.title || '未命名报告'}</p>
                        <p className="row-sub">
                          {[r.date || '日期未确认', r.hospital, r.panel].filter(Boolean).join(' · ')}
                        </p>
                      </div>
                      <span className="chip chip-sm">报告</span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {results.meds.length > 0 && (
              <section>
                <div className="section-head" style={{ marginTop: 0, marginBottom: 'var(--sp-2)' }}>
                  <h3>用药记录</h3>
                  <span className="hint">{results.meds.length} 条</span>
                </div>
                <div className="card" style={{ padding: 'var(--sp-1) var(--sp-3)' }}>
                  {results.meds.slice(0, LIMIT_PER_GROUP).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      className="row"
                      style={{ width: '100%', textAlign: 'left', background: 'transparent', border: 0, cursor: 'pointer' }}
                      onClick={() => openMedItem(m)}
                    >
                      <div className="row-main">
                        <p className="row-title">{m.name}</p>
                        <p className="row-sub">
                          {[m.dose, m.frequency, m.route, m.purpose].filter(Boolean).join(' · ') || '剂量与频次未记录'}
                        </p>
                      </div>
                      <span className="chip chip-sm">{medStatusLabel(m.status) || '用药'}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {results.themes.length > 0 && (
              <section>
                <div className="section-head" style={{ marginTop: 0, marginBottom: 'var(--sp-2)' }}>
                  <h3>健康主题</h3>
                  <span className="hint">{results.themes.length} 个</span>
                </div>
                <div className="card" style={{ padding: 'var(--sp-1) var(--sp-3)' }}>
                  {results.themes.slice(0, LIMIT_PER_GROUP).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className="row"
                      style={{ width: '100%', textAlign: 'left', background: 'transparent', border: 0, cursor: 'pointer' }}
                      onClick={() => openThemeItem(t)}
                    >
                      <div className="row-main">
                        <p className="row-title">{t.name}</p>
                        <p className="row-sub">{t.head || t.need || t.lastDate || '健康主题'}</p>
                      </div>
                      <span className="chip chip-sm">主题</span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {results.labs.length > 0 && (
              <section>
                <div className="section-head" style={{ marginTop: 0, marginBottom: 'var(--sp-2)' }}>
                  <h3>检验指标</h3>
                  <span className="hint">{results.labs.length} 条</span>
                </div>
                <div className="card" style={{ padding: 'var(--sp-1) var(--sp-3)' }}>
                  {results.labs.map((l) => {
                    const time = reliableMeasurementTime(l, 'labs');
                    const uncertain = uncertainLabIds.has(l.id);
                    const rep = l.reportId ? reportById.get(l.reportId) : undefined;
                    const source =
                      [rep?.title, rep?.hospital || l.source].filter(Boolean).join(' · ') ||
                      '手动录入 / 未关联报告';
                    return (
                      <button
                        key={l.id}
                        type="button"
                        className="row"
                        style={{ width: '100%', textAlign: 'left', background: 'transparent', border: 0, cursor: 'pointer' }}
                        onClick={() => openLabItem(l)}
                      >
                        <div className="row-main">
                          <p className="row-title">{l.stdName || l.name}</p>
                          <p className="row-sub">
                            {[
                              l.date ? `${l.date}${time ? ' ' + time : ''}` : '日期未确认',
                              `${searchLabValue(l)}${l.unit ? ' ' + l.unit : ''}`,
                              l.stdCategory || l.category,
                              source,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                          {uncertain && (
                            <p className="row-sub" style={{ color: '#B4553F' }}>
                              当日多条 · 先后未确定
                            </p>
                          )}
                        </div>
                        <span className="chip chip-sm">检验</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}
          </>
        )}
      </div>

      <div className="form-actions" style={{ marginTop: 'var(--sp-4)', justifyContent: 'flex-end' }}>
        <button className="btn btn-secondary" type="button" onClick={close}>
          关闭
        </button>
      </div>
    </>
  );
}

export function useGlobalSearchModal(go: (to: string) => void) {
  const { openModal, closeModal } = useModal();
  const openRef = useRef<(initialKw?: string) => void>(() => {});
  openRef.current = (initialKw = '') => {
    openModal(<GlobalSearchModal go={go} close={closeModal} initialKw={initialKw} />, 'wide');
  };
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPop = (e: PopStateEvent) => {
      if (handledPops.has(e)) return;
      handledPops.add(e);
      // 草稿保护优先，不介入路由守卫的确认流程
      if (hasUnsavedDraft()) return;
      const token = readSearchMark();
      const entry = token ? searchMemory.get(token) : undefined;
      if (token && entry && entry.profile === getActiveProfile()) {
        searchMemory.delete(token);
        openRef.current(entry.kw);
        return;
      }
      if (token) {
        searchMemory.delete(token);
        clearSearchMark(token);
      }
      if (activeSearchClose) activeSearchClose();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  return () => openRef.current('');
}
