import type { RuntimeConfig } from './types';

// 云服务运行配置：只在 WorkBuddy 发布链接下生效。
// endpoint / publishableKey / oauthRelayBaseUrl 来自云服务 enable_llm 下发的 publicConfig。
// publishableKey 是公开标识，服务端按发布域名精确校验 Origin；不要把任何私密密钥写进这个文件。
export const cloudConfig: RuntimeConfig = {
  mode: 'cloud',
  defaultAiProvider: 'cloud',
  publicConfig: {
    endpoint: 'https://health-archive-01385.app.workbuddy.host',
    oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
    publishableKey: 'wbpk_e232OYYlKf0MhBKxzNAeGJ_ovmtoC5VH18XlgbdlFDnZJ0hb9KWT2dj',
  },
  cloudLoginEnabled: true,
  // 云端前端与 API 同源，不需要本地代理地址。
  backendProxy: '',
  applicationId: 'wbapp_e232OYYlKf0MhBKxzNAeGJ',
  cloudUnavailableHint: '当前云端配置不可用，请在「设置 → 模型连接」改用本机模型服务。',
};
