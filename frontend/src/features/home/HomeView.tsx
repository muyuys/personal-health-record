// 首页：复刻旧前端 renderHome（js/app.views.records.js:325）。
// 结构：危急过敏横幅 → 快捷记录与入口 → 接下来要做（todo 行）→ 最近记录（RecCard 紧凑）。
import { useEffect, useRef } from 'react';
import { useHead } from '../../components/head';
import { Icon } from '../../components/icons';
import { useArchiveIdentity } from '../../components/ArchiveIdentity';
import { useStore } from '../../store/useStore';
import { showWriteError } from '../../lib/writeFeedback';
import { RecCard } from '../records/RecCard';
import { homeRecent, isISODate, type RecEvent } from '../records/recordsEvents';
import { TodoRow } from '../common/TodoRow';
import { useRecordPickerModal } from '../common/RecordPickerModal';
import { useGlobalSearchModal } from '../common/GlobalSearchModal';
import { useReportModal } from '../reports/ReportModal';
import { useMedModal } from '../meds/MedModal';
import { useImportModal } from '../metrics/ImportModal';
import { nextUpTodos, overdueCount } from '../../lib/todos';
import { api } from '../../api/client';
import type { Allergy } from '../../api/types';
import { FocusSection } from './FocusSection';
import { orderByQuickPreference, parseHomePreferences, type HomeSectionId } from './FocusModel';
import './Home.css';

const QUICK_KEYS = {
  visit: ['visit', 'new-visit', '就诊', '记一次就诊'],
  report: ['report', 'new-report', '报告', '存一份报告'],
  daily: ['daily', 'daily-data', '日常', '日常数据', '记日常数据'],
  metrics: ['metrics', '指标', '查指标', '指标趋势'],
  import: ['import', 'labs-import', '录入检验', '补录检验'],
  themes: ['themes', '主题', '健康主题'],
} as const;

export function HomeView({ go }: { go: (to: string) => void }) {
  const { setHead } = useHead();
  const { data, loading, error, reload } = useStore();
  const archiveIdentity = useArchiveIdentity();
  const openReport = useReportModal();
  const openMed = useMedModal();
  const importModal = useImportModal();
  const openRecordPicker = useRecordPickerModal(go, () => void reload());
  const openSearch = useGlobalSearchModal(go);

  const searchRef = useRef(openSearch);
  const pickerRef = useRef(openRecordPicker);
  searchRef.current = openSearch;
  pickerRef.current = openRecordPicker;

  const lastDate = data
    ? [
        data.visits,
        data.reports,
        data.labs,
        data.vitals,
        data.symptoms,
        data.sleepLogs,
        data.weights,
        data.medications,
      ]
        .flat()
        .map((x: any) => x?.date || x?.startDate)
        .filter(isISODate)
        .sort()
        .pop() || null
    : null;

  useEffect(() => {
    setHead({
      eyebrow: `当前档案 · ${archiveIdentity.label}`,
      title: '健康档案',
      sub: lastDate
        ? '按日期整理就诊、报告、检验和日常记录，随时可以补记'
        : '从第一次记录开始，随时可以补记',
      actions: (
        <>
          <button
            className="icon-btn"
            type="button"
            aria-label="搜索档案"
            title="搜索档案（/）"
            onClick={() => searchRef.current()}
          >
            <Icon name="search" />
          </button>
          <button
            className="btn btn-primary only-desktop"
            type="button"
            onClick={() => pickerRef.current()}
          >
            <Icon name="plus" />
            记一笔
          </button>
        </>
      ),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastDate, archiveIdentity.label]);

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

  const critical: Allergy[] = data.allergies.filter((a) => a.severity === 'critical');
  const tasks = nextUpTodos(data, 3);
  const recent = homeRecent(data, 3);
  const overdue = overdueCount(data);
  // 当前成员偏好 data.organizer?.preferences（Snapshot.organizer 由其他组补充）
  const organizer = (data as { organizer?: Record<string, unknown> }).organizer;
  const preferences = parseHomePreferences(organizer?.preferences);

  const toggleTodo = async (id: string) => {
    const done = { ...data.done, [id]: !data.done[id] };
    try {
      await api.putState({ weights: data.weights, done }, data.snapshotVersion);
      await reload();
    } catch (error) {
      showWriteError(error);
    }
  };

  const openEvent = (ev: RecEvent) => {
    if (ev.kind === 'report') {
      const rep = data.reports.find((r) => r.id === ev.id) || null;
      if (rep) {
        openReport({
          mode: 'view',
          report: rep,
          onSaved: () => void reload(),
          onDeleted: () => void reload(),
          goMetric: (name) => go(name ? `metrics?key=${encodeURIComponent(name)}` : 'metrics'),
        });
      }
      return;
    }
    if (ev.kind === 'med') {
      const med = data.medications.find((m) => m.id === ev.id) || null;
      if (med) {
        openMed({
          mode: 'view',
          med,
          onSaved: () => void reload(),
          onDeleted: () => void reload(),
        });
      }
      return;
    }
    if (ev.kind === 'visit') {
      go('visit/' + ev.id);
      return;
    }
    if (ev.kind === 'lab') {
      go('labs-all');
      return;
    }
    if (ev.href) {
      const target = ev.href.replace(/^#\//, '');
      go(target);
    }
  };

  const quickCards = orderByQuickPreference(
    [
      {
        id: 'visit',
        keys: QUICK_KEYS.visit,
        node: (
          <button key="visit" className="quick-card quick-card--accent" type="button" onClick={() => go('new-visit')}>
            <span className="qc-icon"><Icon name="plus" /></span>
            <span className="qc-body">
              <span className="qc-title">记一次就诊</span>
              <span className="qc-desc">日期 + 一段记录</span>
            </span>
          </button>
        ),
      },
      {
        id: 'report',
        keys: QUICK_KEYS.report,
        node: (
          <button
            key="report"
            className="quick-card"
            type="button"
            onClick={() => openReport({ mode: 'edit', onSaved: () => void reload() })}
          >
            <span className="qc-icon"><Icon name="file" /></span>
            <span className="qc-body">
              <span className="qc-title">存一份报告</span>
              <span className="qc-desc">原件或提取检验</span>
            </span>
          </button>
        ),
      },
      {
        id: 'daily',
        keys: QUICK_KEYS.daily,
        node: (
          <button key="daily" className="quick-card" type="button" onClick={() => go('daily')}>
            <span className="qc-icon"><Icon name="pulse" /></span>
            <span className="qc-body">
              <span className="qc-title">记日常数据</span>
              <span className="qc-desc">体重、血压、症状、睡眠</span>
            </span>
          </button>
        ),
      },
    ],
    preferences.quick,
    (item) => [item.id, ...(item.keys as readonly string[])],
  ).map((item) => item.node);

  const quickEntries = orderByQuickPreference(
    [
      {
        id: 'metrics',
        keys: QUICK_KEYS.metrics,
        node: (
          <button key="metrics" className="home-entry" type="button" onClick={() => go('metrics')}>
            <span className="home-entry-icon"><Icon name="trend" /></span>
            <span className="home-entry-body">
              <span className="home-entry-title">查指标</span>
              <span className="home-entry-desc">检验与趋势</span>
            </span>
          </button>
        ),
      },
      {
        id: 'import',
        keys: QUICK_KEYS.import,
        node: (
          <button key="import" className="home-entry" type="button" onClick={() => importModal({ mode: 'text' })}>
            <span className="home-entry-icon"><Icon name="plus" /></span>
            <span className="home-entry-body">
              <span className="home-entry-title">录入检验</span>
              <span className="home-entry-desc">补录检验结果</span>
            </span>
          </button>
        ),
      },
      {
        id: 'themes',
        keys: QUICK_KEYS.themes,
        node: (
          <button key="themes" className="home-entry only-desktop" type="button" onClick={() => go('themes')}>
            <span className="home-entry-icon"><Icon name="check" /></span>
            <span className="home-entry-body">
              <span className="home-entry-title">健康主题</span>
              <span className="home-entry-desc">按主题查看</span>
            </span>
          </button>
        ),
      },
    ],
    preferences.quick,
    (item) => [item.id, ...(item.keys as readonly string[])],
  ).map((item) => item.node);

  const renderSection = (id: HomeSectionId) => {
    if (id === 'tasks') {
      return (
        <section key="tasks" className="home-next" aria-labelledby="home-next-title">
          <div className="section-head home-sec-head">
            <div className="home-sec-title">
              <h2 id="home-next-title">接下来要做</h2>
              {overdue > 0 && (
                <p className="home-sec-sub is-overdue">有 {overdue} 项已过期</p>
              )}
            </div>
            <button className="btn-plain" type="button" onClick={() => go('todos')}>
              查看全部 →
            </button>
          </div>
          <div className="card home-next-card">
            {tasks.length > 0 ? (
              tasks.map((t) => (
                <TodoRow key={t.id} todo={t} done={!!data.done[t.id]} onToggle={toggleTodo} />
              ))
            ) : (
              <div className="home-next-empty">
                <Icon name="todo" className="home-next-empty-icon" />
                <p>目前没有待处理的事项。新增复诊安排后，会优先显示在这里。</p>
              </div>
            )}
          </div>
        </section>
      );
    }

    if (id === 'focus') {
      return (
        <FocusSection
          key="focus"
          focusNames={preferences.focus}
          labs={data.labs}
          reports={data.reports}
          onOpenMetric={(name) => go(`metrics?key=${encodeURIComponent(name)}`)}
          onOpenSettings={() => go('settings')}
        />
      );
    }

    return (
      <section key="recent" className="home-recent" aria-labelledby="home-recent-title">
        <div className="section-head home-sec-head">
          <div className="home-sec-title">
            <h2 id="home-recent-title">最近记录</h2>
            <p className="home-last-date">
              <span>最近有记录</span>
              {lastDate ? (
                <time dateTime={lastDate}>{lastDate}</time>
              ) : (
                <span className="home-last-date-none">暂无日期</span>
              )}
            </p>
          </div>
          <button className="btn-plain" type="button" onClick={() => go('records')}>
            查看全部 →
          </button>
        </div>
        {recent.length ? (
          <div className="home-recent-list">
            {recent.map((e) => (
              <RecCard key={e.kind + ':' + (e.id || e.date + e.title)} ev={e} onOpen={openEvent} compact />
            ))}
          </div>
        ) : (
          <div className="empty-state home-empty">
            <div className="es-icon"><Icon name="file" /></div>
            <p className="es-title">还没有记录</p>
            <p className="es-desc">从上方「记一次就诊」或「存一份报告」开始。</p>
            <div className="es-actions">
              <button className="btn btn-secondary" type="button" onClick={() => importModal({ mode: 'text' })}>
                <Icon name="plus" />
                录入检验
              </button>
            </div>
          </div>
        )}
      </section>
    );
  };

  return (
    <div className="stack home-layout">
      {critical.length > 0 && (
        <section className="allergy-alert">
          <Icon name="info" />
          <div>
            <b>危急过敏 · 就诊、用药前请告知医生</b>
            <p>
              {critical
                .map(
                  (a) =>
                    `${a.name}（${a.category || '未分类'}${a.reaction ? '：' + a.reaction : ''}）`,
                )
                .join('；')}
            </p>
            <button className="band-link" type="button" onClick={() => go('me')}>
              查看过敏信息 →
            </button>
          </div>
        </section>
      )}

      <section className="home-actions" aria-label="快捷记录与入口">
        <div className="grid-quick home-shortcuts" aria-label="快捷记录">
          {quickCards}
        </div>
        <div className="home-entry-bar" aria-label="更多入口">
          {quickEntries}
        </div>
      </section>

      {preferences.sections.map(renderSection)}
    </div>
  );
}
