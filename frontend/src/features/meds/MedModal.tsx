// 用药弹窗：复刻老版 js/app.modal.js 的用药查看/编辑（med-edit / openMedicationForm）。
// 字段：name* / dose / frequency / route(select) / status(select) / startDate / endDate /
// purpose / visitId(select 关联就诊) / infoDate / sourceRef / toVerify / note。
// 药品保存走 api.putHistory({ medications: next })；删除同理；保存后关闭。
// 剂量调整、不良反应、停药与开始服用作为独立事件存入 organizer.medEvents，
// 在已保存药品上单独管理，不改写当前剂量/状态，避免两个写请求半成功。
import { useState } from 'react';
import { Icon } from '../../components/icons';
import { useModal } from '../../components/Modal';
import { useStore } from '../../store/useStore';
import { showWriteError } from '../../lib/writeFeedback';
import { todayISO } from '../../lib/todos';
import { api } from '../../api/client';
import type { Medication } from '../../api/types';
import {
  MED_EVENT_KINDS,
  MED_STATUS,
  appendMedEvent,
  createMedEvent,
  medEventLabel,
  medEventsFor,
  medStatusConflict,
  medStatusLabel,
  normalizeMedStatus,
  removeMedEvent,
  type MedEvent,
  type MedEventKind,
} from './medEvents';
import { visitDisplayLabels } from './medVisit';

const uid = () => 'med' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const ROUTES = ['口服', '外用', '滴眼', '滴鼻', '吸入', '注射', '含服', '其他'];
const STATUS = MED_STATUS;

type OrganizerWrite = {
  putOrganizer: (
    patch: Record<string, unknown>,
    version: string | undefined,
  ) => Promise<{ ok: boolean; snapshotVersion?: string }>;
};

async function writeOrganizer(patch: Record<string, unknown>, version: string | undefined) {
  const client = api as unknown as OrganizerWrite;
  if (typeof client.putOrganizer !== 'function') throw new Error('当前版本不支持保存用药事件');
  return client.putOrganizer(patch, version);
}

type Draft = {
  name: string;
  dose: string;
  frequency: string;
  route: string;
  status: string;
  startDate: string;
  endDate: string;
  purpose: string;
  visitId: string;
  infoDate: string;
  sourceRef: string;
  toVerify: string;
  note: string;
};

const emptyDraft = (): Draft => ({
  name: '', dose: '', frequency: '', route: '口服', status: 'unknown',
  startDate: '', endDate: '', purpose: '', visitId: '',
  infoDate: '', sourceRef: '', toVerify: '', note: '',
});

const fromMed = (m: Medication): Draft => ({
  name: m.name || '', dose: m.dose || '', frequency: m.frequency || '',
  route: m.route || '口服', status: normalizeMedStatus(m.status),
  startDate: m.startDate || '', endDate: m.endDate || '',
  purpose: m.purpose || '', visitId: m.visitId || '',
  infoDate: m.infoDate || '', sourceRef: m.sourceRef || '', toVerify: m.toVerify || '',
  note: m.note || '',
});

const statusLabel = (s: unknown) => medStatusLabel(s);

export interface OpenMedModalArgs {
  mode: 'view' | 'edit';
  med?: Medication | null;
  /** 新建时预填关联就诊 */
  presetVisitId?: string;
  onSaved?: () => void;
  onDeleted?: () => void;
}

export function useMedModal() {
  const { openModal, closeModal } = useModal();
  return (args: OpenMedModalArgs) => {
    openModal(<MedModalBody {...args} close={closeModal} />);
  };
}

function MedModalBody({ mode, med, presetVisitId, onSaved, onDeleted, close }: OpenMedModalArgs & { close: () => void }) {
  const [curMode, setCurMode] = useState<'view' | 'edit'>(mode === 'edit' || !med ? 'edit' : 'view');
  const { data, reload } = useStore();
  const meds = data?.medications ?? [];
  const visits = data?.visits ?? [];
  const [draft, setDraft] = useState<Draft>(med ? fromMed(med) : { ...emptyDraft(), visitId: presetVisitId || '' });
  const [saving, setSaving] = useState(false);
  const [eventBusy, setEventBusy] = useState(false);
  const [eventKind, setEventKind] = useState<MedEventKind>('dose');
  const [eventDate, setEventDate] = useState(() => todayISO());
  const [eventDose, setEventDose] = useState('');
  const [eventNote, setEventNote] = useState('');
  const busy = saving || eventBusy;
  const events = med ? medEventsFor(data, med.id) : [];
  const visitLabels = visitDisplayLabels(visits);

  const save = async () => {
    if (!draft.name.trim() || busy) return;
    const conflict = medStatusConflict(draft, todayISO());
    if (conflict && !window.confirm(`用药记录存在矛盾：${conflict}。\n仍要按当前内容保存吗？保存后摘要会将其标为「待核实」，不会自动当作在服。`)) return;
    setSaving(true);
    try {
      let next: Medication[];
      if (med) {
        next = meds.map((m) => (m.id === med.id ? ({ ...m, ...draft } as Medication) : m));
      } else {
        next = [...meds, { ...draft, id: uid(), createdAt: Date.now() } as unknown as Medication];
      }
      await api.putHistory({ medications: next }, data?.snapshotVersion);
      await reload();
      onSaved?.();
      close();
    } catch (error) {
      showWriteError(error);
    } finally {
      setSaving(false);
    }
  };

  const del = async () => {
    if (!med || busy) return;
    if (!window.confirm('删除这条用药记录？关联的用药事件会保留但不再显示。')) return;
    setSaving(true);
    try {
      await api.putHistory({ medications: meds.filter((m) => m.id !== med.id) }, data?.snapshotVersion);
      await reload();
      onDeleted?.();
      close();
    } catch (error) {
      showWriteError(error);
    } finally {
      setSaving(false);
    }
  };

  const addEvent = async () => {
    if (!med || busy) return;
    if (!eventDate.trim()) return;
    if (eventKind === 'dose' && !eventDose.trim()) return;
    setEventBusy(true);
    try {
      const event = createMedEvent({
        medId: med.id,
        date: eventDate,
        kind: eventKind,
        dose: eventKind === 'dose' || eventKind === 'start' ? eventDose : '',
        note: eventNote,
      });
      await writeOrganizer({ medEvents: appendMedEvent(data, event) }, data?.snapshotVersion);
      await reload();
      setEventDose('');
      setEventNote('');
    } catch (error) {
      showWriteError(error);
    } finally {
      setEventBusy(false);
    }
  };

  const removeEvent = async (event: MedEvent) => {
    if (!med || busy) return;
    if (!window.confirm('删除这条用药记录？药品本身不会改变。')) return;
    setEventBusy(true);
    try {
      await writeOrganizer(
        { medEvents: removeMedEvent(data, med.id, event.id) },
        data?.snapshotVersion,
      );
      await reload();
    } catch (error) {
      showWriteError(error);
    } finally {
      setEventBusy(false);
    }
  };

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));

  const eventsPanel = (
    <section style={{ marginTop: 'var(--sp-5)' }}>
      <div className="card-head">
        <h2>用药记录</h2>
        <span className="hint">独立保存 · 不自动修改当前剂量或状态</span>
      </div>
      {!med ? (
        <p className="hint">先保存药品，再记录日期、剂量调整、不良反应或停药；事件单独保存，不改写药品记录。</p>
      ) : (
        <>
          <div className="form-grid">
            <label className="field">
              <span>记录日期 *</span>
              <input type="date" value={eventDate} onChange={(e) => setEventDate(e.target.value)} />
            </label>
            <label className="field">
              <span>类型</span>
              <select value={eventKind} onChange={(e) => setEventKind(e.target.value as MedEventKind)}>
                {MED_EVENT_KINDS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            {eventKind === 'dose' || eventKind === 'start' ? (
              <label className="field">
                <span>{eventKind === 'dose' ? '当时剂量' : '起始剂量（可选）'}</span>
                <input
                  maxLength={60}
                  value={eventDose}
                  onChange={(e) => setEventDose(e.target.value)}
                  placeholder="如 5mg；仅记录，不改当前剂量"
                />
              </label>
            ) : null}
            <label className="field">
              <span>说明</span>
              <input
                maxLength={300}
                value={eventNote}
                onChange={(e) => setEventNote(e.target.value)}
                placeholder={eventKind === 'reaction' ? '如 皮疹、恶心' : eventKind === 'stop' ? '如 医嘱停药、原因' : '补充说明'}
              />
            </label>
          </div>
          <div className="form-actions" style={{ marginTop: 'var(--sp-3)' }}>
            <button
              className="btn btn-secondary"
              type="button"
              disabled={busy || !eventDate.trim() || (eventKind === 'dose' && !eventDose.trim())}
              onClick={() => void addEvent()}
            >
              {eventBusy ? '保存中…' : '添加记录'}
            </button>
            <span className="hint">事件按药品 id 与当前成员隔离保存；不会更改上方药品的剂量、状态或停用日期。</span>
          </div>
          {events.length ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--sp-2)', marginTop: 'var(--sp-3)' }}>
              {events.map((event) => (
                <div className="row" key={event.id}>
                  <div className="row-main">
                    <p className="row-title">{event.date || '日期未确认'} · {medEventLabel(event.kind) || event.kind}</p>
                    <p className="row-sub">{[event.dose, event.note].filter(Boolean).join('　·　') || '未填写补充说明'}</p>
                  </div>
                  <div className="row-act">
                    <button
                      className="btn-plain"
                      type="button"
                      disabled={busy}
                      style={{ color: '#B4553F' }}
                      onClick={() => void removeEvent(event)}
                    >
                      删除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="hint" style={{ marginTop: 'var(--sp-3)' }}>还没有记录。</p>
          )}
        </>
      )}
    </section>
  );

  if (curMode === 'view' && med) {
    const rows: [string, string][] = [
      ['药名 / 规格', med.name],
      ['剂量', med.dose],
      ['频次', med.frequency],
      ['途径', med.route],
      ['状态', statusLabel(med.status)],
      ['开始日期', med.startDate],
      ['停止日期', med.endDate],
      ['用途', med.purpose],
      ['关联就诊', med.visitId ? (visitLabels.get(med.visitId) || '') : ''],
      ['信息日期', med.infoDate],
      ['来源', med.sourceRef],
      ['待核实', med.toVerify],
      ['备注', med.note],
    ];
    return (
      <>
        <div className="modal-head">
          <div>
            <h2>{med.name || '用药'}</h2>
            <p>{[med.dose, med.frequency, statusLabel(med.status)].filter(Boolean).join(' · ')}</p>
          </div>
          <button className="modal-close" type="button" aria-label="关闭" onClick={close}><Icon name="close" /></button>
        </div>
        <div className="form-grid">
          {rows.filter(([, v]) => v).map(([k, v]) => (
            <div className="field" key={k}>
              <span>{k}</span>
              <p style={{ margin: 0, fontSize: 14 }}>{v}</p>
            </div>
          ))}
        </div>
        {eventsPanel}
        <div className="form-actions" style={{ marginTop: 'var(--sp-5)' }}>
          <button className="btn btn-primary" type="button" disabled={busy} onClick={() => setCurMode('edit')}><Icon name="edit" />编辑</button>
          <button className="btn btn-secondary" type="button" disabled={busy} style={{ color: '#B4553F' }} onClick={() => void del()}>删除</button>
          <button className="btn btn-secondary" type="button" onClick={close}>关闭</button>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="modal-head">
        <div>
          <h2>{med ? '编辑用药' : '记一次用药'}</h2>
          <p>历史处方不自动视为当前用药；本记录不构成续药、停药或调整剂量指令</p>
        </div>
        <button className="modal-close" type="button" aria-label="关闭" onClick={close}><Icon name="close" /></button>
      </div>
      <div className="form-grid">
        <label className="field"><span>药名 / 规格 *</span><input maxLength={80} value={draft.name} onChange={(e) => set('name', e.target.value)} placeholder="通用名 + 商品名" /></label>
        <label className="field"><span>剂量</span><input maxLength={60} value={draft.dose} onChange={(e) => set('dose', e.target.value)} placeholder="如 5mg" /></label>
        <label className="field"><span>频次</span><input maxLength={60} value={draft.frequency} onChange={(e) => set('frequency', e.target.value)} placeholder="如 每日一次" /></label>
        <label className="field"><span>途径</span><select value={draft.route} onChange={(e) => set('route', e.target.value)}>{ROUTES.map((r) => <option key={r} value={r}>{r}</option>)}</select></label>
        <label className="field"><span>状态</span><select value={draft.status} onChange={(e) => set('status', e.target.value)}>{STATUS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="field"><span>开始日期</span><input type="date" value={draft.startDate} onChange={(e) => set('startDate', e.target.value)} /></label>
        <label className="field"><span>停止日期</span><input type="date" value={draft.endDate} onChange={(e) => set('endDate', e.target.value)} /></label>
        <label className="field"><span>用途</span><input maxLength={120} value={draft.purpose} onChange={(e) => set('purpose', e.target.value)} placeholder="治什么问题、谁开的" /></label>
        <label className="field"><span>关联就诊</span><select value={draft.visitId} onChange={(e) => set('visitId', e.target.value)}><option value="">（不关联）</option>{visits.map((v) => <option key={v.id} value={v.id}>{visitLabels.get(v.id) || `${v.date} ${v.visitType || '就诊'}`}</option>)}</select></label>
        <label className="field"><span>信息日期</span><input type="date" value={draft.infoDate} onChange={(e) => set('infoDate', e.target.value)} /></label>
        <label className="field"><span>来源</span><input maxLength={200} value={draft.sourceRef} onChange={(e) => set('sourceRef', e.target.value)} /></label>
        <label className="field"><span>待核实</span><input maxLength={300} value={draft.toVerify} onChange={(e) => set('toVerify', e.target.value)} /></label>
        <label className="field"><span>备注</span><input maxLength={300} value={draft.note} onChange={(e) => set('note', e.target.value)} /></label>
      </div>
      {eventsPanel}
      <div className="form-actions">
        <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void save()}>{saving ? '保存中…' : '保存'}</button>
        {med ? <button className="btn btn-secondary" type="button" disabled={busy} style={{ color: '#B4553F' }} onClick={() => void del()}>删除</button> : null}
        <button className="btn btn-secondary" type="button" onClick={() => (med ? setCurMode('view') : close())}>取消</button>
      </div>
    </>
  );
}
