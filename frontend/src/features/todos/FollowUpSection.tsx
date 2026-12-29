// 复查与随访管理 + 未来 30 天健康日历（存储在当前成员 organizer.followUps）。
import { useMemo, useState } from 'react';
import { Icon } from '../../components/icons';
import { useStore } from '../../store/useStore';
import { api } from '../../api/client';
import { showWriteError } from '../../lib/writeFeedback';
import { allTodos, followTypeLabel, todayISO } from '../../lib/todos';
import { readCustomThemes } from '../themes/themesModel';
import {
  buildCalendar30Days,
  compareReportWithPrevious,
  completeFollowUp,
  deriveFollowUpStatus,
  extractFollowUpCandidatesFromVisits,
  parseFollowUpPlans,
  postponeFollowUp,
  skipFollowUp,
  type FollowUpPlan,
  type FollowUpStatus,
} from './followUpModel';

const STATUS_META: Record<FollowUpStatus, { label: string; color?: string }> = {
  pending_confirm: { label: '待确认', color: '#B47A1F' },
  scheduled: { label: '待复查', color: 'var(--pine-600)' },
  overdue: { label: '已逾期', color: '#B4553F' },
  completed: { label: '已完成', color: 'var(--ink-4)' },
  skipped: { label: '已跳过', color: 'var(--ink-4)' },
};

const INTERVAL_PRESETS = [
  { label: '单次复查（无周期）', days: 0 },
  { label: '每 1 个月（30 天）', days: 30 },
  { label: '每 3 个月（90 天）', days: 90 },
  { label: '每 6 个月（180 天）', days: 180 },
  { label: '每 1 年（365 天）', days: 365 },
];

export function FollowUpSection({
  mode,
  go,
}: {
  mode: 'plans' | 'calendar';
  go: (to: string) => void;
}) {
  const { data, reload } = useStore();
  const [filter, setFilter] = useState<'all' | FollowUpStatus>('all');
  const [adding, setAdding] = useState(false);
  const [completingId, setCompletingId] = useState<string | null>(null);
  const [completeVisitId, setCompleteVisitId] = useState('');
  const [completeReportId, setCompleteReportId] = useState('');
  const [busy, setBusy] = useState(false);

  const [draft, setDraft] = useState({
    title: '',
    themeId: '',
    followType: 'lab' as FollowUpPlan['followType'],
    dueDate: todayISO(),
    intervalDays: 0,
    note: '',
  });

  const organizer = (data as { organizer?: Record<string, unknown> } | null)?.organizer;
  const plans = useMemo(() => parseFollowUpPlans(organizer?.followUps), [organizer]);
  const themes = useMemo(() => readCustomThemes(data), [data]);
  const visits = data?.visits ?? [];
  const reports = data?.reports ?? [];
  const labs = data?.labs ?? [];
  const done = (data?.done ?? {}) as Record<string, boolean>;
  const today = todayISO();

  const candidates = useMemo(
    () => extractFollowUpCandidatesFromVisits(visits, plans),
    [visits, plans],
  );

  const calendar = useMemo(
    () => buildCalendar30Days(plans, data ? allTodos(data) : [], done, today),
    [plans, data, done, today],
  );

  const savePlans = async (nextPlans: FollowUpPlan[]) => {
    if (!data || busy) return;
    setBusy(true);
    try {
      await api.putOrganizer({ followUps: nextPlans }, data.snapshotVersion);
      await reload();
    } catch (error) {
      showWriteError(error);
    } finally {
      setBusy(false);
    }
  };

  const addPlan = async () => {
    if (!draft.title.trim()) return;
    const item: FollowUpPlan = {
      id: 'fu-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      title: draft.title.trim(),
      themeId: draft.themeId || undefined,
      followType: draft.followType,
      dueDate: draft.dueDate,
      intervalDays: draft.intervalDays > 0 ? draft.intervalDays : undefined,
      status: 'scheduled',
      note: draft.note.trim() || undefined,
      createdAt: Date.now(),
    };
    await savePlans([item, ...plans]);
    setDraft({ title: '', themeId: '', followType: 'lab', dueDate: todayISO(), intervalDays: 0, note: '' });
    setAdding(false);
  };

  const acceptCandidate = async (cand: FollowUpPlan) => {
    await savePlans([{ ...cand, status: 'scheduled' }, ...plans]);
  };

  const confirmPlan = async (id: string) => {
    await savePlans(plans.map((p) => (p.id === id ? { ...p, status: 'scheduled' } : p)));
  };

  const handlePostpone = async (plan: FollowUpPlan, days: number) => {
    const next = postponeFollowUp(plan, days, today);
    await savePlans(plans.map((p) => (p.id === plan.id ? next : p)));
  };

  const handleSkip = async (plan: FollowUpPlan) => {
    const { updated, nextPlan } = skipFollowUp(plan, today);
    const list = plans.map((p) => (p.id === plan.id ? updated : p));
    if (nextPlan) list.unshift(nextPlan);
    await savePlans(list);
  };

  const handleComplete = async (plan: FollowUpPlan) => {
    const { updated, nextPlan } = completeFollowUp(plan, {
      visitId: completeVisitId || undefined,
      reportId: completeReportId || undefined,
      completedDate: today,
    });
    const list = plans.map((p) => (p.id === plan.id ? updated : p));
    if (nextPlan) list.unshift(nextPlan);
    await savePlans(list);
    setCompletingId(null);
    setCompleteVisitId('');
    setCompleteReportId('');
  };

  const deletePlan = async (id: string) => {
    await savePlans(plans.filter((p) => p.id !== id));
  };

  if (mode === 'calendar') {
    return (
      <div className="stack">
        {calendar.overdue.length > 0 && (
          <section className="card" style={{ borderLeft: '3px solid #B4553F' }}>
            <div className="card-head">
              <h2 style={{ color: '#B4553F' }}>已逾期（{calendar.overdue.length}）</h2>
            </div>
            {calendar.overdue.map((item) => (
              <div className="task" key={`${item.kind}:${item.id}`}>
                <div className="task-body">
                  <p className="task-text">
                    <span className="chip chip-sm">{item.kind === 'followup' ? '复查计划' : '待办'}</span>{' '}
                    {item.title} <span className="chip chip-sm">{followTypeLabel(item.followType)}</span>
                  </p>
                  <p className="task-meta flag">原定 {item.date}{item.meta ? ` · ${item.meta}` : ''}</p>
                </div>
              </div>
            ))}
          </section>
        )}

        <section className="card">
          <div className="card-head">
            <h2>未来 30 天健康日历</h2>
            <span className="hint">{calendar.days.reduce((n, d) => n + d.items.length, 0)} 项安排</span>
          </div>
          {calendar.days.length === 0 ? (
            <p className="hint" style={{ margin: '8px 0 0' }}>未来 30 天内暂无已排期的复查计划或待办事项。</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {calendar.days.map((day) => (
                <div key={day.date} style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--bg-sunken)' }}>
                  <p style={{ margin: '0 0 6px', fontWeight: 600, fontSize: 13 }}>
                    {day.date} {day.date === today ? '（今天）' : ''}
                  </p>
                  {day.items.map((item) => (
                    <div key={`${item.kind}:${item.id}`} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '3px 0', fontSize: 13 }}>
                      <span>
                        <span className="chip chip-sm">{item.kind === 'followup' ? '复查' : '待办'}</span>{' '}
                        {item.title}
                      </span>
                      <span className="hint" style={{ margin: 0 }}>{followTypeLabel(item.followType)}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    );
  }

  const filteredPlans = plans.filter((p) => filter === 'all' || deriveFollowUpStatus(p, today) === filter);

  return (
    <div className="stack">
      {candidates.length > 0 && (
        <section className="card" style={{ borderLeft: '3px solid #B47A1F' }}>
          <div className="card-head">
            <h2>从病历发现的复查建议（待确认 {candidates.length}）</h2>
          </div>
          <p className="hint" style={{ margin: '0 0 8px' }}>以下建议识别自就诊记录摘要/备注，确认后才加入复查计划：</p>
          {candidates.map((cand) => (
            <div className="task" key={cand.id}>
              <div className="task-body">
                <p className="task-text">{cand.title} <span className="chip chip-sm">预计 {cand.dueDate}</span></p>
                <p className="task-meta">{cand.note}</p>
              </div>
              <button className="btn btn-primary btn-mini" type="button" disabled={busy} onClick={() => void acceptCandidate(cand)}>
                确认加入
              </button>
            </div>
          ))}
        </section>
      )}

      <section className="card">
        <div className="card-head" style={{ margin: '0 0 10px' }}>
          <h2>复查与随访计划</h2>
          <button className="btn btn-primary btn-mini" type="button" onClick={() => setAdding((v) => !v)}>
            <Icon name="plus" />新建复查计划
          </button>
        </div>

        <div className="chip-tabs" style={{ marginBottom: 10 }}>
          {([
            ['all', '全部'],
            ['overdue', '已逾期'],
            ['scheduled', '待复查'],
            ['pending_confirm', '待确认'],
            ['completed', '已完成'],
            ['skipped', '已跳过'],
          ] as const).map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={'chip-tab' + (filter === k ? ' is-on' : '')}
              onClick={() => setFilter(k)}
            >
              {label}
            </button>
          ))}
        </div>

        {adding && (
          <div className="card" style={{ margin: '0 0 12px', background: 'var(--bg-sunken)', padding: 'var(--sp-3)' }}>
            <div className="form-grid">
              <label className="field wide"><span>复查内容 *</span>
                <input
                  value={draft.title}
                  maxLength={120}
                  placeholder="例如：复查血常规与甲功"
                  onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
                />
              </label>
              <label className="field"><span>类型</span>
                <select value={draft.followType} onChange={(e) => setDraft((d) => ({ ...d, followType: e.target.value as FollowUpPlan['followType'] }))}>
                  <option value="lab">复查化验</option>
                  <option value="exam">定期检查</option>
                  <option value="visit">复诊</option>
                  <option value="other">其他</option>
                </select>
              </label>
              <label className="field"><span>计划日期</span>
                <input type="date" value={draft.dueDate} onChange={(e) => setDraft((d) => ({ ...d, dueDate: e.target.value }))} />
              </label>
              <label className="field"><span>复查周期</span>
                <select value={draft.intervalDays} onChange={(e) => setDraft((d) => ({ ...d, intervalDays: Number(e.target.value) }))}>
                  {INTERVAL_PRESETS.map((p) => <option key={p.days} value={p.days}>{p.label}</option>)}
                </select>
              </label>
              <label className="field"><span>关联健康主题</span>
                <select value={draft.themeId} onChange={(e) => setDraft((d) => ({ ...d, themeId: e.target.value }))}>
                  <option value="">（不关联）</option>
                  {themes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </label>
              <label className="field wide"><span>备注</span>
                <input value={draft.note} maxLength={160} placeholder="如：空腹抽血、携带上次报告" onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))} />
              </label>
            </div>
            <div className="form-actions">
              <button className="btn btn-primary" type="button" disabled={busy || !draft.title.trim()} onClick={() => void addPlan()}>保存计划</button>
              <button className="btn btn-secondary" type="button" onClick={() => setAdding(false)}>取消</button>
            </div>
          </div>
        )}

        {filteredPlans.length === 0 ? (
          <p className="hint" style={{ margin: '8px 0 0' }}>暂无符合条件的复查计划。</p>
        ) : (
          filteredPlans.map((plan) => {
            const st = deriveFollowUpStatus(plan, today);
            const meta = STATUS_META[st];
            const theme = themes.find((t) => t.id === plan.themeId);
            const deltas = plan.completedReportId ? compareReportWithPrevious(plan.completedReportId, labs, reports) : [];
            const isCompleting = completingId === plan.id;
            return (
              <div className={`task ${st === 'completed' || st === 'skipped' ? 'done' : ''}`} key={plan.id} style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <div className="task-body">
                    <p className="task-text">
                      <span className="chip chip-sm" style={meta.color ? { color: meta.color } : undefined}>{meta.label}</span>{' '}
                      <b>{plan.title}</b>{' '}
                      <span className="chip chip-sm">{followTypeLabel(plan.followType)}</span>
                      {theme && <span className="chip chip-sm" style={{ cursor: 'pointer' }} onClick={() => go('themes')}>主题：{theme.name}</span>}
                    </p>
                    <p className="task-meta">
                      计划日期：{plan.dueDate || '未定'}
                      {plan.intervalDays ? ` · 每 ${plan.intervalDays} 天周期` : ''}
                      {plan.completedAt ? ` · 完成于 ${plan.completedAt}` : ''}
                      {plan.note ? ` · ${plan.note}` : ''}
                    </p>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    {st === 'pending_confirm' && (
                      <button className="btn btn-primary btn-mini" type="button" disabled={busy} onClick={() => void confirmPlan(plan.id)}>确认</button>
                    )}
                    {(st === 'scheduled' || st === 'overdue') && (
                      <>
                        <button className="btn btn-primary btn-mini" type="button" disabled={busy} onClick={() => { setCompletingId(plan.id); setCompleteVisitId(''); setCompleteReportId(''); }}>完成复查</button>
                        <button className="btn btn-secondary btn-mini" type="button" disabled={busy} onClick={() => void handlePostpone(plan, 7)}>延期7天</button>
                        <button className="btn btn-secondary btn-mini" type="button" disabled={busy} onClick={() => void handlePostpone(plan, 30)}>延期30天</button>
                        <button className="btn-plain" type="button" disabled={busy} onClick={() => void handleSkip(plan)}>跳过</button>
                      </>
                    )}
                    <button className="btn-plain" type="button" style={{ color: '#B4553F' }} disabled={busy} onClick={() => void deletePlan(plan.id)}>删除</button>
                  </div>
                </div>

                {isCompleting && (
                  <div style={{ marginTop: 8, padding: 10, borderRadius: 8, background: 'var(--bg-sunken)' }}>
                    <p style={{ margin: '0 0 6px', fontSize: 12.5 }}><b>完成复查并关联记录</b>（可选关联实际就诊或新报告，周期计划将自动安排下一次复查）：</p>
                    <div className="form-grid">
                      <label className="field"><span>关联就诊</span>
                        <select value={completeVisitId} onChange={(e) => setCompleteVisitId(e.target.value)}>
                          <option value="">（暂不关联）</option>
                          {visits.map((v) => <option key={v.id} value={v.id}>{v.date} · {v.hospital || v.department || v.diagnosis || '就诊'}</option>)}
                        </select>
                      </label>
                      <label className="field"><span>关联新报告（自动比对上次变化）</span>
                        <select value={completeReportId} onChange={(e) => setCompleteReportId(e.target.value)}>
                          <option value="">（暂不关联）</option>
                          {reports.map((r) => <option key={r.id} value={r.id}>{r.date} · {r.title || '未命名报告'}</option>)}
                        </select>
                      </label>
                    </div>
                    <div className="form-actions" style={{ marginTop: 8 }}>
                      <button className="btn btn-primary btn-mini" type="button" disabled={busy} onClick={() => void handleComplete(plan)}>确认完成</button>
                      <button className="btn btn-secondary btn-mini" type="button" onClick={() => setCompletingId(null)}>取消</button>
                    </div>
                  </div>
                )}

                {deltas.length > 0 && (
                  <div style={{ marginTop: 8, padding: '6px 10px', borderRadius: 8, background: 'var(--bg-sunken)', fontSize: 12 }}>
                    <b>复查前后变化（对比上次检查）：</b>
                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 4 }}>
                      {deltas.slice(0, 6).map((d) => (
                        <span key={`${d.name}-${d.unit}`} className="chip chip-sm">
                          {d.name}：{d.previousValue} → {d.currentValue} {d.unit} ({d.direction === 'up' ? '↑' : d.direction === 'down' ? '↓' : '→'})
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </section>
    </div>
  );
}
