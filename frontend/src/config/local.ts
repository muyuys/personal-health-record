import type { RuntimeConfig } from './types';

// 本地运行配置：127.0.0.1 + Vite dev + FastAPI/旧 server。
// 这里刻意不放 WorkBuddy endpoint / publishableKey：本机 AI 走 Magpie / 自定义 API，
// 那部分连接参数属于本机模型服务，由后端 data/ai_config.json 与环境变量管理。
export const localConfig: RuntimeConfig = {
  mode: 'local',
  defaultAiProvider: 'local',
  publicConfig: null,
  cloudLoginEnabled: false,
  // Vite 把 /api、/files 代理到这里；可用 HEALTH_API_BASE 环境变量覆盖。
  backendProxy: 'http://127.0.0.1:8001',
  applicationId: '',
  cloudUnavailableHint:
    '本地运行未启用 WorkBuddy 免密钥登录；请使用本机 Magpie / 自定义 API，或在 WorkBuddy 发布链接下打开。',
};
