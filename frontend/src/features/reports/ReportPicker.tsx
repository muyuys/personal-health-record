// 「关联已有报告」选择器（Task 034）：支持一次就诊关联多份报告（visit.reportIds）。
// 已被其它就诊占用的报告会标出来，选中后照样允许关联；可逐份添加或取消关联。
import { useState } from 'react';
import { Icon } from '../../components/icons';
import { api } from '../../api/client';
import { useStore } from '../../store/useStore';
import type { Report, Visit } from '../../api/types';

interface Props {
  visit: Visit;
  close: () => void;
}

export function visitReportIds(v: Visit): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const rid of v.reportIds || []) {
    const s = String(rid || '').trim();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  const legacy = String(v.reportId || '').trim();
  if (legacy && !seen.has(legacy)) out.unshift(legacy);
  return out;
}

export function ReportPicker({ visit, close }: Props) {
  const { data, reload } = useStore();
  const reports = data?.reports ?? [];
  const visits = data?.visits ?? [];
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const freshVisit = visits.find((x) => x.id === visit.id) || visit;
  const currentIds = visitReportIds(freshVisit);

  // 报告 → 挂在哪些其它就诊上（用于提示，不阻止多对多关联）
  const ownersOf = (rid: string) =>
    visits.filter((x) => x.id !== visit.id && visitReportIds(x).includes(rid));

  const sorted = reports
    .slice()
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));

  const toggleLink = async (r: Report) => {
    const isLinked = currentIds.includes(r.id);
    const nextIds = isLinked ? currentIds.filter((id) => id !== r.id) : [...currentIds, r.id];
    setBusy(r.id);
    setErr(null);
    try {
      const latest = visits.find((x) => x.id === visit.id) || freshVisit;
      await api.updateVisit({
        ...latest,
        reportIds: nextIds,
        reportId: nextIds[0] || '',
      });
      await reload();
    } catch (e) {
      setErr((isLinked ? '取消关联失败：' : '关联失败：') + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <div className="modal-head">
        <div>
          <h2>关联已有报告</h2>
          <p>支持一次就诊关联多份报告（已关联 {currentIds.length} 份）；报告本身仍留在报告列表里</p>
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
                const isCur = currentIds.includes(r.id);
                return (
                  <tr key={r.id}>
                    <td className="date">{r.date || '日期待确认'}</td>
                    <td>
                      {r.title || '未命名报告'}
                      {isCur && <span className="chip chip-sm green" style={{ marginLeft: 6 }}>已关联</span>}
                      {owners.length > 0 && (
                        <small style={{ display: 'block', color: 'var(--ink-4)', fontSize: 10.5 }}>
                          亦关联于 {owners.map((o) => o.date || '未填日期').join('、')} 的就诊
                        </small>
                      )}
                    </td>
                    <td style={{ color: 'var(--ink-4)', fontSize: 11 }}>{r.hospital || '—'}</td>
                    <td className="act">
                      <button
                        type="button"
                        disabled={busy !== null}
                        style={isCur ? { color: '#B4553F' } : undefined}
                        onClick={() => void toggleLink(r)}
                      >
                        {busy === r.id ? '处理中…' : isCur ? '取消关联' : '关联这份'}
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
        <button className="btn btn-primary" type="button" onClick={close}>完成</button>
      </div>
    </>
  );
}
