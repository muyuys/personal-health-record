// 统一 API 封装。
// 关键修复（对应 app.core.js:855 缺陷）：所有写操作都返回 Promise，
// 调用方必须 await 到真实结果，失败抛错——不再「发起即返回 true」。

import { ConflictError, type Visit, type WriteResult, type Snapshot, type OriginalsItem } from './types';
import { profileHeaders, withProfileQuery } from './profile';

const BASE = ''; // 走 vite 代理同源；如需跨域可在 vite.config.ts 配 proxy

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(BASE + path, {
    headers: {
      'Content-Type': 'application/json',
      ...profileHeaders(),
      ...(init?.headers || {}),
    },
    ...init,
  });
  if (res.status === 409) {
    const body = await res.json().catch(() => ({}));
    throw new ConflictError(body?.detail || '数据已被其他修改更新', body?.current);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`请求失败 ${res.status} ${res.statusText} ${text}`.trim());
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export interface HealthStatus {
  ok: boolean;
  service?: string;
  db?: string;
  root?: string;
  ready?: boolean;
  engine?: string;
  local?: boolean;
  connectionLabel?: string;
  dataNotice?: string;
  backupDir?: string;
  backups?: string[];
  lastExportAt?: number | null;
  exportDue?: boolean;
  error?: string;
}

export const api = {
  // 健康检查与运行态富状态
  health: () => request<HealthStatus>('/api/health'),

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

  // ---- 快照 / 整表替换（迁移期：非就诊模块用，与旧 server 数据层一致） ----
  getAll: () => request<Snapshot>('/api/all'),
  getOriginals: () => request<OriginalsItem[]>('/api/originals'),
  labsAnalytes: () =>
    request<{ analytes: { id: string; name: string; category: string; baseUnit: string; aliases: string[]; conversions: { from: string; factor: number; offset: number }[]; note?: string }[] }>('/api/labs/analytes'),
  labsUnmapped: () =>
    request<{ items: { name: string; count: number; units: string[]; category: string }[] }>('/api/labs/unmapped'),
  labsMap: (name: string, analyteId: string) =>
    request<{ ok: boolean }>('/api/labs/map', { method: 'POST', body: JSON.stringify({ name, analyteId }) }),
  importBackup: (data: unknown) =>
    request<{ ok: boolean; labs: number; reports: number }>('/api/import', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  exportUrl: () => withProfileQuery(BASE + '/api/export'),
  // 标准格式整包（匿名，按档案码）：SQLite / CSV，均为 ZIP 下载
  exportStandardUrl: (format: 'sqlite' | 'csv') => `${BASE}/api/export/standard?format=${format}`,
  previewStandard: (data: { fileBase64: string; format: 'sqlite' | 'csv' }) =>
    request<{ format: string; codeLabel: string; archives: { code: string; counts: Record<string, number> }[] }>(
      '/api/import/standard/preview', { method: 'POST', body: JSON.stringify(data) },
    ),
  importStandard: (data: {
    fileBase64: string; format: 'sqlite' | 'csv';
    mappings: { sourceCode: string; targetCode: string; targetName?: string; targetRelation?: string }[];
    mode: 'merge' | 'replace';
  }) => request<any>('/api/import/standard', { method: 'POST', body: JSON.stringify(data) }),

  // 整表替换：键名与后端路由一一对应
  putTable: <T = unknown>(table: string, rows: T[]) =>
    request<{ ok: boolean; n: number }>(`/api/${table}`, {
      method: 'PUT',
      body: JSON.stringify(rows),
    }),
  putState: (data: { weights?: unknown[]; done?: Record<string, unknown>; body?: unknown; profileOverrides?: Record<string, unknown> }) =>
    request<{ ok: boolean }>('/api/state', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  putHistory: (data: Record<string, unknown[]>) =>
    request<{ ok: boolean; n: Record<string, number> }>('/api/history', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  putIssueStatus: (data: Record<string, unknown>) =>
    request<{ ok: boolean; n: number }>('/api/issue-status', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  // ---- AI / OCR / MCP（复用旧 health_features.py，语义同旧 featureAPI=POST 返回 json） ----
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
    // ---- WorkBuddy 云端免密钥 LLM：模型调用在前端 SDK，这里只取提示词/上下文并回传解析 ----
    tasks: () => request<Record<string, string>>('/api/ai/tasks'),
    finish: (kind: 'report' | 'meal' | 'visit', answer: string) =>
      request<any>(`/api/ai/finish/${kind}`, { method: 'POST', body: JSON.stringify({ answer }) }),
    context: (data: { question: string; refs?: { kind: string; id: string }[] }) =>
      request<{ question: string; sources: any[]; messages: any[] }>('/api/ai/context', {
        method: 'POST', body: JSON.stringify(data),
      }),
    finishChat: (data: { question: string; answer: string; model?: string; refs?: { kind: string; id: string }[] }) =>
      request<any>('/api/ai/finish-chat', { method: 'POST', body: JSON.stringify(data) }),
    mcpConfig: () => request<any>('/api/mcp/config'),
    profiles: () => request<{ profiles: any[] }>('/api/profiles'),
    saveProfile: (data: { id?: string; name: string; relation?: string }) =>
      request<any>('/api/profiles', { method: 'POST', body: JSON.stringify(data) }),
  },
};
