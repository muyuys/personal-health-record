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

let state: State = { data: null, loading: true, error: null };
let seq = 0; // 每次 reload 自增；只允许最后一次发起的响应写入 state
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

async function reload(): Promise<Snapshot | null> {
  const mine = ++seq;
  if (!state.data) {
    state = { ...state, loading: true };
    emit();
  }
  try {
    const snap = await api.getAll();
    if (mine === seq) {
      state = { data: snap, loading: false, error: null };
      emit();
    }
    return snap;
  } catch (e) {
    if (mine === seq) {
      state = { data: state.data, loading: false, error: e instanceof Error ? e.message : String(e) };
      emit();
    }
    return null;
  }
}

function setData(updater: (prev: Snapshot) => Snapshot) {
  if (!state.data) return;
  state = { ...state, data: updater(state.data) };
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

  // 挂载时拉一次（与旧行为一致：每个视图进来都拿最新数据）。
  // 并发挂载会各发一次 GET，但只有最后一次响应落地，不会互相覆盖。
  useEffect(() => {
    void reload();
  }, []);

  return { data: state.data, loading: state.loading, error: state.error, reload, setData };
}
