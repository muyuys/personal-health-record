import { cloudConfig } from './cloud';
import { localConfig } from './local';
import type { RunMode, RuntimeConfig } from './types';

export type { AiProvider, RunMode, RuntimeConfig, WorkBuddyPublicConfig } from './types';

const CLOUD_HOST = /(^|\.)(app\.workbuddy\.host|workbuddy\.link)$/i;

/** 发布域名自动选中云端配置；其它地址（含 127.0.0.1）选中本地配置。可用构建变量强制覆盖。 */
function detectRunMode(): RunMode {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const explicit = env?.VITE_HEALTH_RUN_MODE;
  if (explicit === 'cloud' || explicit === 'local') return explicit;
  if (typeof location !== 'undefined' && CLOUD_HOST.test(location.hostname)) return 'cloud';
  return 'local';
}

export const runMode: RunMode = detectRunMode();
export const activeConfig: RuntimeConfig = runMode === 'cloud' ? cloudConfig : localConfig;
export const cloudSdkAvailable: boolean =
  activeConfig.cloudLoginEnabled && !!activeConfig.publicConfig;
export const cloudUnavailableHint: string = activeConfig.cloudUnavailableHint;
