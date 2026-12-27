const unavailable = { modelSettings: false, ai: false, ocr: false, backup: false, workspaceSwitch: false, localFileAccess: false };
type Capabilities = typeof unavailable;

type Status = 'checking' | 'connected' | 'unconfigured' | 'unauthorized' | 'unreachable';
type Failure = Exclude<Status, 'checking' | 'connected'>;

export class RuntimeError extends Error {
  constructor(readonly reason: Failure) {
    super(reason === 'unauthorized' ? '没有档案访问权限' : '档案服务不可用');
  }
}

interface RunningWorkspace {
  id: string;
  name: string;
  capabilities: Capabilities;
  controller: AbortController;
}

let status: Status = 'checking';
let workspace: RunningWorkspace | null = null;
const listeners = new Set<() => void>();

export function subscribeRuntime(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const getRuntimeStatus = () => status;
export const getWorkspace = () => workspace;
export const getCapabilities = () => workspace?.capabilities ?? unavailable;

export function setRuntimeStatus(next: Status) {
  if (next !== 'connected') {
    workspace?.controller.abort();
    workspace = null;
  }
  status = next;
  listeners.forEach((listener) => listener());
}

export async function loadRuntime(signal: AbortSignal) {
  const response = await fetch('/api/runtime', { cache: 'no-store', signal });
  if (response.status === 401 || response.status === 403) throw new RuntimeError('unauthorized');
  if (!response.ok) throw new RuntimeError('unreachable');
  const result = await response.json();
  if (result?.workspace?.connected === false) throw new RuntimeError('unconfigured');
  if (result?.workspace?.connected !== true || typeof result.workspace.id !== 'string' || !result.workspace.id.trim()) {
    throw new RuntimeError('unreachable');
  }
  const capabilities: Capabilities = {
    modelSettings: result.capabilities?.modelSettings === true,
    ai: result.capabilities?.ai === true,
    ocr: result.capabilities?.ocr === true,
    backup: result.capabilities?.backup === true,
    workspaceSwitch: result.capabilities?.workspaceSwitch === true,
    localFileAccess: result.capabilities?.localFileAccess === true,
  };
  workspace = {
    id: result.workspace.id,
    name: typeof result.workspace.name === 'string' ? result.workspace.name : '',
    capabilities,
    controller: new AbortController(),
  };
}
