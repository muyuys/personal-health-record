// 日常健康快捷入口共享工具（Task040）：成员偏好读取、按工作区与成员隔离的最近分段、日期与 organizer 写入。
import { api } from '../../api/client';
import type { Snapshot } from '../../api/types';
import { getWorkspace } from '../../api/runtime';
import { getActiveProfile } from '../../api/profile';

export type QuickSeg = 'body' | 'vitals' | 'symptoms' | 'sleep';

export interface QuickMeta {
  label: string;
  hint: string;
}

export const QUICK_META: Record<QuickSeg, QuickMeta> = {
  body: { label: '体重', hint: '记录一次体重' },
  vitals: { label: '血压等体征', hint: '血压 / 心率 / 体温 / 血氧 / 血糖' },
  symptoms: { label: '症状', hint: '记录今天的不适' },
  sleep: { label: '睡眠', hint: '手动记一条睡眠' },
};

export const DEFAULT_QUICK: QuickSeg[] = ['body', 'vitals', 'symptoms', 'sleep'];
export const QUICK_ALLOWED: QuickSeg[] = ['body', 'vitals', 'sleep', 'symptoms'];

export function isQuickSeg(value: unknown): value is QuickSeg {
  return typeof value === 'string' && (QUICK_ALLOWED as string[]).includes(value);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function snapshotOrganizer(data: Snapshot | null): Record<string, unknown> {
  const raw = (data as (Snapshot & { organizer?: unknown }) | null)?.organizer;
  return isRecord(raw) ? raw : {};
}

/** 读取成员偏好 data.organizer.preferences.quick；未配置返回 null，非法项过滤并保持给定顺序。 */
export function readQuickPrefs(organizer: Record<string, unknown> | undefined): QuickSeg[] | null {
  const prefs = isRecord(organizer?.preferences) ? organizer.preferences : null;
  if (!prefs || !Array.isArray(prefs.quick)) return null;
  const out: QuickSeg[] = [];
  for (const item of prefs.quick) {
    if (isQuickSeg(item) && !out.includes(item)) out.push(item);
  }
  // 全是非法项时回退默认；显式空数组表示不展示快捷入口
  return out.length === 0 && prefs.quick.length > 0 ? null : out;
}

export interface SnapshotWriteResult {
  ok: boolean;
  snapshotVersion?: string;
}

/** 按约定调用 api.putOrganizer；该接口由其他会话在 api/client.ts 补齐。 */
export async function putOrganizerPatch(
  patch: Record<string, unknown>,
  version: string | undefined,
): Promise<SnapshotWriteResult> {
  const method = (api as unknown as {
    putOrganizer?: (patch: Record<string, unknown>, version: string | undefined) => Promise<SnapshotWriteResult>;
  }).putOrganizer;
  if (typeof method !== 'function') throw new Error('当前版本不支持保存成员偏好');
  return method.call(api, patch, version);
}

const LS_DAILY_SEG = 'personal-health-daily-seg-v1';

/** 最近分段记忆键：同时包含当前数据空间与当前成员，切换任一后互不影响。 */
export function dailySegStorageKey(): string {
  const workspace = getWorkspace();
  const workspaceId = workspace?.id || 'default';
  const profileId = getActiveProfile() || 'default';
  return `${LS_DAILY_SEG}:${encodeURIComponent(workspaceId)}:${encodeURIComponent(profileId)}`;
}

export const todayStr = () => new Date().toISOString().slice(0, 10);

export function isValidDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

export function addDays(date: string, offset: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + offset));
  return dt.toISOString().slice(0, 10);
}

/** 从起始日期生成连续的 count 天；日期非法或数量无效时返回空数组。 */
export function consecutiveDates(start: string, count: number): string[] {
  if (!isValidDate(start) || !Number.isInteger(count) || count < 1 || count > 31) return [];
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) out.push(addDays(start, i));
  return out;
}
