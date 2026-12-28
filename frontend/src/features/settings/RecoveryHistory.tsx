// 写前历史与恢复（本机备份能力开启时显示）。
// 优先主动校验：附件缺失时明确提示不可恢复；恢复复用档案版本保护，冲突时不覆盖。
import { useCallback, useEffect, useState } from 'react';
import { api, type RecoveryItem, type RecoveryVerifyResult } from '../../api/client';
import { ConflictError } from '../../api/types';
import { SnapshotConflictError } from '../../api/snapshotConflict';
import { useModal } from '../../components/Modal';

function formatTime(at: number): string {
  const d = new Date(at);
  if (!Number.isFinite(at) || Number.isNaN(d.getTime())) return '时间未知';
  return d.toLocaleString('zh-CN', { hour12: false });
}

const ACTION_LABELS: Record<string, string> = {
  'visit.create': '新增就诊',
  'visit.update': '更新就诊',
  'visit.delete': '删除就诊',
  'recovery.restore': '恢复写前历史',
};

const API_METHOD_LABELS: Record<string, string> = {
  GET: '读取',
  POST: '新增',
  PUT: '更新',
  PATCH: '修改',
  DELETE: '删除',
};

const COUNT_LABELS: Record<string, string> = {
  visits: '就诊记录',
  vitals: '体征',
  attachments: '附件',
  members: '成员',
  profiles: '档案',
  providers: '模型连接',
  medications: '用药记录',
  allergies: '过敏记录',
  exams: '检查记录',
  files: '文件',
  settings: '设置',
  labs: '检验记录',
  reports: '报告',
  weights: '体重',
  profileOverrides: '档案修正',
  body: '身体围度',
  done: '待办完成状态',
  familyHistory: '家族史',
  surgeries: '手术记录',
  symptoms: '症状记录',
  dietDays: '每日饮食',
  dietWeeks: '每周饮食',
  sleepLogs: '睡眠记录',
  issueStatus: '主题状态',
  todoItems: '待办事项',
  organizer: '整理记录',
};

const API_ENDPOINT_LABELS: Record<string, string> = {
  '/api/vitals': '体征',
  '/api/organizer': '整理记录',
  '/api/labs': '检验记录',
  '/api/reports': '报告',
  '/api/state': '档案状态',
  '/api/history': '历史记录',
  '/api/issue-status': '主题状态',
  '/api/medications': '用药记录',
  '/api/todos': '待办事项',
};

function formatAction(action?: string): string {
  const raw = (action || '').trim();
  if (!raw) return '写入操作';
  const mapped = ACTION_LABELS[raw] || ACTION_LABELS[raw.toLowerCase()];
  if (mapped) return mapped;
  const api = raw.match(/^(GET|POST|PUT|PATCH|DELETE)\s+(\/api\/\S*)$/i);
  if (api) {
    const method = api[1].toUpperCase();
    const verb = API_METHOD_LABELS[method] || '更新';
    const path = api[2];
    if (method === 'POST' && path.startsWith('/api/import')) return '导入档案';
    const target = API_ENDPOINT_LABELS[path];
    if (target) return `${verb}${target}`;
    return `${verb}档案`;
  }
  if (raw.startsWith('/api/')) return '更新档案';
  return raw;
}

function formatCounts(counts?: Record<string, number>): string {
  const entries = Object.entries(counts || {});
  if (!entries.length) return '无记录';
  const parts: string[] = [];
  let otherCount = 0;
  for (const [name, value] of entries) {
    const count = Number(value);
    if (!Number.isFinite(count) || count <= 0) continue;
    const label = COUNT_LABELS[name];
    if (label) parts.push(`${label} ${count}`);
    else otherCount += count;
  }
  if (otherCount > 0) parts.push(`其他记录 ${otherCount} 项`);
  return parts.length ? parts.join(' · ') : '无记录';
}

function countDetails(counts?: Record<string, number>): string[] {
  return Object.entries(counts || {}).map(([name, value]) => `${COUNT_LABELS[name] || name} ${value}`);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err || '未知错误');
}

function isConflictError(err: unknown): boolean {
  return err instanceof SnapshotConflictError
    || err instanceof ConflictError
    || (err instanceof Error && (err.name === 'SnapshotConflictError' || err.name === 'ConflictError'));
}

export function RecoveryHistory({
  memberLabel,
  snapshotVersion,
}: {
  memberLabel: string;
  snapshotVersion: string | undefined;
}) {
  const { confirm } = useModal();
  const [items, setItems] = useState<RecoveryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [verified, setVerified] = useState<Record<string, RecoveryVerifyResult>>({});
  const [busy, setBusy] = useState<{ id: string; kind: 'verify' | 'restore' } | null>(null);
  const [message, setMessage] = useState('');
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.recoveryList();
      setItems(Array.isArray(r?.items) ? r.items : []);
      setLoadError('');
    } catch {
      setItems([]);
      setLoadError('写前历史暂时不可用，可稍后重试。');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const doVerify = async (item: RecoveryItem) => {
    if (busy) return;
    setBusy({ id: item.id, kind: 'verify' });
    setMessage('');
    try {
      const r = await api.verifyRecovery(item.id);
      setVerified((prev) => ({ ...prev, [item.id]: r }));
      if (r.ok && (r.missing || 0) === 0) {
        setMessage('校验通过：附件完整，可以恢复。');
      } else if ((r.missing || 0) > 0) {
        setMessage(`校验未通过：附件缺失 ${r.missing} 项，不可恢复。`);
      } else {
        setMessage('校验未通过：不可恢复。');
      }
    } catch (err) {
      setVerified((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      setMessage('校验失败：' + errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const doRestore = async (item: RecoveryItem) => {
    if (busy) return;
    setBusy({ id: item.id, kind: 'restore' });
    setMessage('');
    try {
      // 恢复前重新校验，避免使用过期的校验结果。
      const check = await api.verifyRecovery(item.id);
      setVerified((prev) => ({ ...prev, [item.id]: check }));
      if (!check.ok || (check.missing || 0) > 0) {
        setMessage((check.missing || 0) > 0
          ? `校验未通过：附件缺失 ${check.missing} 项，不可恢复。`
          : '校验未通过：不可恢复。');
        return;
      }
      const ok = await confirm({
        title: '恢复这份写前历史？',
        message: [
          `成员：当前成员「${memberLabel}」。`,
          `恢复点：${formatTime(item.at)} · ${formatAction(item.action)}（记录：${formatCounts(item.counts)}）。`,
          '覆盖范围：将用这份写前历史覆盖当前成员的档案数据，不影响其他成员。',
          '当前会自动备份：恢复前系统会先自动备份当前档案，作为新的写前历史保留，可再次恢复。',
          '不会恢复：已被物理删除的附件文件，以及模型连接配置。',
          '版本保护：若档案已在别处更新，本次恢复不会覆盖，需要刷新核对后再试。',
        ].join('\n'),
        archiveText: `恢复目标：${memberLabel}（当前档案）`,
        confirmText: '确认恢复',
        cancelText: '取消',
        danger: true,
      });
      if (!ok) {
        setMessage('已取消恢复，未写入任何数据。');
        return;
      }
      setMessage('正在恢复…');
      const result = await api.restoreRecovery(item.id, snapshotVersion);
      if (result && result.ok === false) throw new Error('恢复未完成');
      setMessage('恢复成功，正在重新载入…');
      window.location.reload();
    } catch (err) {
      setMessage(isConflictError(err)
        ? '恢复失败：档案版本已变化或缺失，本次恢复未覆盖任何数据。请刷新页面核对最新档案后再试。'
        : '恢复失败：' + errorText(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <div className="settings-card">
        {loading ? (
          <div className="setting-row">
            <div><b>写前历史</b><p>正在读取写前历史…</p></div>
          </div>
        ) : loadError ? (
          <div className="setting-row">
            <div><b>写前历史</b><p>{loadError}</p></div>
            <button className="settings-action" type="button" onClick={() => void load()}>重试</button>
          </div>
        ) : items.length === 0 ? (
          <div className="setting-row">
            <div><b>写前历史</b><p>暂无写前历史。每次写入前会自动备份到本机，最多保留最近 20 份。</p></div>
          </div>
        ) : (
          <>
            {(showAll ? items : items.slice(0, 3)).map((item) => {
              const v = verified[item.id];
              const canRestore = !!v && v.ok === true && (v.missing || 0) === 0;
              const verifying = busy?.id === item.id && busy.kind === 'verify';
              const restoring = busy?.id === item.id && busy.kind === 'restore';
              const details = countDetails(item.counts);
              return (
                <div className="setting-row" key={item.id}>
                  <div>
                    <b>{formatTime(item.at)} · {formatAction(item.action)}</b>
                    <p>记录：{formatCounts(item.counts)}</p>
                    {details.length ? (
                      <details className="settings-help" style={{ margin: '4px 0 0' }}>
                        <summary>详细计数</summary>
                        <div>{details.join(' · ')}</div>
                      </details>
                    ) : null}
                    {v ? (
                      <p className="settings-help" role={canRestore ? 'status' : 'alert'} style={{ margin: '4px 0 0' }}>
                        {canRestore
                          ? `校验通过：附件完整，可以恢复。记录：${formatCounts(v.counts)}`
                          : (v.missing || 0) > 0
                            ? `校验未通过：附件缺失 ${v.missing} 项，不可恢复。`
                            : '校验未通过：不可恢复。'}
                      </p>
                    ) : null}
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button className="settings-action" type="button" disabled={!!busy} onClick={() => void doVerify(item)}>
                      {verifying ? '校验中…' : '校验'}
                    </button>
                    <button className="settings-action" type="button" disabled={!!busy || !canRestore} onClick={() => void doRestore(item)}>
                      {restoring ? '处理中…' : '恢复'}
                    </button>
                  </div>
                </div>
              );
            })}
            {items.length > 3 ? (
              <div className="setting-row">
                <div>
                  <p style={{ margin: 0 }}>
                    {showAll ? `已显示全部 ${items.length} 条写前历史。` : `仅显示最近 3 条，共 ${items.length} 条。`}
                  </p>
                </div>
                <button className="settings-action" type="button" onClick={() => setShowAll((prev) => !prev)}>
                  {showAll ? '收起' : `查看全部（${items.length} 条）`}
                </button>
              </div>
            ) : null}
          </>
        )}
      </div>
      <p className="settings-help">系统在本机自动保留最近 20 份写前历史。恢复前请先校验；未校验或附件缺失时不可恢复，校验通过后需再次确认才会覆盖。</p>
      {message ? <p className="settings-help" role="status">{message}</p> : null}
    </>
  );
}
