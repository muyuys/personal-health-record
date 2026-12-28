// 成员选择按已验证的数据空间保存，每次加载固定本页的成员。
import { getWorkspace } from './runtime';
import { leaveWithConfirm } from '../lib/leaveGuard';

let activeProfile = 'default';

function profileKey(id: string): string {
  return 'health-active-profile-v2:' + encodeURIComponent(id);
}

export function loadActiveProfile(): void {
  activeProfile = 'default';
  const workspace = getWorkspace();
  if (!workspace) return;
  try {
    activeProfile = localStorage.getItem(profileKey(workspace.id)) || 'default';
  } catch {
    // 私密浏览模式下仍可查看默认成员。
  }
}

export const getActiveProfile = () => activeProfile;

export function setActiveProfile(pid: string): void {
  const workspace = getWorkspace();
  if (!workspace) return;
  try {
    localStorage.setItem(profileKey(workspace.id), pid);
  } catch {
    /* ignore */
  }
}

/** 切换当前档案并整页重载；有未保存草稿时先确认放弃，取消则不改变活动成员。 */
export function switchProfile(pid: string): void {
  leaveWithConfirm(() => {
    setActiveProfile(pid);
    location.reload();
  });
}

export function profileHeaders(): Record<string, string> {
  const pid = getActiveProfile();
  return pid && pid !== 'default' ? { 'X-Health-Profile': pid } : {};
}

export function withProfileQuery(url: string): string {
  const pid = getActiveProfile();
  if (!pid || pid === 'default') return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}profile=${encodeURIComponent(pid)}`;
}

export function attachmentUrl(ref?: string): string | undefined {
  if (!ref) return undefined;
  if (/^data:image\/(?:jpeg|png|webp|gif|bmp|tiff);base64,/i.test(ref)) return ref;
  const workspace = getWorkspace();
  if (!workspace || !ref.startsWith('/files/')) return undefined;
  const url = new URL(ref, location.origin);
  if (url.origin !== location.origin || !url.pathname.startsWith('/files/')) return undefined;
  return withProfileQuery(url.pathname + '?v=' + encodeURIComponent(workspace.id));
}
