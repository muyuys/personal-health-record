// 备份中心：全量备份（所有成员数据库+资料箱+原始附件）、每日自动备份、异盘目录、可选加密、完整性校验、恢复前差异预览与跨机迁移。
import { useEffect, useState, type ChangeEvent } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/icons';
import { useStore } from '../../store/useStore';

interface BackupEntry {
  filename: string;
  size: number;
  mtime: number;
  createdAt: string;
  encrypted: boolean;
}

interface BackupStatus {
  settings: {
    autoEnabled: boolean;
    retentionDays: number;
    maxBackups: number;
    targetDir: string;
    lastBackupAt: string;
    lastBackupFile: string;
    lastBackupEncrypted: boolean;
    lastBackupSize: number;
  };
  effectiveDir: string;
  workspaceDir: string;
  backups: BackupEntry[];
  totalSize: number;
  autoTriggered: boolean;
}

interface DiffMember {
  id: string;
  label: string;
  status: string;
  changes: Record<string, { current: number; backup: number; delta: number }>;
}

const FIELD_LABELS: Record<string, string> = {
  visits: '就诊',
  reports: '报告',
  labs: '检验',
  medications: '用药',
  vitals: '体征',
  weights: '体重',
  symptoms: '症状',
  todos: '待办',
  followUps: '复查计划',
  inbox: '资料箱',
  attachments: '原件引用',
};

function fmtSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function BackupCenterPanel() {
  const { reload } = useStore();
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [autoEnabled, setAutoEnabled] = useState(true);
  const [retentionDays, setRetentionDays] = useState(30);
  const [maxBackups, setMaxBackups] = useState(30);
  const [targetDir, setTargetDir] = useState('');

  const [password, setPassword] = useState('');
  const [note, setNote] = useState('');
  const [verifyPass, setVerifyPass] = useState('');
  const [verifyResult, setVerifyResult] = useState<{ source: string; ok: boolean; checkedFiles?: number; issues?: string[]; createdAt?: string } | null>(null);
  const [restorePreview, setRestorePreview] = useState<{
    source: string;
    filename?: string;
    fileBase64?: string;
    password: string;
    createdAt: string;
    note: string;
    encrypted: boolean;
    diffs: DiffMember[];
  } | null>(null);

  const load = async () => {
    setLoading(true);
    setErr(null);
    try {
      const res = (await api.backup.status()) as BackupStatus;
      setStatus(res);
      setAutoEnabled(res.settings.autoEnabled);
      setRetentionDays(res.settings.retentionDays);
      setMaxBackups(res.settings.maxBackups);
      setTargetDir(res.settings.targetDir || '');
      if (res.autoTriggered) {
        setMsg(`已自动完成今日全量备份：${res.settings.lastBackupFile}`);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '无法加载备份中心状态');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const saveSettings = async () => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await api.backup.saveSettings({ autoEnabled, retentionDays, maxBackups, targetDir });
      setMsg('自动备份与目录设置已保存');
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存设置失败');
    } finally {
      setBusy(false);
    }
  };

  const createNow = async () => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await api.backup.create({ password: password || undefined, note: note || undefined });
      setMsg(`全量备份成功：${res.filename}（${fmtSize(res.size)}，${res.encrypted ? '已加密' : '未加密'}）`);
      setPassword('');
      setNote('');
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '创建全量备份失败');
    } finally {
      setBusy(false);
    }
  };

  const verifyFile = async (filename: string) => {
    setBusy(true);
    setErr(null);
    try {
      const res = await api.backup.verify({ filename, password: verifyPass || undefined });
      setVerifyResult(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '校验失败');
    } finally {
      setBusy(false);
    }
  };

  const openPreview = async (payload: { filename?: string; fileBase64?: string }, sourceLabel: string) => {
    setBusy(true);
    setErr(null);
    try {
      const res = await api.backup.previewRestore({ ...payload, password: verifyPass || undefined });
      setRestorePreview({
        source: sourceLabel,
        filename: payload.filename,
        fileBase64: payload.fileBase64,
        password: verifyPass,
        createdAt: res.createdAt,
        note: res.note,
        encrypted: res.encrypted,
        diffs: res.diffs || [],
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : '读取备份差异失败（如为加密备份请先填写下方解密密码）');
    } finally {
      setBusy(false);
    }
  };

  const onUploadExternal = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      void openPreview({ fileBase64: dataUrl }, `外部迁移包：${file.name}`);
    };
    reader.readAsDataURL(file);
  };

  const confirmRestore = async () => {
    if (!restorePreview) return;
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await api.backup.restore({
        filename: restorePreview.filename,
        fileBase64: restorePreview.fileBase64,
        password: restorePreview.password || undefined,
      });
      setRestorePreview(null);
      setMsg(`全量恢复成功（成员 ${res.restoredMembers?.length || 0} 位、附件 ${res.restoredFiles || 0} 份；恢复前已自动生成安全备份 ${res.safetyBackup}）`);
      await reload();
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '恢复失败');
    } finally {
      setBusy(false);
    }
  };

  if (loading && !status) {
    return <div className="settings-card"><div className="setting-row"><p>正在加载备份中心…</p></div></div>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="settings-card">
        <div className="setting-row">
          <div>
            <b>上次成功全量备份</b>
            <p>
              {status?.settings.lastBackupAt
                ? `${status.settings.lastBackupAt} · ${status.settings.lastBackupFile}（${fmtSize(status.settings.lastBackupSize)}，${status.settings.lastBackupEncrypted ? '已加密' : '未加密'}）`
                : '尚无全量备份记录，建议立即执行一次全量备份'}
            </p>
            <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
              当前备份目录：{status?.effectiveDir || '—'} · 共 {status?.backups.length || 0} 份（{fmtSize(status?.totalSize || 0)}）
            </p>
          </div>
          <button className="btn btn-primary btn-mini" type="button" disabled={busy} onClick={() => void createNow()}>
            <Icon name="download" /> 立即全量备份
          </button>
        </div>

        <div className="setting-row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div style={{ flex: '1 1 260px' }}>
            <b>本次备份可选参数</b>
            <p>包含全部成员 SQLite 数据库、资料箱与所有报告/饮食原件；填写密码即可生成加密备份包（.hbak）。</p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              type="password"
              placeholder="可选：加密密码（留空则生成 ZIP）"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              style={{ minWidth: 180 }}
            />
            <input
              type="text"
              placeholder="可选：备份备注"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              style={{ minWidth: 150 }}
            />
          </div>
        </div>

        <div className="setting-row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div style={{ flex: '1 1 260px' }}>
            <b>自动备份与异盘存储</b>
            <p>开启后每日自动生成一份全量备份并按保留周期自动清理；可指定其他磁盘路径（如 D:\HealthBackups）以防单盘故障。</p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <input type="checkbox" checked={autoEnabled} onChange={(e) => setAutoEnabled(e.target.checked)} />
              每日自动备份
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              保留天数
              <input type="number" min={1} max={3650} value={retentionDays} onChange={(e) => setRetentionDays(Number(e.target.value) || 30)} style={{ width: 68 }} />
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              最多份数
              <input type="number" min={1} max={500} value={maxBackups} onChange={(e) => setMaxBackups(Number(e.target.value) || 30)} style={{ width: 68 }} />
            </label>
            <input
              type="text"
              placeholder="留空则存于当前数据目录/backups/full"
              value={targetDir}
              onChange={(e) => setTargetDir(e.target.value)}
              style={{ minWidth: 240 }}
            />
            <button className="btn btn-secondary btn-mini" type="button" disabled={busy} onClick={() => void saveSettings()}>
              保存策略
            </button>
          </div>
        </div>

        <div className="setting-row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div>
            <b>跨电脑迁移 / 导入外部全量备份</b>
            <p>支持直接读取从其他电脑导出的 .zip 或加密 .hbak 备份包，先校验完整性和记录差异，确认后再恢复。</p>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              type="password"
              placeholder="校验/恢复加密包密码（如有）"
              value={verifyPass}
              onChange={(e) => setVerifyPass(e.target.value)}
              style={{ minWidth: 180 }}
            />
            <label className="settings-action">
              <Icon name="upload" /> 选择外部备份包
              <input type="file" accept=".zip,.hbak,application/zip" hidden onChange={(e) => void onUploadExternal(e)} />
            </label>
          </div>
        </div>
      </div>

      {err ? <div className="notice notice--warn" role="alert">{err}</div> : null}
      {msg ? <div className="notice notice--info" role="status">{msg}</div> : null}

      {verifyResult ? (
        <div className={`notice ${verifyResult.ok ? 'notice--info' : 'notice--warn'}`} role="status">
          <div>
            <b>完整性校验结果（{verifyResult.source}）</b>：
            {verifyResult.ok
              ? `通过（已核对 ${verifyResult.checkedFiles ?? 0} 个文件 SHA-256、SQLite 完整性及全部附件引用）`
              : `发现异常：${(verifyResult.issues || []).join('；')}`}
          </div>
        </div>
      ) : null}

      {restorePreview ? (
        <div className="settings-card" style={{ border: '1px solid var(--accent, #2563eb)' }}>
          <div className="setting-row">
            <div>
              <b>恢复前差异预览：{restorePreview.source}</b>
              <p>备份时间：{restorePreview.createdAt || '未知'} {restorePreview.note ? `· 备注：${restorePreview.note}` : ''}</p>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-primary btn-mini" type="button" disabled={busy} onClick={() => void confirmRestore()}>
                确认恢复（自动先做安全备份）
              </button>
              <button className="btn btn-secondary btn-mini" type="button" onClick={() => setRestorePreview(null)}>
                取消
              </button>
            </div>
          </div>
          <div style={{ padding: '0 16px 14px', overflowX: 'auto' }}>
            {restorePreview.diffs.map((m) => (
              <div key={m.id} style={{ marginTop: 8 }}>
                <div style={{ fontWeight: 600, marginBottom: 4 }}>
                  成员：{m.label}（{m.id}） · {m.status === 'added_from_backup' ? '备份新增' : m.status === 'kept_local_only' ? '仅本地存在' : '覆盖更新'}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 12 }}>
                  {Object.entries(m.changes).map(([k, v]) => (
                    <span key={k} className="tag">
                      {FIELD_LABELS[k] || k}：{v.current} → {v.backup}（{v.delta >= 0 ? `+${v.delta}` : v.delta}）
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {status && status.backups.length > 0 ? (
        <div className="settings-card">
          <div className="setting-row">
            <b>历史全量备份（最近 {Math.min(status.backups.length, 15)} 份）</b>
          </div>
          {status.backups.slice(0, 15).map((b) => (
            <div key={b.filename} className="setting-row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <div>
                <b>{b.filename}</b> {b.encrypted ? <span className="tag">已加密</span> : <span className="tag">ZIP</span>}
                <p>{b.createdAt} · {fmtSize(b.size)}</p>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button className="btn btn-secondary btn-mini" type="button" disabled={busy} onClick={() => void verifyFile(b.filename)}>
                  校验完整性
                </button>
                <a className="btn btn-secondary btn-mini" href={api.backup.downloadUrl(b.filename)} download={b.filename}>
                  下载迁移包
                </a>
                <button className="btn btn-secondary btn-mini" type="button" disabled={busy} onClick={() => void openPreview({ filename: b.filename }, b.filename)}>
                  对比并恢复
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
