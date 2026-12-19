// WorkBuddy 云服务免密钥 LLM 客户端。
// 公开配置来自云服务激活后下发的 publicConfig（publishableKey 本身无权限，
// 服务端按 Origin 精确校验，可随前端发布）。长生命周期密钥永不进前端。
//
// 领域规则（提示词 / 解析 / 落库）不在这里：提示词由后端 /api/ai/tasks 下发，
// 模型原始文本回传 /api/ai/finish/* 由后端按既有规则解析，问答上下文走
// /api/ai/context + /api/ai/finish-chat。本模块只负责「登录 + 流式调用 + 取模型」。
import {
  createWorkBuddyCloud,
  CloudOpenAIError,
  type PublicLLMModel,
  type ChatCompletionRequestMessage,
} from '@tencent-ai/workbuddy-cloud-sdk';
import {
  activeConfig,
  cloudSdkAvailable,
  cloudUnavailableHint,
} from '../config';

export type { PublicLLMModel };

// 云端 SDK 只在 cloud.ts 的配置生效时创建；本地运行根本不实例化客户端。
let client: ReturnType<typeof createWorkBuddyCloud> | null = null;
function sdk(): ReturnType<typeof createWorkBuddyCloud> {
  if (!cloudSdkAvailable || !activeConfig.publicConfig) throw new Error(cloudUnavailableHint);
  if (!client) client = createWorkBuddyCloud(activeConfig.publicConfig);
  return client;
}

export type ImageTask = 'report' | 'meal' | 'visit';

/** 会话是否已建立。authenticated 模式下未登录调用会得到 login_required。 */
export async function isSignedIn(): Promise<boolean> {
  if (!cloudSdkAvailable) return false;
  try {
    const r = await sdk().auth.getSession();
    return !r.error && !!r.data;
  } catch {
    return false;
  }
}

/** 启动 WorkBuddy 统一登录。redirectTo 用当前站点根，登录后由前端路由恢复页面。 */
export async function signIn(): Promise<void> {
  if (!cloudSdkAvailable || !activeConfig.cloudLoginEnabled) throw new Error(cloudUnavailableHint);
  const redirectTo = location.origin + location.pathname;
  const r = await sdk().auth.signInWithOAuth({ provider: 'workbuddy', redirectTo });
  if (r.error) throw new Error(r.error.message || '登录失败，请重试');
  if (r.data?.url) location.assign(r.data.url);
}

export async function signOut(): Promise<void> {
  if (!cloudSdkAvailable) return;
  await sdk().auth.signOut();
}

/** 落地页回调兑换会话；返回是否为一次 WorkBuddy 回调（用于是否清理 URL 参数）。 */
export async function handleCallback(): Promise<boolean> {
  if (!cloudSdkAvailable) return false;
  const r = await sdk().auth.handleWorkBuddyCallback();
  if (r.data) {
    const u = new URL(location.href);
    ['code', 'state', 'provider'].forEach((k) => u.searchParams.delete(k));
    history.replaceState(null, '', u.toString());
    return true;
  }
  return false;
}

/** 可取模型列表。disabled 的模型不可选；空列表需显式处理。 */
export async function listModels(): Promise<PublicLLMModel[]> {
  if (!cloudSdkAvailable) return [];
  const all = await sdk().llm.models.list();
  return all.filter((m) => m.disabled !== true && m.enabled !== false);
}

export function modelLabel(m: PublicLLMModel): string {
  return m.name || m.id;
}

/** 把图片 dataURL 转成 SDK 的 image_url 内容块。 */
function imagePart(dataUrl: string) {
  return { type: 'image_url' as const, image_url: { url: dataUrl } };
}

export interface ChatResult {
  text: string;
  usage?: { total_tokens?: number };
}

/**
 * 单轮流式调用，收集全部文本后返回。非流式不受支持，故一律 stream:true。
 * 每条消息都必须以应用自有的 system 消息开头（SDK/网关强制）。
 */
export async function chat(
  model: string,
  messages: ChatCompletionRequestMessage[],
  opts: { json?: boolean; signal?: AbortSignal; conversationId?: string } = {},
): Promise<ChatResult> {
  let text = '';
  let usage: { total_tokens?: number } | undefined;
  for await (const chunk of sdk().llm.chat.completions.create({
    model,
    messages,
    stream: true,
    response_format: opts.json ? { type: 'json_object' } : undefined,
    stream_options: { include_usage: true },
    signal: opts.signal,
    conversationId: opts.conversationId,
  })) {
    const delta = chunk.choices?.[0]?.delta;
    if (delta?.content) text += delta.content;
    if (chunk.usage) usage = { total_tokens: chunk.usage.total_tokens };
  }
  if (!text.trim()) throw new Error('模型没有返回内容，请稍后重试');
  return { text, usage };
}

/** 图片任务：用后端下发的提示词，把图片交给模型，返回原始文本（后端再解析）。 */
export async function runImageTask(
  task: ImageTask,
  systemPrompt: string,
  dataUrl: string,
  model: string,
  opts: { signal?: AbortSignal } = {},
): Promise<string> {
  const userHint = task === 'report' ? '解析这份报告，保留原始信息并结构化检验项。'
    : task === 'meal' ? '估算这顿餐的热量和营养素。'
      : '把这张病历/医嘱里写明的信息转写到字段里，没写的留空。';
  const messages: ChatCompletionRequestMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: [
      { type: 'text', text: userHint },
      imagePart(dataUrl),
    ] },
  ];
  const r = await chat(model, messages, { json: true, signal: opts.signal });
  return r.text;
}

/** 供 UI 把云端错误码翻译成中文提示；login_required 需引导登录。 */
export function explainError(err: unknown): { message: string; needLogin: boolean } {
  if (err instanceof CloudOpenAIError) {
    const code = String(err.error?.code || '');
    if (code === 'login_required') return { message: '请先点击「登录 WorkBuddy」后再使用 AI 功能', needLogin: true };
    if (code === 'capability_disabled') return { message: '该应用尚未开通 AI 能力，请在 WorkBuddy 控制台开启' , needLogin: false };
    if (code === 'model_not_granted') return { message: '所选模型不可用，请切换其它模型', needLogin: false };
    if (code === 'quota_rate_limited') return { message: '调用过于频繁，请稍后再试', needLogin: false };
    if (code.startsWith('quota_')) return { message: '可用额度不足，请检查账户额度', needLogin: false };
    if (code.startsWith('gateway_') || code.startsWith('model_')) return { message: '模型服务暂时不可用，请稍后重试', needLogin: false };
    if (code.startsWith('auth_')) return { message: '登录状态已失效，请重新登录', needLogin: true };
    return { message: err.error?.message || '模型调用失败，请稍后重试', needLogin: false };
  }
  const message = err instanceof Error ? err.message : String(err || '模型调用失败');
  const needLogin = /login_required|未登录|请先登录/i.test(message);
  return { message, needLogin };
}
