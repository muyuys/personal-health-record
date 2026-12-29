// 内存表单草稿：按数据空间 + 当前成员隔离，默认只写入内存；可选同步 sessionStorage。
// 不写入 localStorage。保存成功、明确放弃或回到空白状态时立即清除。
import { useCallback, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { getWorkspace } from '../../api/runtime';
import { getActiveProfile } from '../../api/profile';

const memoryDrafts = new Map<string, unknown>();
const SESSION_DRAFT_PREFIX = 'health_draft:';

/** 当前数据空间 + 当前成员下的草稿键。 */
export function memoryDraftKey(formKey: string): string {
  const workspaceId = getWorkspace()?.id || 'default';
  const profileId = getActiveProfile() || 'default';
  return `${formKey}:${encodeURIComponent(workspaceId)}:${encodeURIComponent(profileId)}`;
}

function sessionDraftKey(formKey: string): string {
  return SESSION_DRAFT_PREFIX + memoryDraftKey(formKey);
}

export function readMemoryDraft<T>(formKey: string, persistSession = false): T | undefined {
  const key = memoryDraftKey(formKey);
  const saved = memoryDrafts.get(key) as T | undefined;
  if (saved !== undefined || !persistSession) return saved;
  try {
    const raw = window.sessionStorage.getItem(sessionDraftKey(formKey));
    if (raw === null) return undefined;
    const parsed = JSON.parse(raw) as T;
    memoryDrafts.set(key, parsed);
    return parsed;
  } catch {
    return undefined;
  }
}

export interface DraftWriteResult {
  ok: boolean;
  quotaExceeded?: boolean;
  warning?: string;
}

const QUOTA_WARNING = '草稿内容较大，浏览器会话存储空间不足，刷新页面后可能无法自动恢复，请及时保存。';

export function writeMemoryDraft<T>(formKey: string, value: T, persistSession = false): DraftWriteResult {
  const key = memoryDraftKey(formKey);
  memoryDrafts.set(key, value);
  if (!persistSession) return { ok: true };
  try {
    window.sessionStorage.setItem(sessionDraftKey(formKey), JSON.stringify(value));
    return { ok: true };
  } catch (err) {
    const isQuota =
      (err instanceof DOMException && (err.name === 'QuotaExceededError' || err.code === 22 || err.code === 1014))
      || (typeof err === 'object' && err !== null && 'name' in err && String((err as { name?: unknown }).name) === 'QuotaExceededError');
    return {
      ok: false,
      quotaExceeded: isQuota,
      warning: isQuota ? QUOTA_WARNING : '会话草稿写入失败，刷新页面后可能无法自动恢复，请及时保存。',
    };
  }
}

export function clearMemoryDraft(formKey: string, _persistSession = false): void {
  memoryDrafts.delete(memoryDraftKey(formKey));
  try {
    window.sessionStorage.removeItem(sessionDraftKey(formKey));
  } catch {
    // 忽略存储清理异常
  }
}

export interface MemoryDraft<T> {
  value: T;
  setValue: Dispatch<SetStateAction<T>>;
  /** 本次打开时从内存恢复了未保存草稿，供界面提示「继续编辑 / 放弃草稿」。 */
  restored: boolean;
  /** 写入 sessionStorage 失败（如超出浏览器配额）时的提示文本。 */
  storageWarning: string | null;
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
  options?: { persistSession?: boolean },
): MemoryDraft<T> {
  const persistSession = options?.persistSession === true;
  const [restoredDraft] = useState<T | undefined>(() => {
    const saved = readMemoryDraft<T>(formKey, persistSession);
    return saved !== undefined && !isEmpty(saved) ? saved : undefined;
  });
  const [value, setValueState] = useState<T>(() => (restoredDraft !== undefined ? restoredDraft : initial));
  const [restored, setRestored] = useState(restoredDraft !== undefined);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const initialRef = useRef(initial);
  const isEmptyRef = useRef(isEmpty);
  isEmptyRef.current = isEmpty;

  const setValue = useCallback<Dispatch<SetStateAction<T>>>((action) => {
    const prev = valueRef.current;
    const next = typeof action === 'function' ? (action as (p: T) => T)(prev) : action;
    valueRef.current = next;
    if (isEmptyRef.current(next)) {
      clearMemoryDraft(formKey, persistSession);
      setStorageWarning(null);
    } else {
      const res = writeMemoryDraft(formKey, next, persistSession);
      setStorageWarning(res.ok ? null : (res.warning || QUOTA_WARNING));
    }
    setValueState(next);
  }, [formKey, persistSession]);

  const keepEditing = useCallback(() => setRestored(false), []);

  const discard = useCallback(() => {
    clearMemoryDraft(formKey, persistSession);
    valueRef.current = initialRef.current;
    setValueState(initialRef.current);
    setRestored(false);
    setStorageWarning(null);
  }, [formKey, persistSession]);

  const clear = useCallback(() => {
    clearMemoryDraft(formKey, persistSession);
    setStorageWarning(null);
  }, [formKey, persistSession]);

  return { value, setValue, restored, storageWarning, keepEditing, discard, clear };
}
