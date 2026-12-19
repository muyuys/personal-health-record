// 云端 LLM 的登录/模型门禁提示：未登录时引导登录；无可用模型时给出说明。
// 各 AI 功能在调用云端 SDK 前渲染它，local 模式不渲染。
import { Icon } from './icons';
import { cloudSdkAvailable, cloudUnavailableHint } from '../config';

interface Props {
  ready: boolean;
  signedIn: boolean;
  hasModel: boolean;
  busy?: boolean;
  onSignIn: () => void;
}

export function AiCloudGate({ ready, signedIn, hasModel, busy, onSignIn }: Props) {
  if (!cloudSdkAvailable) return (
    <div className="notice notice--info" style={{ margin: 0 }}>
      <Icon name="info" />
      <p>{cloudUnavailableHint}</p>
    </div>
  );
  if (!ready) return <p className="hint" style={{ margin: 0 }}>正在检查 WorkBuddy 登录状态…</p>;
  if (!signedIn) return (
    <div className="notice notice--info" style={{ margin: 0 }}>
      <Icon name="info" />
      <p>云端免密钥模型需要先登录 WorkBuddy。登录后即可使用 AI 识别与问答，无需自己配置密钥。</p>
      <button className="btn btn-secondary" type="button" disabled={busy} onClick={onSignIn}>登录 WorkBuddy</button>
    </div>
  );
  if (!hasModel) return (
    <p className="hint" style={{ margin: 0, color: 'var(--st-warn, #A9752F)' }}>
      当前账号没有可用的云端模型，请稍后重试或在 WorkBuddy 控制台确认模型权限。
    </p>
  );
  return null;
}

export function aiBusyHint(actionLabel: string): string {
  return `${actionLabel}（WorkBuddy 云端模型）…`;
}
