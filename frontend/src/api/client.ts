// 统一 API 封装。
// 关键修复（对应 app.core.js:855 缺陷）：所有写操作都返回 Promise，
// 调用方必须 await 到真实结果，失败抛错——不再「发起即返回 true」。

import { ConflictError, type Visit, type WriteResult, type Snapshot, type OriginalsItem } from './types';
import { profileHeaders, withProfileQuery } from './profile';
import { getWorkspace, RuntimeError, setRuntimeStatus } from './runtime';
import { SnapshotConflictError, hasSnapshotConflict, reportSnapshotConflict } from './snapshotConflict';

const BASE = ''; // 走 vite 代理同源；如需跨域可在 vite.config.ts 配 proxy

async function request<T>(path: string, init?: RequestInit, options: { snapshotWrite?: boolean; preserveConnection?: boolean } = {}): Promise<T> {
  const workspace = getWorkspace();
  if (!workspace) throw new RuntimeError('unreachable');
  const { capabilities } = workspace;
  const optional = path.startsWith('/api/ai/') || path.startsWith('/api/mcp/');
  const required =
    path === '/api/ai/config' ? 'modelSettings' :
    path === '/api/ai/parse' ? 'ocr' :
    path.startsWith('/api/ai/') ? 'ai' :
    path.startsWith('/api/mcp/') ? 'localFileAccess' :
    path.startsWith('/api/import') ? 'backup' : null;
  if (required && !capabilities[required]) throw new Error('此部署未启用该功能');

  const headers = new Headers(init?.headers);
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  for (const [key, value] of Object.entries(profileHeaders())) headers.set(key, value);
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      ...init,
      headers,
      cache: 'no-store',
      signal: workspace.controller.signal,
    });
  } catch (error) {
    if (!optional && !options.preserveConnection && workspace === getWorkspace()) setRuntimeStatus('unreachable');
    throw error;
  }
  if (workspace !== getWorkspace()) throw new RuntimeError('unreachable');
  if (res.status === 401 || res.status === 403 || (!optional && !options.preserveConnection && res.status === 503)) {
    const reason = res.status === 503 ? 'unreachable' : 'unauthorized';
    setRuntimeStatus(reason);
    throw new RuntimeError(reason);
  }
  if (res.status === 409 || res.status === 428) {
    if (options.snapshotWrite) {
      reportSnapshotConflict();
      throw new SnapshotConflictError();
    }
    const body = await res.json().catch(() => ({}));
    throw new ConflictError(body?.detail || '数据已被其他修改更新', body?.current);
  }
  if (!res.ok) {
    const body = res.status < 500 ? await res.json().catch(() => ({})) : {};
    const message = typeof body?.detail === 'string' ? body.detail : body?.error;
    throw new Error(typeof message === 'string' ? message : `请求失败（${res.status}）`);
  }
  if (res.status === 204) return undefined as T;
  const result = await res.json();
  if (workspace !== getWorkspace()) throw new RuntimeError('unreachable');
  return result as T;
}

export type StandardExportFormat = 'sqlite' | 'csv';

export interface StandardArchivePreview {
  code: string;
  counts: Record<string, number>;
}

export interface StandardMemberPreview {
  code: string;
  name: string;
  relation?: string;
  snapshotVersion: string;
  attachmentCount: number;
  attachments: { reports: number; dietDays: number; total: number };
}

export interface StandardArchivePreviewResult {
  format: string;
  codeLabel: string;
  archives: StandardArchivePreview[];
  members: StandardMemberPreview[];
}

export interface StandardImportMapping {
  sourceCode: string;
  targetCode: string;
  targetName?: string;
  targetRelation?: string;
  expectedVersion?: string;
}

export interface StandardImportResult {
  results?: { targetName?: string; counts?: Record<string, number> }[];
  [key: string]: unknown;
}

export interface RecoveryItem {
  id: string;
  at: number;
  action: string;
  counts: Record<string, number>;
}

export interface RecoveryVerifyResult {
  ok: boolean;
  missing: number;
  counts: Record<string, number>;
}

export interface MemberProfile {
  id: string;
  name: string;
  relation?: string;
}

export interface SnapshotWriteResult { ok: boolean; snapshotVersion?: string; recoveryId?: string }

export interface VisitExtractMedication {
  name: string;
  dose: string;
  frequency: string;
  raw: string;
}

export interface VisitExtractResult {
  ok?: boolean;
  diagnosis: string;
  exams: string[];
  medications: VisitExtractMedication[];
  followUp: string;
  sourceText: string;
  engine?: string;
  reviewRequired?: boolean;
  ms?: number;
}

function hasSnapshotVersion(version: unknown): version is string {
  return typeof version === 'string' && version.trim() !== '';
}

function putSnapshotRows<T extends SnapshotWriteResult>(path: string, payload: unknown, version: string | undefined, method: 'PUT' | 'POST' = 'PUT') {
  if (!hasSnapshotVersion(version)) {
    reportSnapshotConflict();
    return Promise.reject(new SnapshotConflictError('缺少档案版本，本次写入未保存，当前输入已保留。请读取最新档案后再保存。'));
  }
  if (hasSnapshotConflict()) return Promise.reject(new SnapshotConflictError());
  return request<T>(path, {
    method,
    headers: { 'X-Health-Version': version },
    body: JSON.stringify(payload),
  }, { snapshotWrite: true });
}

// Follow-up writes must use the revision returned by the first write.
export function nextSnapshotVersion(previous: string | undefined, result: SnapshotWriteResult) {
  if (!hasSnapshotVersion(previous)) {
    reportSnapshotConflict();
    throw new SnapshotConflictError('缺少上一步写入版本，请读取最新档案后核对已保存的内容。');
  }
  const next = result?.snapshotVersion;
  if (!hasSnapshotVersion(next)) {
    reportSnapshotConflict();
    throw new SnapshotConflictError('服务未返回写入版本，请读取最新档案后核对已保存的内容。');
  }
  return next;
}

export const api = {
  health: () => request<{ backups: string[]; exportDue: boolean }>('/api/health'),
  // 读取
  listVisits: () => request<Visit[]>('/api/visits'),
  getVisit: (id: string) => request<Visit>(`/api/visits/${encodeURIComponent(id)}`),

  // 逐条写（带 expected_revision 做乐观并发控制）
  createVisit: (v: Omit<Visit, 'id' | 'createdAt' | 'revision'>) =>
    request<WriteResult<Visit>>('/api/visits', {
      method: 'POST',
      body: JSON.stringify(v),
    }),

  updateVisit: (v: Visit) =>
    request<WriteResult<Visit>>(`/api/visits/${encodeURIComponent(v.id)}`, {
      method: 'PUT',
      body: JSON.stringify({ ...v, expected_revision: v.revision ?? 0 }),
    }),

  deleteVisit: (id: string, expectedRevision: number) =>
    request<void>(
      `/api/visits/${encodeURIComponent(id)}?expected_revision=${expectedRevision}`,
      { method: 'DELETE' },
    ),

  // ---- 成员快照和批量写入 ----
  getAll: (preserveConnection = false) => request<Snapshot>('/api/all', undefined, { preserveConnection }),
  getOriginals: () => request<OriginalsItem[]>('/api/originals'),
  labsAnalytes: () =>
    request<{ analytes: { id: string; name: string; category: string; baseUnit: string; aliases: string[]; conversions: { from: string; factor: number; offset: number }[]; note?: string }[] }>('/api/labs/analytes'),
  labsUnmapped: () =>
    request<{ items: { name: string; count: number; units: string[]; category: string }[] }>('/api/labs/unmapped'),
  labsMap: (name: string, analyteId: string) =>
    request<{ ok: boolean }>('/api/labs/map', { method: 'POST', body: JSON.stringify({ name, analyteId }) }),
  importBackup: (data: unknown, version: string | undefined) =>
    putSnapshotRows<SnapshotWriteResult & { labs: number; reports: number }>('/api/import', data, version, 'POST'),
  // ---- 写前历史与恢复（本机备份）----
  recoveryList: () =>
    request<{ items: RecoveryItem[] }>('/api/recovery', undefined, { preserveConnection: true }),
  verifyRecovery: (id: string) =>
    request<RecoveryVerifyResult>('/api/recovery/verify', {
      method: 'POST',
      body: JSON.stringify({ id }),
    }, { preserveConnection: true }),
  restoreRecovery: (id: string, version: string | undefined) =>
    putSnapshotRows<SnapshotWriteResult>('/api/recovery/restore', { id, confirm: true }, version, 'POST'),
  // 仅当前成员档案的 JSON 备份（含当前成员的报告照片，不含其他成员）
  exportUrl: () => withProfileQuery(BASE + '/api/export'),
  // 标准格式整包（ZIP 下载）：包含全部成员档案；正文可能含姓名、身份资料等个人信息；不含报告照片
  exportStandardUrl: (format: StandardExportFormat) => `${BASE}/api/export/standard?format=${format}`,
  previewStandard: (data: { fileBase64: string; format: StandardExportFormat }) =>
    request<StandardArchivePreviewResult>(
      '/api/import/standard/preview', { method: 'POST', body: JSON.stringify(data) },
    ),
  importStandard: (data: {
    fileBase64: string; format: StandardExportFormat;
    mappings: StandardImportMapping[];
    mode: 'merge' | 'replace';
    targetVersions?: Record<string, string>;
  }) => request<StandardImportResult>('/api/import/standard', { method: 'POST', body: JSON.stringify(data) }),

  // 整表替换：键名与后端路由一一对应
  putTable: <T = unknown>(table: string, rows: T[], version: string | undefined) =>
    putSnapshotRows<SnapshotWriteResult & { n: number }>(`/api/${table}`, rows, version),
  putReportBundle: (
    payload: {
      reports?: unknown[];
      labs?: unknown[];
      visitLink?: { visitId: string; reportIds: string[] };
      organizerPatch?: Record<string, unknown>;
    },
    version: string | undefined,
  ) =>
    putSnapshotRows<SnapshotWriteResult & { reports?: number; labs?: number; visitLinked?: string }>('/api/reports/bundle', payload, version),
  undoImportBatch: (
    payload: { batchId?: string; addedLabIds?: string[]; restoreLabs?: unknown[]; reportIds?: string[] },
    version: string | undefined,
  ) =>
    putSnapshotRows<SnapshotWriteResult & { removedLabs: number; restoredLabs: number; removedReports: number }>('/api/reports/undo-batch', payload, version, 'POST'),
  putState: (data: { weights?: unknown[]; done?: Record<string, unknown>; body?: unknown; profileOverrides?: Record<string, unknown> }, version: string | undefined) =>
    putSnapshotRows<SnapshotWriteResult>('/api/state', data, version),
  putHistory: (data: Record<string, unknown[]>, version: string | undefined) =>
    putSnapshotRows<SnapshotWriteResult & { n: Record<string, number> }>('/api/history', data, version),
  putIssueStatus: (data: Record<string, unknown>, version: string | undefined) =>
    putSnapshotRows<SnapshotWriteResult & { n: number }>('/api/issue-status', data, version),
  putOrganizer: (patch: Record<string, unknown>, version: string | undefined): Promise<SnapshotWriteResult> =>
    putSnapshotRows<SnapshotWriteResult>('/api/organizer', patch, version),

  // ---- AI / OCR / MCP ----
  ai: {
    status: () => request<any>('/api/ai/status'),
    config: () => request<any>('/api/ai/config'),
    saveConfig: (data: unknown) => request<any>('/api/ai/config', { method: 'POST', body: JSON.stringify(data) }),
    models: (refresh = false) => request<any>(`/api/ai/models${refresh ? '?refresh=1' : ''}`),
    history: () => request<{ messages: any[] }>('/api/ai/history'),
    refs: () => request<{ refs: any[] }>('/api/ai/refs'),
    reset: () => request<any>('/api/ai/reset', { method: 'POST', body: '{}' }),
    chat: (data: { question: string; model: string; refs: { kind: string; id: string }[] }) =>
      request<any>('/api/ai/chat', { method: 'POST', body: JSON.stringify(data) }),
    extractVisit: (text: string) =>
      request<VisitExtractResult>('/api/ai/visit-extract', { method: 'POST', body: JSON.stringify({ text }) }),
    parse: (dataUrl: string) => {
      // dataURL（data:image/jpeg;base64,XXXX）→ 原始二进制字节，后端按 magic 识别图片类型
      let body: BodyInit = dataUrl;
      const m = /^data:[^;]+;base64,(.*)$/s.exec(dataUrl);
      if (m) {
        const bin = atob(m[1]);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        body = bytes;
      }
      return request<any>('/api/ai/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body,
      });
    },
    meal: (dataUrl: string) => {
      // 饮食照片 → 热量范围与营养素估算（同上：dataURL 转二进制字节）
      let body: BodyInit = dataUrl;
      const m = /^data:[^;]+;base64,(.*)$/s.exec(dataUrl);
      if (m) {
        const bin = atob(m[1]);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        body = bytes;
      }
      return request<any>('/api/ai/meal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body,
      });
    },
    mcpConfig: () => request<any>('/api/mcp/config'),
    profiles: () => request<{ profiles: MemberProfile[] }>('/api/profiles'),
    saveProfile: (data: { id?: string; name: string; relation?: string }) =>
      request<any>('/api/profiles', { method: 'POST', body: JSON.stringify(data) }),
  },
  backup: {
    status: () => request<any>('/api/backup/status'),
    saveSettings: (payload: { autoEnabled?: boolean; retentionDays?: number; maxBackups?: number; targetDir?: string }) =>
      request<any>('/api/backup/settings', { method: 'PUT', body: JSON.stringify(payload) }),
    create: (payload?: { password?: string; note?: string; targetDir?: string }) =>
      request<any>('/api/backup/create', { method: 'POST', body: JSON.stringify(payload || {}) }),
    verify: (payload: { filename?: string; fileBase64?: string; password?: string }) =>
      request<any>('/api/backup/verify', { method: 'POST', body: JSON.stringify(payload) }),
    previewRestore: (payload: { filename?: string; fileBase64?: string; password?: string }) =>
      request<any>('/api/backup/preview-restore', { method: 'POST', body: JSON.stringify(payload) }),
    restore: (payload: { filename?: string; fileBase64?: string; password?: string }) =>
      request<any>('/api/backup/restore', { method: 'POST', body: JSON.stringify(payload) }),
    downloadUrl: (filename: string) => `/api/backup/download/${encodeURIComponent(filename)}`,
  },
  maintenance: {
    summary: () => request<any>('/api/maintenance/summary'),
    cleanOrphans: (filenames: string[]) =>
      request<any>('/api/maintenance/clean-orphans', { method: 'POST', body: JSON.stringify({ filenames }) }),
  },
};
