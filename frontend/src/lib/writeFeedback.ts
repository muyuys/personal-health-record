import { SnapshotConflictError } from '../api/snapshotConflict';
import { toast } from '../components/Modal';

export function showWriteError(error: unknown) {
  if (error instanceof SnapshotConflictError) return;
  toast(error instanceof Error ? error.message : '保存失败，请重试。');
}
