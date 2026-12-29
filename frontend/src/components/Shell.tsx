import { useEffect, useRef, useState, type ReactNode } from 'react';
import './Navigation.css';
import { Icon } from './icons';
import { useHead } from './head';
import { getActiveProfile } from '../api/profile';
import { api } from '../api/client';
import { getCapabilities } from '../api/runtime';
import { ProfileMenu } from '../features/profile-menu/ProfileMenu';
import { useQuickEntryModal } from '../features/common/QuickEntryModal';
import {
  getPrivacyState,
  lockSession,
  setPrivacyMask,
  subscribePrivacy,
  unlockSession,
} from '../features/common/privacyMode';
import type { Route } from '../store/useRoute';
import {
  beginArchiveIdentityLoad,
  clearMembersReturnRoute,
  markArchiveIdentityUnavailable,
  publishArchiveProfiles,
  rememberMembersReturn,
  useArchiveIdentity,
} from './ArchiveIdentity';

// 一级导航（对齐 js/app.views.health.js NAV）
const NAV = [
  { id: 'home', label: '首页', icon: 'home' },
  { id: 'records', label: '就医记录', icon: 'file' },
  { id: 'metrics', label: '指标趋势', icon: 'trend' },
  { id: 'daily', label: '日常健康', icon: 'heart' },
  { id: 'themes', label: '健康主题', icon: 'check' },
  { id: 'assistant', label: 'AI 问答', icon: 'sparkle' },
  { id: 'settings', label: '设置', icon: 'settings', bottom: true },
  { id: 'me', label: '我的', icon: 'user', bottom: true },
];

// 移动端底部 5-Tab 导航：首页 / 就医记录 / 指标趋势 / 日常健康 / 我的
const TABBAR = [
  { id: 'home', label: '首页', icon: 'home' },
  { id: 'records', label: '就医记录', icon: 'file' },
  { id: 'metrics', label: '指标趋势', icon: 'trend' },
  { id: 'daily', label: '日常健康', icon: 'heart' },
  { id: 'me', label: '我的', icon: 'user' },
];

// 移动端顶部快捷入口：健康主题、AI 问答（按能力显示）、设置
const QUICK_IDS = ['themes', 'assistant', 'settings'];

const RAIL_COLLAPSED_KEY = 'ph-rail-collapsed-v1';

function readRailCollapsed(): boolean {
  try {
    const v = localStorage.getItem(RAIL_COLLAPSED_KEY);
    if (v === '1' || v === 'true') return true;
    if (v === '0' || v === 'false') return false;
  } catch {
    // 忽略本地存储不可用
  }
  return false;
}

const BrandMark = () => (
  <svg className="brand-mark" viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <rect width="32" height="32" rx="9" fill="#173F33" />
    <path d="M7 18h4l2.6-6.5 3 11.5 2.6-5H25" stroke="#EDE7DA" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

// 当前导航高亮：把二级视图归到对应一级
function activeNav(name: string): string {
  if (name === 'visit' || name === 'new-visit' || name === 'new-report' || name === 'records' || name === 'meds' || name === 'reports') return 'records';
  if (name === 'labs' || name === 'labs-all' || name === 'metrics' || name === 'labs-unmapped') return 'metrics';
  if (name === 'theme' || name === 'themes') return 'themes';
  if (name === 'summary' || name === 'me' || name === 'members') return 'me';
  if (name === 'about') return 'settings';
  return name;
}

export function Shell({ route, go, children }: { route: Route; go: (to: string) => void; children: ReactNode }) {
  const { head } = useHead();
  const openQuickEntry = useQuickEntryModal(go);
  const [privacy, setPrivacy] = useState(getPrivacyState);
  const [unlockPin, setUnlockPin] = useState('');
  const [unlockErr, setUnlockErr] = useState('');
  const [collapsed, setCollapsed] = useState<boolean>(readRailCollapsed);
  const archiveIdentity = useArchiveIdentity();
  const [menuOpen, setMenuOpen] = useState(false);
  // 菜单锚点取实际点击的入口（桌面侧栏或移动 Tab），避免窄屏仍指向隐藏的侧栏按钮
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const active = activeNav(route.name);
  const prevTaskHashRef = useRef('');

  useEffect(() => subscribePrivacy(() => setPrivacy(getPrivacyState())), []);

  useEffect(() => {
    if (!privacy.autoLockMinutes || privacy.locked) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const reset = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => lockSession(), privacy.autoLockMinutes * 60 * 1000);
    };
    const events = ['mousemove', 'keydown', 'click', 'touchstart'] as const;
    events.forEach((ev) => window.addEventListener(ev, reset, { passive: true }));
    reset();
    return () => {
      if (timer) clearTimeout(timer);
      events.forEach((ev) => window.removeEventListener(ev, reset));
    };
  }, [privacy.autoLockMinutes, privacy.locked]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && (e.key === 'n' || e.key === 'N')) {
        e.preventDefault();
        setMenuOpen(false);
        openQuickEntry();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openQuickEntry]);

  // 路由变化后收起档案菜单，避免停留在旧页面位置
  useEffect(() => {
    setMenuOpen(false);
  }, [route.raw]);

  useEffect(() => {
    try {
      localStorage.setItem(RAIL_COLLAPSED_KEY, collapsed ? '1' : '0');
    } catch {
      // 忽略本地存储不可用
    }
  }, [collapsed]);

  // 当前成员列表只在这里读取一次，结果发布到共享身份状态，其他视图和通用弹窗直接复用。
  useEffect(() => {
    let alive = true;
    beginArchiveIdentityLoad();
    const pid = getActiveProfile();
    api.ai
      .profiles()
      .then((res) => {
        if (!alive) return;
        publishArchiveProfiles(res?.profiles, getActiveProfile() || pid);
      })
      .catch(() => {
        if (alive) markArchiveIdentityUnavailable();
      });
    return () => {
      alive = false;
    };
  }, []);

  // 进入成员管理前记住原任务地址（只记路由）；切换成员整页重载后仍可返回，但不保留任何旧草稿。
  useEffect(() => {
    const currentHash = typeof location !== 'undefined' && location.hash ? location.hash : '#/home';
    if (route.name === 'members') {
      const prev = prevTaskHashRef.current;
      if (prev && !prev.startsWith('#/members')) rememberMembersReturn(prev);
      return;
    }
    clearMembersReturnRoute();
    prevTaskHashRef.current = currentHash;
  }, [route.name, route.raw]);

  // 设置页隐藏通用页头（老版做法：body.settings-mode 时 .page-head{display:none}）
  useEffect(() => {
    const on = route.name === 'settings' || route.name === 'about';
    document.body.classList.toggle('settings-mode', on);
    return () => { document.body.classList.remove('settings-mode'); };
  }, [route.name]);

  const aiOn = getCapabilities().ai;
  const mainNav = NAV.filter((n) => !n.bottom && (n.id !== 'assistant' || aiOn));
  const bottomNav = NAV.filter((n) => n.bottom);
  const quickNav = NAV.filter((n) => QUICK_IDS.includes(n.id) && (n.id !== 'assistant' || aiOn));

  const navBtn = (n: (typeof NAV)[number]) => {
    const isMe = n.id === 'me';
    return (
      <button
        key={n.id}
        className={'nav-item' + (active === n.id ? ' active' : '')}
        type="button"
        title={collapsed ? n.label : undefined}
        aria-label={n.label}
        aria-current={active === n.id ? 'page' : undefined}
        aria-haspopup={isMe ? 'dialog' : undefined}
        aria-expanded={isMe ? menuOpen : undefined}
        onClick={(e) => {
          if (isMe) {
            setMenuAnchor(e.currentTarget);
            setMenuOpen((v) => !v);
          } else {
            setMenuOpen(false);
            go(n.id);
          }
        }}
      >
        <Icon name={n.icon} />
        <span>{n.label}</span>
      </button>
    );
  };

  return (
    <div className="app">
      <header className="mbar">
        <a
          className="mbar-brand"
          href="#/home"
          aria-label="回到首页"
          onClick={(e) => { e.preventDefault(); setMenuOpen(false); go('home'); }}
        >
          <BrandMark />
          <span className="mbar-t">
            <b>健康档案</b>
            <span title={archiveIdentity.name || undefined}>{archiveIdentity.label}</span>
          </span>
        </a>
        <nav className="mbar-links" aria-label="快捷入口">
          <button
            type="button"
            className="mbar-link"
            style={{ fontWeight: 600 }}
            onClick={() => { setMenuOpen(false); openQuickEntry(); }}
          >
            ＋新增
          </button>
          {quickNav.map((n) => {
            const isOn = active === n.id;
            return (
              <button
                key={n.id}
                type="button"
                className={'mbar-link' + (isOn ? ' is-on' : '')}
                aria-current={isOn ? 'page' : undefined}
                onClick={() => { setMenuOpen(false); go(n.id); }}
              >
                {n.label}
              </button>
            );
          })}
        </nav>
      </header>

      <aside className={'rail' + (collapsed ? ' is-collapsed' : '')}>
        <div className="rail-header">
          <a
            className="brand"
            href="#/home"
            aria-label="回到首页"
            title={collapsed ? '健康档案' : undefined}
            onClick={(e) => { e.preventDefault(); go('home'); }}
          >
            <BrandMark />
            <span className="brand-t">
              <b>健康档案</b>
              <span title={archiveIdentity.name || undefined}>{archiveIdentity.label}</span>
            </span>
          </a>
          <button
            className="rail-toggle"
            type="button"
            aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
            title={collapsed ? '展开侧边栏' : '收起侧边栏'}
            onClick={() => setCollapsed((v) => !v)}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <path d="M9 4v16" />
              <path d={collapsed ? 'm14 9 3 3-3 3' : 'm17 9-3 3 3 3'} strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span>{collapsed ? '展开菜单' : '收起菜单'}</span>
          </button>
        </div>

        <nav className="nav" aria-label="主导航">
          <button
            className="nav-item"
            type="button"
            title={collapsed ? '新增记录 (Alt+N)' : '快速新增各类健康记录 (Alt+N)'}
            aria-label="新增记录"
            style={{ fontWeight: 600 }}
            onClick={() => { setMenuOpen(false); openQuickEntry(); }}
          >
            <Icon name="plus" />
            <span>新增记录</span>
          </button>
          {mainNav.map(navBtn)}
          <div className="nav-spacer" />
          <div className="nav-divider" />
          <button
            className={'nav-item' + (privacy.masked ? ' active' : '')}
            type="button"
            title={collapsed ? (privacy.masked ? '恢复显示' : '隐私遮罩') : undefined}
            aria-label="隐私遮罩"
            onClick={() => setPrivacyMask(!privacy.masked)}
          >
            <Icon name="eye" />
            <span>{privacy.masked ? '取消遮罩' : '隐私遮罩'}</span>
          </button>
          {bottomNav.map(navBtn)}
        </nav>
      </aside>

      <main className="main">
        <header className="page-head">
          <div className="page-head-l">
            {head.eyebrow ? <p className="eyebrow">{head.eyebrow}</p> : null}
            <h1>{head.title}</h1>
            {head.sub ? <p className="page-sub">{head.sub}</p> : null}
          </div>
          {head.actions ? <div className="page-actions">{head.actions}</div> : null}
        </header>

        <div className="view">{children}</div>

        <p className="disclaimer">
          数据用于个人整理，参考范围与异常提示不能替代医生解读。空白代表未记录，不等于没有症状或数值为 0。
          历史用药不自动视为当前用药。文件夹名称与未验证推测不作为确诊依据。
        </p>
      </main>

      <nav className="tabbar" aria-label="底部导航">
        {TABBAR.map((t) => {
          const isOn = active === t.id;
          const isMe = t.id === 'me';
          return (
            <button
              key={t.id}
              type="button"
              className={'tab' + (isOn ? ' on' : '')}
              aria-current={isOn ? 'page' : undefined}
              aria-haspopup={isMe ? 'dialog' : undefined}
              aria-expanded={isMe ? menuOpen : undefined}
              onClick={(e) => {
                if (isMe) {
                  setMenuAnchor(e.currentTarget);
                  setMenuOpen((v) => !v);
                } else {
                  setMenuOpen(false);
                  go(t.id);
                }
              }}
            >
              <Icon name={t.icon} />
              <span>{t.label}</span>
            </button>
          );
        })}
      </nav>

      <ProfileMenu
        open={menuOpen}
        anchor={menuAnchor}
        onClose={() => setMenuOpen(false)}
        go={go}
      />

      {privacy.locked ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="隐私锁定"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 2000,
            background: 'rgba(15, 23, 42, 0.92)',
            backdropFilter: 'blur(12px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
          }}
        >
          <div className="card" style={{ maxWidth: 360, width: '100%', padding: 24, textAlign: 'center' }}>
            <h2 style={{ margin: '0 0 8px' }}>健康档案已锁定</h2>
            <p className="hint" style={{ margin: '0 0 16px' }}>
              {privacy.pinHash ? '请输入解锁口令继续查看档案' : '点击下方按钮恢复访问'}
            </p>
            {privacy.pinHash ? (
              <input
                type="password"
                placeholder="输入解锁口令"
                value={unlockPin}
                onChange={(e) => { setUnlockPin(e.target.value); setUnlockErr(''); }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    if (unlockSession(unlockPin)) { setUnlockPin(''); setUnlockErr(''); }
                    else setUnlockErr('口令不正确');
                  }
                }}
                style={{ width: '100%', marginBottom: 10 }}
              />
            ) : null}
            {unlockErr ? <p style={{ color: '#b4553f', fontSize: 12, margin: '0 0 8px' }}>{unlockErr}</p> : null}
            <button
              type="button"
              className="btn btn-primary"
              style={{ width: '100%' }}
              onClick={() => {
                if (unlockSession(unlockPin)) { setUnlockPin(''); setUnlockErr(''); }
                else setUnlockErr('口令不正确');
              }}
            >
              解锁档案
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
