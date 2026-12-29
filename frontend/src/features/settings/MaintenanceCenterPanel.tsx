// 数据维护中心：集中呈现数据库状态/版本、磁盘空间占用、未关联记录、失效附件与未引用孤儿文件清理。
import { useEffect, useState } from 'react';
import { api } from '../../api/client';

interface OrphanFile {
  filename: string;
  dir: string;
  size: number;
  mtime: number;
}

interface MaintenanceSummary {
  runtime: {
    profile: string;
    workspaceName: string;
    adapter: string;
    sqliteVersion: string;
    schemaVersion: number;
    dbUserVersion: number;
    journalMode: string;
    integrity: string;
    integrityOk: boolean;
  };
  storage: {
    dbBytes: number;
    imagesBytes: number;
    imagesCount: number;
    dietBytes: number;
    dietCount: number;
    backupsBytes: number;
    backupsCount: number;
    totalBytes: number;
  };
  health: {
    unlinkedReports: number;
    unlinkedLabs: number;
    brokenAttachments: string[];
    orphanFiles: OrphanFile[];
    orphanTotalBytes: number;
    recoveryPoints: number;
  };
}

function fmtSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function MaintenanceCenterPanel() {
  const [summary, setSummary] = useState<MaintenanceSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [selectedOrphans, setSelectedOrphans] = useState<string[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setErr(null);
    try {
      const res = (await api.maintenance.summary()) as MaintenanceSummary;
      setSummary(res);
      setSelectedOrphans((res.health.orphanFiles || []).map((f) => f.filename));
    } catch (e) {
      setErr(e instanceof Error ? e.message : '加载维护中心状态失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const cleanSelected = async () => {
    if (!selectedOrphans.length) return;
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await api.maintenance.cleanOrphans(selectedOrphans);
      setMsg(`已安全清理 ${res.removed?.length || 0} 个未引用文件，释放 ${fmtSize(res.freedBytes || 0)}`);
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '清理失败');
    } finally {
      setBusy(false);
    }
  };

  if (loading && !summary) {
    return <div className="settings-card"><div className="setting-row"><p>正在扫描数据库与附件状态…</p></div></div>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="settings-card">
        <div className="setting-row">
          <div>
            <b>数据库版本与运行状态</b>
            <p>
              SQLite {summary?.runtime.sqliteVersion} · Schema v{summary?.runtime.schemaVersion}（{summary?.runtime.journalMode || 'default'}）·
              完整性校验：{summary?.runtime.integrityOk ? '正常 (OK)' : `异常 (${summary?.runtime.integrity})`}
            </p>
          </div>
          <button type="button" className="btn btn-secondary btn-mini" disabled={loading} onClick={() => void load()}>
            重新扫描
          </button>
        </div>

        <div className="setting-row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div style={{ width: '100%' }}>
            <b>磁盘空间占用（合计 {fmtSize(summary?.storage.totalBytes || 0)}）</b>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 6, fontSize: 12 }}>
              <span className="tag">数据库：{fmtSize(summary?.storage.dbBytes || 0)}</span>
              <span className="tag">报告与资料箱原件：{fmtSize(summary?.storage.imagesBytes || 0)}（{summary?.storage.imagesCount || 0} 个）</span>
              <span className="tag">饮食照片：{fmtSize(summary?.storage.dietBytes || 0)}（{summary?.storage.dietCount || 0} 个）</span>
              <span className="tag">历史备份/回退点：{fmtSize(summary?.storage.backupsBytes || 0)}（{summary?.storage.backupsCount || 0} 个）</span>
            </div>
          </div>
        </div>

        <div className="setting-row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div style={{ width: '100%' }}>
            <b>档案健康概览</b>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 6, fontSize: 12 }}>
              <span className="tag">未关联就诊报告：{summary?.health.unlinkedReports || 0} 份</span>
              <span className="tag">未关联报告检验：{summary?.health.unlinkedLabs || 0} 条</span>
              <span className="tag">失效附件：{summary?.health.brokenAttachments.length || 0} 项</span>
              <span className="tag">未引用原始文件：{summary?.health.orphanFiles.length || 0} 个（{fmtSize(summary?.health.orphanTotalBytes || 0)}）</span>
              <span className="tag">写前回退点：{summary?.health.recoveryPoints || 0} 个</span>
            </div>
          </div>
        </div>
      </div>

      {err ? <div className="notice notice--warn" role="alert">{err}</div> : null}
      {msg ? <div className="notice notice--info" role="status">{msg}</div> : null}

      {summary && summary.health.brokenAttachments.length > 0 ? (
        <div className="notice notice--warn">
          <b>发现 {summary.health.brokenAttachments.length} 项失效附件引用（数据库有引用但磁盘缺失）</b>：
          <div style={{ fontSize: 12, marginTop: 4 }}>{summary.health.brokenAttachments.join('、')}</div>
        </div>
      ) : null}

      {summary && summary.health.orphanFiles.length > 0 ? (
        <div className="settings-card">
          <div className="setting-row">
            <div>
              <b>未被引用的原始文件（{summary.health.orphanFiles.length} 个）</b>
              <p>这些文件存在于成员附件目录中，但当前报告、饮食与资料箱均未引用；清理前服务端会再次加锁校验。</p>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-mini"
              disabled={busy || selectedOrphans.length === 0}
              onClick={() => void cleanSelected()}
            >
              安全清理已选（{selectedOrphans.length}）
            </button>
          </div>
          <div style={{ padding: '0 16px 12px', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            {summary.health.orphanFiles.slice(0, 20).map((f) => (
              <label key={f.filename} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="checkbox"
                  checked={selectedOrphans.includes(f.filename)}
                  onChange={(e) =>
                    setSelectedOrphans((prev) =>
                      e.target.checked ? [...prev, f.filename] : prev.filter((x) => x !== f.filename),
                    )
                  }
                />
                <span>{f.dir}/{f.filename}</span>
                <span className="hint">（{fmtSize(f.size)}）</span>
              </label>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
