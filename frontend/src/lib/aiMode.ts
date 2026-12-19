// AI 提供方：cloud = WorkBuddy 云服务免密钥 LLM（需登录）；
// local = 本机 Magpie / 自定义 API（沿用后端 /api/ai/parse|meal|chat）。
// 默认提供方由当前运行配置决定：云端配置默认 cloud，本地配置默认 local。
// 用户显式选择过就尊重选择；但本地运行没有云端 SDK 配置时不能误用 cloud。
import { activeConfig, cloudSdkAvailable, type AiProvider } from '../config';

export type { AiProvider } from '../config';

const LS_KEY = 'health-ai-provider';

export function getAiProvider(): AiProvider {
  try {
    const saved = localStorage.getItem(LS_KEY);
    if (saved === 'cloud' || saved === 'local') {
      if (saved === 'cloud' && !cloudSdkAvailable) return 'local';
      return saved;
    }
  } catch { /* 隐私模式下按当前配置默认 */ }
  return activeConfig.defaultAiProvider;
}

export function setAiProvider(v: AiProvider): void {
  try { localStorage.setItem(LS_KEY, v); } catch { /* 隐私模式下忽略 */ }
}
