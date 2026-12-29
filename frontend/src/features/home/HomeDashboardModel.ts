// 首页关注事项派生模型：纯 TypeScript，无第三方依赖，不访问 localStorage。
import type { Lab, Report, Snapshot } from '../../api/types';
import { openTodos, todayISO } from '../../lib/todos';
import {
  compareReportWithPrevious,
  deriveFollowUpStatus,
  parseFollowUpPlans,
  type LabDeltaItem,
} from '../todos/followUpModel';

export function buildTodayAttention(
  data: Snapshot,
  today: string = todayISO(),
): {
  pendingFollowUps: number;
  overdueFollowUps: number;
  pendingConfirmCount: number;
  openTodoCount: number;
} {
  const plans = parseFollowUpPlans(data.organizer ? data.organizer.followUps : undefined);
  let pendingFollowUps = 0;
  let overdueFollowUps = 0;
  let pendingConfirmCount = 0;
  for (const plan of plans) {
    const status = deriveFollowUpStatus(plan, today);
    if (status === 'overdue') {
      pendingFollowUps += 1;
      overdueFollowUps += 1;
    } else if (status === 'scheduled') {
      pendingFollowUps += 1;
    } else if (status === 'pending_confirm') {
      pendingConfirmCount += 1;
    }
  }
  return {
    pendingFollowUps,
    overdueFollowUps,
    pendingConfirmCount,
    openTodoCount: openTodos(data).length,
  };
}

export function buildRecentLabChanges(
  labs: Lab[],
  reports: Report[],
  limit: number = 5,
): LabDeltaItem[] {
  if (!Number.isFinite(limit) || limit <= 0) return [];
  const max = Math.floor(limit);
  const sorted = reports.slice().sort((a, b) => {
    const dateCmp = String(b.date || '').localeCompare(String(a.date || ''));
    if (dateCmp !== 0) return dateCmp;
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
  for (const report of sorted) {
    const hasNumeric = labs.some(
      (l) => l.reportId === report.id && l.value !== null && Number.isFinite(l.value),
    );
    if (!hasNumeric) continue;
    return compareReportWithPrevious(report.id, labs, reports).slice(0, max);
  }
  return [];
}
