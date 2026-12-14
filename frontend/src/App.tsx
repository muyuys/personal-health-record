import { useEffect, useRef, useState } from 'react';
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
import type { Visit } from './api/types';

function Views() {
  const { route, go } = useRoute();
  const [editing, setEditing] = useState<Visit | undefined>(undefined);
  const openSearch = useGlobalSearchModal(go);
  const searchRef = useRef(openSearch);
  searchRef.current = openSearch;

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
        return <AssistantView go={go} />;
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
  return (
    <HeadProvider>
      <ModalProvider>
        <Views />
      </ModalProvider>
    </HeadProvider>
  );
}
