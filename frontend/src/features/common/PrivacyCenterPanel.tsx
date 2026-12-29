// 隐私保护控制面板：一键遮罩、演示模式（合成数据）、自动锁定、脱敏导出、AI 发送前预览与成员独立口令。
import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { useStore } from '../../store/useStore';
import {
  buildSyntheticDemoSnapshot,
  DEFAULT_DESENSITIZE_OPTIONS,
  desensitizeSnapshotForExport,
  getPrivacyState,
  hashPin,
  lockSession,
  setAiPreviewBeforeSend,
  setAutoLockMinutes,
  setDemoMode,
  setPrivacyMask,
  setSessionPin,
  subscribePrivacy,
  type DesensitizeOptions,
} from './privacyMode';

export function PrivacyCenterPanel() {
  const { data, reload } = useStore();
  const [st, setSt] = useState(getPrivacyState);
  const [pinInput, setPinInput] = useState('');
  const [memberPin, setMemberPin] = useState('');
  const [desensitize, setDesensitize] = useState<DesensitizeOptions>(DEFAULT_DESENSITIZE_OPTIONS);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => subscribePrivacy(() => setSt(getPrivacyState())), []);

  const exportDesensitized = () => {
    if (!data) return;
    const cleaned = desensitizeSnapshotForExport(data, desensitize);
    const blob = new Blob([JSON.stringify(cleaned, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `health-archive-desensitized-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setMsg('已按所选脱敏规则导出 JSON 副本（原档案未改动）');
  };

  const saveMemberPin = async () => {
    if (!data) return;
    const h = memberPin.trim() ? hashPin(memberPin.trim()) : '';
    try {
      await api.putOrganizer({ accessPinHash: h }, data.snapshotVersion);
      await reload();
      setMemberPin('');
      setMsg(h ? '已为当前成员设置独立访问口令' : '已清除当前成员访问口令');
    } catch (e) {
      setMsg(e instanceof Error ? e.message : '保存成员访问口令失败');
    }
  };

  const demoSnap = st.demoMode ? buildSyntheticDemoSnapshot() : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="settings-card">
        <div className="setting-row">
          <div>
            <b>一键隐藏敏感信息</b>
            <p>开启后对页面中的姓名、诊断、数值与医院等敏感区域施加模糊遮罩，适合在公共场合查看界面。</p>
          </div>
          <button
            type="button"
            className={`btn btn-mini ${st.masked ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setPrivacyMask(!st.masked)}
          >
            {st.masked ? '已开启遮罩（点击恢复）' : '开启隐私遮罩'}
          </button>
        </div>

        <div className="setting-row">
          <div>
            <b>演示模式（100% 合成数据）</b>
            <p>向他人展示应用功能时使用合成示例档案，不暴露任何真实个人健康数据。</p>
          </div>
          <button
            type="button"
            className={`btn btn-mini ${st.demoMode ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setDemoMode(!st.demoMode)}
          >
            {st.demoMode ? '退出演示模式' : '开启合成演示预览'}
          </button>
        </div>

        {demoSnap ? (
          <div className="notice notice--info" style={{ margin: '0 16px 12px' }}>
            <b>合成演示快照已激活</b>：成员「{String((demoSnap.profileOverrides as Record<string, string>)['姓名／称呼'])}」· 就诊 {demoSnap.visits.length} 条 · 检验 {demoSnap.labs.length} 条 · 在服示例药 {demoSnap.medications.length} 项（与真实数据完全隔离）。
          </div>
        ) : null}

        <div className="setting-row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div>
            <b>长时间无操作自动锁定</b>
            <p>超过设定分钟数无交互自动锁屏；可设置本会话解锁口令并支持一键立即锁定。</p>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <select
              value={st.autoLockMinutes}
              onChange={(e) => setAutoLockMinutes(Number(e.target.value) || 0)}
            >
              <option value={0}>关闭自动锁定</option>
              <option value={5}>5 分钟无操作锁定</option>
              <option value={15}>15 分钟无操作锁定</option>
              <option value={30}>30 分钟无操作锁定</option>
            </select>
            <input
              type="password"
              placeholder="设置解锁口令（留空则点击即解锁）"
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value)}
              style={{ width: 190 }}
            />
            <button
              type="button"
              className="btn btn-secondary btn-mini"
              onClick={() => {
                setSessionPin(pinInput);
                setPinInput('');
                setMsg('会话锁定口令已更新');
              }}
            >
              应用口令
            </button>
            <button type="button" className="btn btn-secondary btn-mini" onClick={() => lockSession()}>
              立即锁定
            </button>
          </div>
        </div>

        <div className="setting-row">
          <div>
            <b>AI 请求发送前预览实际内容</b>
            <p>开启后，每次向 AI 发送提问前会弹窗展示实际发送的问题文本与引用记录编号，确认后才发出请求。</p>
          </div>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <input
              type="checkbox"
              checked={st.aiPreviewBeforeSend}
              onChange={(e) => setAiPreviewBeforeSend(e.target.checked)}
            />
            发送前强制预览
          </label>
        </div>

        <div className="setting-row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div>
            <b>家庭成员独立访问控制</b>
            <p>为当前成员设置独立访问口令（仅存单向哈希于本成员档案），切换至此成员时需验证口令。</p>
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              type="password"
              placeholder="输入成员口令（留空保存即清除）"
              value={memberPin}
              onChange={(e) => setMemberPin(e.target.value)}
              style={{ width: 200 }}
            />
            <button type="button" className="btn btn-secondary btn-mini" onClick={() => void saveMemberPin()}>
              保存成员口令
            </button>
          </div>
        </div>

        <div className="setting-row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div>
            <b>脱敏导出（JSON）</b>
            <p>勾选需要脱敏的敏感字段，生成可安全分享或咨询的脱敏副本，不修改原始档案。</p>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 6, fontSize: 12 }}>
              <label><input type="checkbox" checked={desensitize.maskName} onChange={(e) => setDesensitize((p) => ({ ...p, maskName: e.target.checked }))} /> 姓名与出生日期</label>
              <label><input type="checkbox" checked={desensitize.maskHospital} onChange={(e) => setDesensitize((p) => ({ ...p, maskHospital: e.target.checked }))} /> 医院名称</label>
              <label><input type="checkbox" checked={desensitize.maskDoctor} onChange={(e) => setDesensitize((p) => ({ ...p, maskDoctor: e.target.checked }))} /> 医生姓名</label>
              <label><input type="checkbox" checked={desensitize.maskNotes} onChange={(e) => setDesensitize((p) => ({ ...p, maskNotes: e.target.checked }))} /> 个人备注</label>
              <label><input type="checkbox" checked={desensitize.maskEmergency} onChange={(e) => setDesensitize((p) => ({ ...p, maskEmergency: e.target.checked }))} /> 紧急联系人</label>
            </div>
          </div>
          <button type="button" className="btn btn-secondary btn-mini" onClick={exportDesensitized}>
            导出脱敏 JSON
          </button>
        </div>
      </div>

      {msg ? <p className="settings-help" role="status">{msg}</p> : null}
    </div>
  );
}
