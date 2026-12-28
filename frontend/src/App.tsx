import { Component, Suspense, lazy, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { HeadProvider } from './components/head';
import { ModalProvider } from './components/Modal';
import { Shell } from './components/Shell';
import { useRoute } from './store/useRoute';
import { useGlobalSearchModal } from './features/common/GlobalSearchModal';
import { StubView } from './features/common/StubView';
import type { Visit } from './api/types';
import { getCapabilities, getRuntimeStatus, loadRuntime, RuntimeError, setRuntimeStatus, subscribeRuntime } from './api/runtime';
import { loadActiveProfile } from './api/profile';
import { reloadSnapshot } from './store/useStore';
import { clearSnapshotConflict, hasSnapshotConflict, subscribeSnapshotConflict } from './api/snapshotConflict';

// 各路由视图按需加载，降低首屏包体积；模块只包装一次，切页后可复用已加载结果。
const HomeView = lazy(() => import('./features/home/HomeView').then((m) => ({ default: m.HomeView })));
const RecordsView = lazy(() => import('./features/records/RecordsView').then((m) => ({ default: m.RecordsView })));
const VisitDetail = lazy(() => import('./features/visits/VisitDetail').then((m) => ({ default: m.VisitDetail })));
const VisitComposer = lazy(() => import('./features/visits/VisitComposer').then((m) => ({ default: m.VisitComposer })));
const DailyView = lazy(() => import('./features/daily/DailyView').then((m) => ({ default: m.DailyView })));
const MetricsView = lazy(() => import('./features/metrics/MetricsView').then((m) => ({ default: m.MetricsView })));
const LabsAllView = lazy(() => import('./features/metrics/LabsAllView').then((m) => ({ default: m.LabsAllView })));
const LabsUnmappedView = lazy(() => import('./features/metrics/LabsUnmappedView').then((m) => ({ default: m.LabsUnmappedView })));
const LabsView = lazy(() => import('./features/metrics/LabsView').then((m) => ({ default: m.LabsView })));
const ThemesView = lazy(() => import('./features/themes/ThemesView').then((m) => ({ default: m.ThemesView })));
const TodosView = lazy(() => import('./features/todos/TodosView').then((m) => ({ default: m.TodosView })));
const SummaryView = lazy(() => import('./features/summary/SummaryView').then((m) => ({ default: m.SummaryView })));
const MeView = lazy(() => import('./features/me/MeView').then((m) => ({ default: m.MeView })));
const SettingsView = lazy(() => import('./features/settings/SettingsView').then((m) => ({ default: m.SettingsView })));
const AssistantView = lazy(() => import('./features/assistant/AssistantView').then((m) => ({ default: m.AssistantView })));
const MembersView = lazy(() => import('./features/members/MembersView').then((m) => ({ default: m.MembersView })));

function ViewLoading() {
  return (
    <section className="card" role="status" aria-live="polite">
      <p className="page-sub">正在加载页面…</p>
    </section>
  );
}

interface ViewErrorBoundaryProps {
  resetKey: string;
  children: ReactNode;
}

// 懒加载失败（网络中断或发布后旧分包失效）时给出可恢复提示，切换路由后自动复位。
class ViewErrorBoundary extends Component<ViewErrorBoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate(prevProps: ViewErrorBoundaryProps) {
    if (this.state.failed && this.props.resetKey !== prevProps.resetKey) {
      this.setState({ failed: false });
    }
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <section className="card" role="alert">
        <p>页面加载失败，可能是网络中断或版本已更新。请重新加载页面。</p>
        <button className="btn btn-primary" type="button" onClick={() => window.location.reload()}>重新加载</button>
      </section>
    );
  }
}

let connecting = false;

async function connect() {
  if (connecting) return;
  connecting = true;
  setRuntimeStatus('checking');
  const probe = new AbortController();
  const timeout = window.setTimeout(() => {
    probe.abort();
    if (getRuntimeStatus() === 'checking') setRuntimeStatus('unreachable');
  }, 8000);
  try {
    await loadRuntime(probe.signal);
    loadActiveProfile();
    if (!await reloadSnapshot()) {
      if (getRuntimeStatus() === 'checking') setRuntimeStatus('unreachable');
      return;
    }
    clearSnapshotConflict();
    setRuntimeStatus('connected');
  } catch (error) {
    setRuntimeStatus(error instanceof RuntimeError ? error.reason : 'unreachable');
  } finally {
    window.clearTimeout(timeout);
    connecting = false;
  }
}

const connectionCopy = {
  checking: ['正在检查档案连接', '正在确认档案服务和当前成员的访问权限。'],
  unconfigured: ['尚未连接健康档案', '请在服务端配置外部档案目录与数据库，启动或重启服务后重新连接。'],
  unauthorized: ['无法访问健康档案', '请在部署平台登录并确认具有当前档案的访问权限，然后重试。'],
  unreachable: ['暂时无法连接档案服务', '请检查服务是否已启动、外部档案是否可用，然后重试。'],
};

function SnapshotConflictNotice({ inModal }: { inModal: boolean }) {
  const conflicted = useSyncExternalStore(subscribeSnapshotConflict, hasSnapshotConflict);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [refreshed, setRefreshed] = useState(false);
  const readLatest = async () => {
    setLoading(true);
    setFailed(false);
    const latest = await reloadSnapshot({ preserveOnError: true });
    setLoading(false);
    if (!latest) { setFailed(true); return; }
    setRefreshed(true);
    clearSnapshotConflict();
  };
  if (!conflicted && !refreshed) return null;
  return (
    <aside className="card" style={inModal
      ? { margin: '12px 0' }
      : { position: 'fixed', right: 16, bottom: 16, width: 'min(420px, calc(100vw - 32px))', zIndex: 10000 }}>
      {conflicted ? (
        <>
          <p role="alert">档案已在别处更新。当前输入已保留，请先读取最新档案，再核对并保存。</p>
          {failed && <p role="alert">暂时无法读取，当前输入仍可查看。</p>}
          <button className="btn btn-primary" type="button" disabled={loading} onClick={() => void readLatest()}>
            {loading ? '读取中…' : '读取最新档案'}
          </button>
        </>
      ) : (
        <>
          <p role="status">已读取最新档案。请核对当前表单和最新记录，再决定是否保存。</p>
          <button className="btn" type="button" onClick={() => setRefreshed(false)}>知道了</button>
        </>
      )}
    </aside>
  );
}

function Views() {
  const { route, go } = useRoute();
  const [editing, setEditing] = useState<Visit | undefined>(undefined);
  const openSearch = useGlobalSearchModal(go);
  const searchRef = useRef(openSearch);
  searchRef.current = openSearch;

  // 离开编辑路由后清掉编辑目标，避免之后从历史返回 new-visit 时误带旧记录
  useEffect(() => {
    if (route.name !== 'new-visit') setEditing(undefined);
  }, [route.name]);

  // 全局 `/` 快捷键唤起全局搜索弹层（输入框内与弹层已打开时除外）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('.modal-root')) return;
      e.preventDefault();
      searchRef.current();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  const openVisit = (id: string, back?: string) => {
    go(back ? `visit/${id}?back=${encodeURIComponent(back)}` : `visit/${id}`);
  };

  const render = () => {
    switch (route.name) {
      case 'home':
        return <HomeView go={go} />;
      case 'records':
        return (
          <RecordsView
            go={go}
            routeQuery={route.query}
            onOpenVisit={openVisit}
            onNewVisit={() => {
              setEditing(undefined);
              go('new-visit');
            }}
          />
        );
      case 'visit':
        return (
          <VisitDetail
            id={route.param!}
            go={go}
            back={route.query.back}
            onBack={() => go(route.query.back ? route.query.back.replace(/^#\//, '') : 'records')}
            onEdit={(v) => {
              setEditing(v);
              go('new-visit');
            }}
          />
        );
      case 'new-visit':
        return (
          <VisitComposer
            edit={editing}
            onCancel={() => {
              setEditing(undefined);
              go('records');
            }}
            onSaved={(id) => {
              setEditing(undefined);
              go('visit/' + id);
            }}
          />
        );
      case 'metrics':
        return <MetricsView go={go} initialKey={route.query.key} />;
      case 'labs':
        return <LabsView go={go} />;
      case 'labs-all':
        return <LabsAllView go={go} />;
      case 'labs-unmapped':
        return <LabsUnmappedView go={go} />;
      case 'daily':
        return <DailyView />;
      case 'themes':
        return <ThemesView go={go} />;
      case 'theme':
        return <ThemesView go={go} initialId={route.param || route.query.id} />;
      case 'todos':
        return <TodosView go={go} />;
      case 'summary':
        return <SummaryView go={go} presetVisit={route.query.visit} />;
      case 'meds':
        return (
          <RecordsView
            go={go}
            initialType="med"
            routeQuery={route.query}
            onOpenVisit={openVisit}
            onNewVisit={() => {
              setEditing(undefined);
              go('new-visit');
            }}
          />
        );
      case 'reports':
        return (
          <RecordsView
            go={go}
            initialType="report"
            routeQuery={route.query}
            onOpenVisit={openVisit}
            onNewVisit={() => {
              setEditing(undefined);
              go('new-visit');
            }}
          />
        );
      case 'new-report':
        return (
          <RecordsView
            go={go}
            initialAction="new-report"
            routeQuery={route.query}
            onOpenVisit={openVisit}
            onNewVisit={() => {
              setEditing(undefined);
              go('new-visit');
            }}
          />
        );
      case 'assistant':
        return getCapabilities().ai
          ? <AssistantView go={go} />
          : <StubView title="AI 问答" note="当前部署未启用 AI 问答。" />;
      case 'settings':
        return <SettingsView go={go} />;
      case 'members':
        return <MembersView go={go} />;
      case 'about':
        // 老版「关于」只是设置里的一个 section，这里直接落到设置的关于面板
        return <SettingsView go={go} initialSection="about" />;
      case 'me':
        return <MeView go={go} />;
      default:
        return <HomeView go={go} />;
    }
  };

  return (
    <Shell route={route} go={go}>
      <ViewErrorBoundary resetKey={route.raw}>
        <Suspense fallback={<ViewLoading />}>
          {render()}
        </Suspense>
      </ViewErrorBoundary>
    </Shell>
  );
}

export function App() {
  const status = useSyncExternalStore(subscribeRuntime, getRuntimeStatus);
  useEffect(() => {
    void connect();
    const onRestore = (event: PageTransitionEvent) => {
      if (event.persisted) location.reload();
    };
    window.addEventListener('pageshow', onRestore);
    return () => window.removeEventListener('pageshow', onRestore);
  }, []);

  if (status !== 'connected') {
    const [title, description] = connectionCopy[status];
    return (
      <main className="main">
        <section className="card" style={{ maxWidth: 560, margin: '8vh auto' }} aria-live="polite" aria-busy={status === 'checking'}>
          <h1>{title}</h1>
          <p className="page-sub">{description}</p>
          {status !== 'checking' && <button className="btn btn-primary" type="button" onClick={() => void connect()}>重新连接</button>}
        </section>
      </main>
    );
  }
  return (
    <HeadProvider>
      <ModalProvider renderNotice={(inModal) => <SnapshotConflictNotice inModal={inModal} />}>
        <Views />
      </ModalProvider>
    </HeadProvider>
  );
}
