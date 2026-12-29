// 用药生命周期管理面板：当前用药清单、今日服药打卡、库存与预计用完时间、复诊清单导出、历史方案对比。
import { useMemo, useState } from 'react';
import { useStore } from '../../store/useStore';
import { useModal } from '../../components/Modal';
import { api } from '../../api/client';
import { showWriteError } from '../../lib/writeFeedback';
import { todayISO } from '../../lib/todos';
import { medStatusLabel, readMedEvents } from './medEvents';
import {
  compareMedPlans,
  estimateRunOutDate,
  formatVisitMedList,
  parseMedCheckins,
  parseMedMeta,
  toggleMedCheckin,
  type MedMeta,
} from './medLifecycle';

export function MedManagementPanel({
  onOpenMed,
  onNewMed,
}: {
  onOpenMed: (id: string) => void;
  onNewMed: () => void;
}) {
  const { data, reload } = useStore();
  const { toast } = useModal();
  const [busy, setBusy] = useState(false);
  const [editingMetaId, setEditingMetaId] = useState<string | null>(null);
  const [metaDraft, setMetaDraft] = useState({ spec: '', stockCount: '', dailyUnits: '' });

  const today = todayISO();
  const organizer = (data as { organizer?: Record<string, unknown> } | null)?.organizer;
  const metaMap = useMemo(() => parseMedMeta(organizer?.medMeta), [organizer]);
  const checkins = useMemo(() => parseMedCheckins(organizer?.medCheckins), [organizer]);
  const medEvents = useMemo(() => readMedEvents(data), [data]);
  const plans = useMemo(() => compareMedPlans(data?.medications ?? [], medEvents), [data?.medications, medEvents]);

  if (!data) return null;

  const toggleCheckin = async (medId: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const next = toggleMedCheckin(checkins, today, medId);
      await api.putOrganizer({ medCheckins: next }, data.snapshotVersion);
      await reload();
    } catch (e) {
      showWriteError(e);
    } finally {
      setBusy(false);
    }
  };

  const startEditMeta = (medId: string) => {
    const cur = metaMap[medId] || {};
    setEditingMetaId(medId);
    setMetaDraft({
      spec: cur.spec || '',
      stockCount: cur.stockCount !== undefined ? String(cur.stockCount) : '',
      dailyUnits: cur.dailyUnits !== undefined ? String(cur.dailyUnits) : '',
    });
  };

  const saveMeta = async (medId: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const nextMeta: MedMeta = {
        spec: metaDraft.spec.trim() || undefined,
        stockCount: metaDraft.stockCount.trim() ? Number(metaDraft.stockCount) : undefined,
        dailyUnits: metaDraft.dailyUnits.trim() ? Number(metaDraft.dailyUnits) : undefined,
        stockUpdatedAt: today,
      };
      await api.putOrganizer({ medMeta: { ...metaMap, [medId]: nextMeta } }, data.snapshotVersion);
      await reload();
      setEditingMetaId(null);
      toast('已保存规格与库存信息');
    } catch (e) {
      showWriteError(e);
    } finally {
      setBusy(false);
    }
  };

  const copyVisitList = async () => {
    const text = formatVisitMedList(data.medications, metaMap, medEvents);
    try {
      await navigator.clipboard.writeText(text);
      toast('已复制复诊用药清单');
    } catch {
      toast('请手动复制用药清单');
    }
  };

  return (
    <div className="stack">
      <section className="card" style={{ padding: 'var(--sp-3)' }}>
        <div className="card-head" style={{ margin: '0 0 10px' }}>
          <h2>当前在服清单（{plans.current.length}）</h2>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-secondary btn-mini" onClick={() => void copyVisitList()}>
              复制复诊用药清单
            </button>
            <button type="button" className="btn btn-primary btn-mini" onClick={onNewMed}>
              新增用药
            </button>
          </div>
        </div>

        {plans.current.length === 0 ? (
          <p className="hint" style={{ margin: 0 }}>当前没有标记为「正在服用」的药品。</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {plans.current.map((m) => {
              const meta = metaMap[m.id];
              const runout = estimateRunOutDate(meta, today);
              const checkedToday = (checkins[m.id] || []).includes(today);
              return (
                <div key={m.id} style={{ padding: '10px 12px', borderRadius: 8, background: 'var(--bg-sunken)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <div>
                      <b>{m.name}</b>
                      {meta?.spec && <span className="chip chip-sm" style={{ marginLeft: 6 }}>{meta.spec}</span>}
                      <span className="hint" style={{ marginLeft: 8 }}>
                        {[m.dose, m.frequency, m.route].filter(Boolean).join(' · ') || '剂量/频次待补'}
                      </span>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className={'btn btn-mini ' + (checkedToday ? 'btn-primary' : 'btn-secondary')}
                        disabled={busy}
                        onClick={() => void toggleCheckin(m.id)}
                      >
                        {checkedToday ? '今日已服 ✓' : '今日服药打卡'}
                      </button>
                      <button type="button" className="btn-plain" onClick={() => startEditMeta(m.id)}>规格/库存</button>
                      <button type="button" className="btn-plain" onClick={() => onOpenMed(m.id)}>详情/事件</button>
                    </div>
                  </div>
                  {runout && (
                    <p className="hint" style={{ margin: '4px 0 0', color: runout.lowStock ? '#B4553F' : undefined }}>
                      预计剩余 {runout.remainingDays} 天（约 {runout.runOutDate} 用完）{runout.lowStock ? ' · 建议尽快续药' : ''}
                    </p>
                  )}
                  {editingMetaId === m.id && (
                    <div className="form-grid" style={{ marginTop: 8 }}>
                      <label className="field"><span>规格</span>
                        <input value={metaDraft.spec} placeholder="如：10mg/片" onChange={(e) => setMetaDraft((d) => ({ ...d, spec: e.target.value }))} />
                      </label>
                      <label className="field"><span>当前余量（片/粒）</span>
                        <input type="number" inputMode="decimal" value={metaDraft.stockCount} onChange={(e) => setMetaDraft((d) => ({ ...d, stockCount: e.target.value }))} />
                      </label>
                      <label className="field"><span>每日用量</span>
                        <input type="number" inputMode="decimal" value={metaDraft.dailyUnits} onChange={(e) => setMetaDraft((d) => ({ ...d, dailyUnits: e.target.value }))} />
                      </label>
                      <div className="form-actions" style={{ alignItems: 'flex-end' }}>
                        <button type="button" className="btn btn-primary btn-mini" disabled={busy} onClick={() => void saveMeta(m.id)}>保存</button>
                        <button type="button" className="btn btn-secondary btn-mini" onClick={() => setEditingMetaId(null)}>取消</button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {plans.paused.length > 0 && (
        <section className="card" style={{ padding: 'var(--sp-3)' }}>
          <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>已暂停用药（{plans.paused.length}）</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {plans.paused.map((m) => (
              <div key={m.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 8px', borderRadius: 6, background: 'var(--bg-sunken)', fontSize: 13 }}>
                <span>
                  <b>{m.name}</b> <span className="chip chip-sm" style={{ color: '#B47A1F' }}>已暂停</span>
                  <span className="hint" style={{ marginLeft: 8 }}>{[m.dose, m.frequency].filter(Boolean).join(' · ')}</span>
                </span>
                <button type="button" className="btn-plain" onClick={() => onOpenMed(m.id)}>记录恢复 / 查看</button>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="card" style={{ padding: 'var(--sp-3)' }}>
        <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>历史方案对比（已停用 / 历史处方 {plans.history.length}）</h3>
        {plans.history.length === 0 ? (
          <p className="hint" style={{ margin: 0 }}>暂无历史停用或历史处方记录。</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {plans.history.map((m) => (
              <div key={m.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 8px', borderRadius: 6, background: 'var(--bg-sunken)', fontSize: 13 }}>
                <span>
                  <b>{m.name}</b> <span className="chip chip-sm">{medStatusLabel(m.status)}</span>
                  <span className="hint" style={{ marginLeft: 8 }}>{[m.dose, m.frequency, m.startDate && m.endDate ? `${m.startDate} ~ ${m.endDate}` : m.startDate].filter(Boolean).join(' · ')}</span>
                </span>
                <button type="button" className="btn-plain" onClick={() => onOpenMed(m.id)}>查看</button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
