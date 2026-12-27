const changes = new EventTarget();
let conflicted = false;

export class SnapshotConflictError extends Error {
  constructor(message = '档案已在别处更新。本次写入未保存，当前输入已保留。') {
    super(message);
    this.name = 'SnapshotConflictError';
  }
}

export function subscribeSnapshotConflict(listener: () => void) {
  changes.addEventListener('change', listener);
  return () => changes.removeEventListener('change', listener);
}

export const hasSnapshotConflict = () => conflicted;

export function reportSnapshotConflict() {
  conflicted = true;
  changes.dispatchEvent(new Event('change'));
}

export function clearSnapshotConflict() {
  conflicted = false;
  changes.dispatchEvent(new Event('change'));
}
