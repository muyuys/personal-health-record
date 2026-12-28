// 极简 hash 路由：对齐旧前端 #/view 与 #/view/sub 的用法。
// 支持 #/home、#/records、#/visit/:id、#/new-visit、#/daily、#/labs/:id 等。
import { useCallback, useEffect, useRef, useState } from 'react';
import { hasUnsavedDraft, leaveWithConfirm } from '../lib/leaveGuard';

export interface Route {
  /** 一级视图名（home/records/metrics/daily/themes/assistant/settings/me ...） */
  name: string;
  /** 二级参数（如就诊 id、报告 id、daily 分段 vitals 等） */
  param?: string;
  /** ?query 参数（如 seg=body、tab=diet、section=about、id=xxx、visit=xxx） */
  query: Record<string, string>;
  raw: string;
}

function parseHash(): Route {
  const h = (typeof location !== 'undefined' ? location.hash : '').replace(/^#\/?/, '');
  const qi = h.indexOf('?');
  const pathPart = qi >= 0 ? h.slice(0, qi) : h;
  const queryPart = qi >= 0 ? h.slice(qi + 1) : '';
  const parts = pathPart.split('/').filter(Boolean);
  const name = parts[0] || 'home';
  const query: Record<string, string> = {};
  if (queryPart) {
    for (const pair of queryPart.split('&')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      const k = eq >= 0 ? pair.slice(0, eq) : pair;
      const v = eq >= 0 ? pair.slice(eq + 1) : '';
      try { query[decodeURIComponent(k)] = decodeURIComponent(v); }
      catch { query[k] = v; }
    }
  }
  return { name, param: parts[1], query, raw: h };
}

function readHash(): string {
  return typeof location !== 'undefined' ? (location.hash || '') : '';
}

export function useRoute() {
  const [route, setRoute] = useState<Route>(parseHash);
  // 应用当前认可的路由 hash；浏览器前进/后退会先改 location.hash，拦截时据此恢复
  const activeHashRef = useRef<string>(readHash());

  useEffect(() => {
    activeHashRef.current = readHash();
    if (typeof window === 'undefined') return;
    const onHash = () => {
      const next = readHash();
      if (next === activeHashRef.current) return;
      if (hasUnsavedDraft()) {
        // 浏览器前进/后退已经改掉 URL：先恢复原路由与页面，再让守卫确认放弃。
        // 用 pushState 保留刚才导航到的目标为上一项；replaceState 会覆盖上一项，导致再次后退直接离站。
        if (window.history && typeof location !== 'undefined') {
          window.history.pushState(null, '', location.pathname + location.search + activeHashRef.current);
        }
        leaveWithConfirm(() => {
          // 明确放弃后回到刚才的目标：用历史后退而不是再压入新项，避免后退又回到草稿页
          if (window.history && typeof window.history.back === 'function') {
            window.history.back();
          } else if (typeof location !== 'undefined') {
            location.hash = next;
          }
        });
        return;
      }
      activeHashRef.current = next;
      setRoute(parseHash());
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const go = useCallback((to: string) => {
    const target = '#/' + to;
    if (readHash() === target) {
      activeHashRef.current = target;
      setRoute(parseHash());
      return;
    }
    leaveWithConfirm(() => {
      // 沿用 location.hash 跳转，才能通过 hashchange 通知同页其他 useRoute 实例
      if (typeof location !== 'undefined') {
        location.hash = target;
      }
    });
  }, []);

  return { route, go };
}
