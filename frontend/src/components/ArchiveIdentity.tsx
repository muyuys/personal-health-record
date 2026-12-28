// 当前成员称呼的共享状态。
// Shell 已读取过成员列表，这里只保存“当前成员的真实称呼”，供手机首页、报告编辑、
// 通用确认弹窗、导入确认与保存反馈复用；未确认时只显示中性文字，绝不展示技术 ID 或默认称呼。
import { useSyncExternalStore, type CSSProperties } from 'react';

export interface ArchiveProfileLike {
  id?: unknown;
  name?: unknown;
  relation?: unknown;
}

export type ArchiveIdentityStatus = 'loading' | 'ready' | 'unavailable';

export interface ArchiveIdentityState {
  /** 真实当前成员称呼；未确认时为空字符串。 */
  name: string;
  status: ArchiveIdentityStatus;
  /** 可直接展示的文本：真实称呼，未确认时为中性的「当前成员」。 */
  label: string;
}

export const UNKNOWN_MEMBER_LABEL = '当前成员';

let state: ArchiveIdentityState = {
  name: '',
  status: 'loading',
  label: UNKNOWN_MEMBER_LABEL,
};
const listeners = new Set<() => void>();

function publish(next: ArchiveIdentityState) {
  if (next.name === state.name && next.status === state.status && next.label === state.label) return;
  state = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ArchiveIdentityState {
  return state;
}

/** 将成员称呼转为可展示文本；空值只回退为中性文字，不回退为错误的默认称呼。 */
export function archiveMemberLabel(name: unknown): string {
  const text = typeof name === 'string' ? name.trim() : '';
  return text || UNKNOWN_MEMBER_LABEL;
}

function looksLikeTechnicalId(name: string, activeId: string): boolean {
  return !name || name === 'default' || (!!activeId && name === activeId);
}

export function beginArchiveIdentityLoad(): void {
  publish({ name: '', status: 'loading', label: UNKNOWN_MEMBER_LABEL });
}

export function markArchiveIdentityUnavailable(): void {
  publish({ name: '', status: 'unavailable', label: UNKNOWN_MEMBER_LABEL });
}

/**
 * 使用已经从接口读取到的成员列表解析当前成员。
 * 只按当前成员标识精确匹配；找不到或名称为空时保持“未确认”，不拿第一个成员或默认名顶替。
 */
export function publishArchiveProfiles(profiles: unknown, activeId: string): void {
  if (!Array.isArray(profiles)) {
    markArchiveIdentityUnavailable();
    return;
  }
  const target = String(activeId || 'default');
  const list = profiles as ArchiveProfileLike[];
  const match = list.find((item) => !!item && typeof item === 'object' && item.id === target);
  const rawName = match && typeof match.name === 'string' ? match.name.trim() : '';
  if (!rawName || looksLikeTechnicalId(rawName, target)) {
    markArchiveIdentityUnavailable();
    return;
  }
  publish({ name: rawName, status: 'ready', label: rawName });
}

export function getArchiveIdentity(): ArchiveIdentityState {
  return state;
}

export function useArchiveIdentity(): ArchiveIdentityState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** 展示当前成员身份的小组件；需要融入句子时可直接使用 useArchiveIdentity()。 */
export function ArchiveIdentity({
  prefix = '当前档案',
  suffix = '',
  className,
  style,
}: {
  prefix?: string | false;
  suffix?: string;
  className?: string;
  style?: CSSProperties;
}) {
  const identity = useArchiveIdentity();
  return (
    <span className={className} style={style} data-archive-identity="">
      {prefix ? `${prefix}：` : null}
      <b>{identity.label}</b>
      {suffix}
    </span>
  );
}

// ---- 成员切换后返回原任务（只记页面地址，不保存任何表单草稿） ----
const MEMBERS_RETURN_KEY = 'ph-members-return-v1';

function isSafeReturnHash(value: string): boolean {
  return value.startsWith('#/') && !value.startsWith('#/members') && value.length <= 2048;
}

export function rememberMembersReturn(hash: string): void {
  const target = typeof hash === 'string' && isSafeReturnHash(hash) ? hash : '';
  if (!target) return;
  try {
    sessionStorage.setItem(MEMBERS_RETURN_KEY, target);
  } catch {
    // 隐私模式或存储不可用时忽略，不影响成员管理。
  }
}

export function readMembersReturnRoute(): string {
  try {
    const value = sessionStorage.getItem(MEMBERS_RETURN_KEY) || '';
    return isSafeReturnHash(value) ? value : '';
  } catch {
    return '';
  }
}

export function clearMembersReturnRoute(): void {
  try {
    sessionStorage.removeItem(MEMBERS_RETURN_KEY);
  } catch {
    // ignore
  }
}
