// 云端 / 本地两套运行配置的公共类型。
// 注意：这里只描述「运行形态」，不承载任何健康数据或长期密钥。

export type RunMode = 'cloud' | 'local';
export type AiProvider = 'cloud' | 'local';

/** WorkBuddy 浏览器 SDK 下发的公开配置。publishableKey 按 Origin 校验，不是可调用密钥。 */
export interface WorkBuddyPublicConfig {
  endpoint: string;
  oauthRelayBaseUrl: string;
  publishableKey: string;
}

export interface RuntimeConfig {
  mode: RunMode;
  /** 这套运行形态下默认使用的 AI 提供方；用户仍可在设置页显式覆盖。 */
  defaultAiProvider: AiProvider;
  /** 云端 SDK 公开配置；本地运行为 null，表示完全不启用云端客户端。 */
  publicConfig: WorkBuddyPublicConfig | null;
  /** WorkBuddy 统一登录入口是否可用（本地发布域名未注册，必须关闭）。 */
  cloudLoginEnabled: boolean;
  /** 本机后端地址：浏览器请求仍走同源；Vite dev server 用它配 /api、/files 代理。 */
  backendProxy: string;
  /** 云服务应用标识，仅用于记录与部署时复用，不参与前端鉴权。 */
  applicationId: string;
  /** 当前形态下云端能力不可用时的统一提示。 */
  cloudUnavailableHint: string;
}
