// 仅内存的表单草稿：按数据空间 + 当前成员隔离，不写入 localStorage/sessionStorage。
// 每次修改同步写入内存；保存成功、明确放弃或回到空白状态时立即清除。
import { useCallback, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { getWorkspace } from '../../api/runtime';
import { getActiveProfile } from '../../api/profile';

const memoryDrafts = new Map<string, unknown>();

/** 当前数据空间 + 当前成员下的草稿键。 */
export function memoryDraftKey(formKey: string): string {
  const workspaceId = getWorkspace()?.id || 'default';
  const profileId = getActiveProfile() || 'default';
  return `${formKey}:${encodeURIComponent(workspaceId)}:${encodeURIComponent(profileId)}`;
}

export function readMemoryDraft<T>(formKey: string): T | undefined {
  return memoryDrafts.get(memoryDraftKey(formKey)) as T | undefined;
}

export function writeMemoryDraft<T>(formKey: string, value: T): void {
  memoryDrafts.set(memoryDraftKey(formKey), value);
}

export function clearMemoryDraft(formKey: string): void {
  memoryDrafts.delete(memoryDraftKey(formKey));
}

export interface MemoryDraft<T> {
  value: T;
  setValue: Dispatch<SetStateAction<T>>;
  /** 本次打开时从内存恢复了未保存草稿，供界面提示「继续编辑 / 放弃草稿」。 */
  restored: boolean;
  /** 选择继续编辑：只收起恢复提示，不改动内容。 */
  keepEditing: () => void;
  /** 放弃草稿：清除内存并回到初始空白状态。 */
  discard: () => void;
  /** 保存成功后清除内存草稿（不改当前界面状态）。 */
  clear: () => void;
}

export function useMemoryDraft<T>(
  formKey: string,
  initial: T,
  isEmpty: (value: T) => boolean,
): MemoryDraft<T> {
  const [restoredDraft] = useState<T | undefined>(() => {
    const saved = readMemoryDraft<T>(formKey);
    return saved !== undefined && !isEmpty(saved) ? saved : undefined;
  });
  const [value, setValueState] = useState<T>(() => (restoredDraft !== undefined ? restoredDraft : initial));
  const [restored, setRestored] = useState(restoredDraft !== undefined);
  const valueRef = useRef(value);
  valueRef.current = value;
  const initialRef = useRef(initial);
  const isEmptyRef = useRef(isEmpty);
  isEmptyRef.current = isEmpty;

  const setValue = useCallback<Dispatch<SetStateAction<T>>>((action) => {
    const prev = valueRef.current;
    const next = typeof action === 'function' ? (action as (p: T) => T)(prev) : action;
    valueRef.current = next;
    if (isEmptyRef.current(next)) clearMemoryDraft(formKey);
    else writeMemoryDraft(formKey, next);
    setValueState(next);
  }, [formKey]);

  const keepEditing = useCallback(() => setRestored(false), []);

  const discard = useCallback(() => {
    clearMemoryDraft(formKey);
    valueRef.current = initialRef.current;
    setValueState(initialRef.current);
    setRestored(false);
  }, [formKey]);

  const clear = useCallback(() => clearMemoryDraft(formKey), [formKey]);

  return { value, setValue, restored, keepEditing, discard, clear };
}
