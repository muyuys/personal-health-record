/* Tab-scoped member selection; installed before core storage and derived data. */
'use strict';
const MEMBER_ID = new URL(location.href).searchParams.get('member') || 'default';
const FORCE_LOCAL = new URL(location.href).searchParams.get('offline') === '1';
const OCR_TEST = FORCE_LOCAL && location.protocol === 'file:';
const API = '/api';
let workspace = null;
let appReady = false;
const hasCapability = key => workspace?.capabilities?.[key] === true;
const canUseBackup = () => FORCE_LOCAL || hasCapability('backup');
const canUseOcr = () => OCR_TEST || hasCapability('ocr');

class WorkspaceError extends Error {
  constructor(reason) {
    super('无法访问档案服务');
    this.reason = reason;
  }
}

const memberFetch = window.fetch.bind(window);
const memberWrites = new Set();
async function readRuntime() {
  if (location.protocol === 'file:') throw new WorkspaceError('unconfigured');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await memberFetch('/api/runtime', { cache: 'no-store', signal: controller.signal });
    if (response.status === 401 || response.status === 403) throw new WorkspaceError('unauthorized');
    if (!response.ok) throw new WorkspaceError('unreachable');
    const result = await response.json();
    if (result?.workspace?.connected === false) throw new WorkspaceError('unconfigured');
    if (result?.workspace?.connected !== true || typeof result.workspace.id !== 'string' || !result.workspace.id.trim()) {
      throw new WorkspaceError('unreachable');
    }
    return {
      id: result.workspace.id,
      name: typeof result.workspace.name === 'string' ? result.workspace.name : '',
      capabilities: result.capabilities,
      controller: new AbortController()
    };
  } finally { clearTimeout(timeout); }
}

window.fetch = function(input, init = {}) {
  const url = new URL(input instanceof Request ? input.url : input, location.href);
  if (OCR_TEST && url.origin === 'http://127.0.0.1:8765' &&
      (url.pathname === '/ping' || url.pathname === '/api/ai/parse')) {
    return memberFetch(input, init);
  }
  if (!url.pathname.startsWith('/api/')) return memberFetch(input, init);
  const current = workspace;
  if (!current || url.origin !== location.origin) return Promise.reject(new WorkspaceError('unreachable'));
  const optional = url.pathname.startsWith('/api/ai/') || url.pathname.startsWith('/api/mcp/');
  const required =
    url.pathname === '/api/ai/config' ? 'modelSettings' :
    url.pathname === '/api/ai/parse' ? 'ocr' :
    url.pathname.startsWith('/api/ai/') ? 'ai' :
    url.pathname.startsWith('/api/mcp/') ? 'localFileAccess' :
    url.pathname === '/api/originals' ? 'localFileAccess' :
    /^\/api\/(export|import)(\/|$)/.test(url.pathname) ? 'backup' : null;
  if (required && !hasCapability(required)) return Promise.reject(new Error('此部署未启用该功能'));
  const headers = new Headers(init.headers || (input instanceof Request ? input.headers : undefined));
  headers.set('X-Health-Profile', MEMBER_ID);
  const signal = init.signal ? AbortSignal.any([init.signal, current.controller.signal]) : current.controller.signal;
  const promise = memberFetch(input, { ...init, headers, cache: 'no-store', signal }).then(response => {
    if (current !== workspace) throw new WorkspaceError('unreachable');
    if (response.status === 401 || response.status === 403 || (!optional && response.status === 503)) {
      throw new WorkspaceError(response.status === 503 ? 'unreachable' : 'unauthorized');
    }
    return response;
  }).catch(error => {
    if (current === workspace && appReady && (!optional || error instanceof WorkspaceError)) {
      blockWorkspace(error instanceof WorkspaceError ? error.reason : 'unreachable');
    }
    throw error;
  });
  if (/^(PUT|POST|DELETE|PATCH)$/i.test(init.method || 'GET')) {
    memberWrites.add(promise);
    promise.finally(() => memberWrites.delete(promise)).catch(() => {});
  }
  return promise;
};
if (MEMBER_ID !== 'default') {
  ARCHIVE.issues = [];
  ARCHIVE.timeline = [];
  ARCHIVE.todos = [];
  ARCHIVE.weight = {};
  ARCHIVE.meds = { current: [], history: [], note: '' };
  for (const key of Object.keys(ARCHIVE.profile)) {
    if (key !== 'fields') ARCHIVE.profile[key] = null;
  }
  ARCHIVE.profile.fields = ARCHIVE.profile.fields.map(f => ({ k: f.k, v: '未记录', ok: false }));
}
