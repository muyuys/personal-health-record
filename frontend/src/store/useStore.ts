// 全页共享当前数据空间与成员的内存快照，连接失败或切换成员后重新读取。
import { useSyncExternalStore } from 'react';
import { api } from '../api/client';
import { getWorkspace, subscribeRuntime } from '../api/runtime';
import type { Snapshot } from '../api/types';

interface State {
  data: Snapshot | null;
  loading: boolean;
  error: string | null;
}

let state: State = { data: null, loading: true, error: null };
let sequence = 0;
const listeners = new Set<() => void>();

function setState(next: State) {
  state = next;
  listeners.forEach((listener) => listener());
}

subscribeRuntime(() => {
  if (!getWorkspace()) {
    sequence += 1;
    setState({ data: null, loading: true, error: null });
  }
});

// 进入应用前先读取一次授权快照；保存后由调用方显式刷新。
export async function reloadSnapshot(): Promise<Snapshot | null> {
  const mine = ++sequence;
  try {
    const data = await api.getAll();
    if (!Array.isArray(data?.labs) || !Array.isArray(data?.reports)) throw new Error('档案响应无效');
    if (mine !== sequence) return null;
    setState({ data, loading: false, error: null });
    return data;
  } catch (error) {
    if (mine === sequence) {
      setState({ data: null, loading: false, error: error instanceof Error ? error.message : '无法读取档案' });
    }
    return null;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function setData(updater: (previous: Snapshot) => Snapshot) {
  if (!getWorkspace() || !state.data) return;
  setState({ ...state, data: updater(state.data) });
}

export function useStore() {
  const snapshot = useSyncExternalStore(subscribe, () => state);
  return { ...snapshot, reload: reloadSnapshot, setData };
}
