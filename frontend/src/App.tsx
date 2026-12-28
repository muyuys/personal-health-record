import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { HeadProvider } from './components/head';
import { ModalProvider } from './components/Modal';
import { Shell } from './components/Shell';
import { useRoute } from './store/useRoute';
import { HomeView } from './features/home/HomeView';
import { RecordsView } from './features/records/RecordsView';
import { VisitDetail } from './features/visits/VisitDetail';
import { VisitComposer } from './features/visits/VisitComposer';
import { DailyView } from './features/daily/DailyView';
import { MetricsView } from './features/metrics/MetricsView';
import { LabsAllView } from './features/metrics/LabsAllView';
import { LabsUnmappedView } from './features/metrics/LabsUnmappedView';
import { LabsView } from './features/metrics/LabsView';
import { ThemesView } from './features/themes/ThemesView';
import { TodosView } from './features/todos/TodosView';
import { SummaryView } from './features/summary/SummaryView';
import { MeView } from './features/me/MeView';
import { SettingsView } from './features/settings/SettingsView';
import { AssistantView } from './features/assistant/AssistantView';
import { MembersView } from './features/members/MembersView';
import { useGlobalSearchModal } from './features/common/GlobalSearchModal';
import { StubView } from './features/common/StubView';
import type { Visit } from './api/types';
import { getCapabilities, getRuntimeStatus, loadRuntime, RuntimeError, setRuntimeStatus, subscribeRuntime } from './api/runtime';
import { loadActiveProfile } from './api/profile';
import { reloadSnapshot } from './store/useStore';
import { clearSnapshotConflict, hasSnapshotConflict, subscribeSnapshotConflict } from './api/snapshotConflict';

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
      {render()}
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
