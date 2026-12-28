// 就诊草稿离开守卫：登记当前受保护的编辑表单，
// 在站内跳转、浏览器返回和切换成员改动 URL/活动成员前统一请求确认。
// 不持久化任何草稿内容，只保存内存中的回调。

export interface LeaveGuard {
  /** 是否仍有未保存的改动（推荐直接读取 ref，避免异步状态滞后） */
  isDirty: () => boolean;
  /** 请求离开确认；只有用户明确放弃时才调用 proceed */
  requestLeave: (proceed: () => void) => void;
}

let activeGuard: LeaveGuard | null = null;

/** 注册当前离开守卫；返回清理函数，组件卸载时注销。 */
export function registerLeaveGuard(guard: LeaveGuard): () => void {
  activeGuard = guard;
  return () => {
    if (activeGuard === guard) activeGuard = null;
  };
}

/** 当前是否存在有未保存改动的守卫。 */
export function hasUnsavedDraft(): boolean {
  return !!activeGuard && activeGuard.isDirty();
}

/**
 * 尝试离开：无守卫或无改动时直接执行 proceed 并返回 true；
 * 有未保存草稿时交给守卫弹确认并返回 false，只有明确放弃后才会执行 proceed。
 */
export function leaveWithConfirm(proceed: () => void): boolean {
  const guard = activeGuard;
  if (!guard || !guard.isDirty()) {
    proceed();
    return true;
  }
  guard.requestLeave(proceed);
  return false;
}
