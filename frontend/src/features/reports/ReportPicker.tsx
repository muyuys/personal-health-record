// 「关联已有报告」选择器：把一次就诊挂到某份已存在的报告上（老版 app.boot.js 的 visit-link-report）。
// 老版用 prompt() 让用户手填报告 id，这里改成列表选择 —— 一次就诊只关联 1 份报告，
// 已被其它就诊占用的报告会标出来，选中后照样允许关联（老版不禁止重复关联）。
import { useState } from 'react';
import { Icon } from '../../components/icons';
import { api } from '../../api/client';
import { useStore } from '../../store/useStore';
import type { Report, Visit } from '../../api/types';

interface Props {
  visit: Visit;
  close: () => void;
}

export function ReportPicker({ visit, close }: Props) {
  const { data, reload } = useStore();
  const reports = data?.reports ?? [];
  const visits = data?.visits ?? [];
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // 报告 → 挂在哪些就诊上（用于提示「已被其它就诊关联」，不阻止选择）
  const ownersOf = (rid: string) => visits.filter((x) => x.reportId === rid && x.id !== visit.id);
  const sorted = reports.slice().sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));

  const link = async (r: Report) => {
    if (visit.reportId && visit.reportId !== r.id) {
      const old = reports.find((x) => x.id === visit.reportId);
      if (!confirm(`这次就诊已关联《${old ? old.title || '未命名报告' : '原来那份'}》。替换为《${r.title || '未命名报告'}》？原来那份仍会保留在报告列表里。`)) return;
    }
    setBusy(r.id);
    setErr(null);
    try {
      // 用 store 里最新的那条覆盖，避免拿旧 revision 写失败
      const fresh = visits.find((x) => x.id === visit.id) || visit;
      await api.updateVisit({ ...fresh, reportId: r.id });
      await reload();
      close();
    } catch (e) {
      setErr('关联失败：' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(null);
    }
  };

  const unlink = async () => {
    setBusy('__unlink__');
    setErr(null);
    try {
      const fresh = visits.find((x) => x.id === visit.id) || visit;
      await api.updateVisit({ ...fresh, reportId: '' });
      await reload();
      close();
    } catch (e) {
      setErr('取消关联失败：' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <div className="modal-head">
        <div>
          <h2>关联已有报告</h2>
          <p>一次就诊只关联 1 份报告；报告本身仍留在报告列表里</p>
        </div>
        <button className="modal-close" type="button" aria-label="关闭" onClick={close}><Icon name="close" /></button>
      </div>

      {err && <div className="notice notice--danger" role="alert" style={{ marginBottom: 12 }}>{err}</div>}

      {!sorted.length ? (
        <p className="hint">还没有可关联的报告，先存一份。</p>
      ) : (
        <div className="table-wrap" style={{ maxHeight: 'min(60vh, 520px)', overflow: 'auto' }}>
          <table className="data">
            <thead><tr><th className="col-date">日期</th><th>报告</th><th>机构</th><th /></tr></thead>
            <tbody>
              {sorted.map((r) => {
                const owners = ownersOf(r.id);
                const isCur = visit.reportId === r.id;
                return (
                  <tr key={r.id}>
                    <td className="date">{r.date || '日期待确认'}</td>
                    <td>
                      {r.title || '未命名报告'}
                      {isCur && <span className="chip chip-sm green" style={{ marginLeft: 6 }}>当前</span>}
                      {owners.length > 0 && (
                        <small style={{ display: 'block', color: 'var(--ink-4)', fontSize: 10.5 }}>
                          已被 {owners.map((o) => o.date || '未填日期').join('、')} 的就诊关联
                        </small>
                      )}
                    </td>
                    <td style={{ color: 'var(--ink-4)', fontSize: 11 }}>{r.hospital || '—'}</td>
                    <td className="act">
                      <button type="button" disabled={busy !== null || isCur} onClick={() => void link(r)}>
                        {busy === r.id ? '关联中…' : isCur ? '已关联' : '关联这份'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="form-actions">
        {visit.reportId ? (
          <button className="btn btn-secondary" type="button" style={{ color: '#B4553F' }} disabled={busy !== null} onClick={() => void unlink()}>
            {busy === '__unlink__' ? '处理中…' : '取消关联'}
          </button>
        ) : null}
        <button className="btn btn-secondary" type="button" onClick={close}>关闭</button>
      </div>
    </>
  );
}
