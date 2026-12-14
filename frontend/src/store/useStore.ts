// 全量数据 store：一次拉 /api/all，视图按需读取，写后 reload。
// 这套思路对应旧前端的共享全局（labs/state/...）+ loadAll/savedAt，但用 React
// 状态与显式 reload 取代了全局可变变量，避免「发起写入就 return true」的旧缺陷。
//
// 必须是**模块级单例**：多个组件同时 useStore() 时共用同一份快照。
// 早期版本每个组件各自 useState + 各自 fetch，导致：
//   - A 组件写完 reload，B 组件仍拿旧副本 → 整表替换时把 A 的写入覆盖掉（真丢数据）；
//   - 弹窗里关联/保存成功后，宿主页不刷新。
// 这里用「模块级 state + 订阅」实现共享；reload 用序号守卫，只让最后一次发起的请求落地，
// 避免慢的旧响应盖掉新数据。

import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { getActiveProfile } from '../api/profile';
import type { Snapshot } from '../api/types';

export interface Store {
  data: Snapshot | null;
  loading: boolean;
  error: string | null;
  reload: () => Promise<Snapshot | null>;
  /** 用一个局部更新函数改快照（本地先行），再触发 reload 到真实数据 */
  setData: (updater: (prev: Snapshot) => Snapshot) => void;
}

interface State {
  data: Snapshot | null;
  loading: boolean;
  error: string | null;
}

const SNAP_CACHE_PREFIX = 'ph-snap-v1:';

function readCache(pid: string): Snapshot | null {
  try {
    const raw = sessionStorage.getItem(SNAP_CACHE_PREFIX + pid);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Snapshot) : null;
  } catch {
    return null;
  }
}

function writeCache(pid: string, snap: Snapshot): void {
  try {
    sessionStorage.setItem(SNAP_CACHE_PREFIX + pid, JSON.stringify(snap));
  } catch {
    /* 隐私模式或超配额时静默降级 */
  }
}

let activePid = getActiveProfile();
const initialSnap = readCache(activePid);
let state: State = { data: initialSnap, loading: !initialSnap, error: null };
let seq = 0; // 每次请求自增；只允许最后一次发起的响应写入 state
let initialized = false;
let inflight: Promise<Snapshot | null> | null = null;
let inflightPid: string | null = null;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

function syncProfileIfChanged(): string {
  const pid = getActiveProfile();
  if (pid !== activePid) {
    activePid = pid;
    initialized = false;
    const cached = readCache(pid);
    state = { data: cached, loading: !cached, error: null };
    emit();
  }
  return pid;
}

function fetchFresh(pid: string): Promise<Snapshot | null> {
  const mine = ++seq;
  if (!state.data) {
    state = { ...state, loading: true, error: null };
    emit();
  }
  const p = (async (): Promise<Snapshot | null> => {
    try {
      const snap = await api.getAll();
      writeCache(pid, snap);
      if (mine === seq) {
        state = { data: snap, loading: false, error: null };
        emit();
      }
      return snap;
    } catch (e) {
      if (mine === seq) {
        state = {
          data: state.data,
          loading: false,
          error: e instanceof Error ? e.message : String(e),
        };
        emit();
      }
      return null;
    } finally {
      if (mine === seq) {
        inflight = null;
        inflightPid = null;
      }
    }
  })();
  inflight = p;
  inflightPid = pid;
  return p;
}

/** 显式强制刷新（保存/删除/重试按钮调用）：始终发起新请求并更新缓存。 */
function reload(): Promise<Snapshot | null> {
  const pid = syncProfileIfChanged();
  initialized = true;
  return fetchFresh(pid);
}

/** 视图挂载时调用：仅首次或成员变化时静默拉一次，并发复用 inflight，切页不重复请求。 */
function ensureLoaded(): Promise<Snapshot | null> {
  const pid = syncProfileIfChanged();
  if (initialized) {
    if (inflight && inflightPid === pid) return inflight;
    return Promise.resolve(state.data);
  }
  if (inflight && inflightPid === pid) {
    return inflight;
  }
  initialized = true;
  return fetchFresh(pid);
}

function setData(updater: (prev: Snapshot) => Snapshot) {
  if (!state.data) return;
  const next = updater(state.data);
  state = { ...state, data: next };
  writeCache(activePid, next);
  emit();
}

export function useStore(): Store {
  const [, force] = useState(0);

  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);

  // 首次挂载拉取（含 SWR 静默刷新）；已有快照时切页直接复用内存态，不再重复请求 /api/all。
  useEffect(() => {
    void ensureLoaded();
  }, []);

  return { data: state.data, loading: state.loading, error: state.error, reload, setData };
}
