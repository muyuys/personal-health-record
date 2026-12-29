// 快速录入中心：统一「＋ 新增记录」入口，支持 8 类健康记录、最近使用、常用模板、复制上次记录与连续录入。
import { useState } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/icons';
import { useModal } from '../../components/Modal';
import { useStore } from '../../store/useStore';
import { useReportModal } from '../reports/ReportModal';
import { useMedModal } from '../meds/MedModal';
import { useTodoModal } from '../todos/TodoModal';

export type QuickEntryKind =
  | 'menu'
  | 'bp'
  | 'weight'
  | 'symptom'
  | 'note';

interface QuickActionDef {
  id: string;
  label: string;
  desc: string;
  icon: string;
}

const ACTIONS: QuickActionDef[] = [
  { id: 'report', label: '上传检查报告', desc: '上传原件并可选录入检验指标', icon: 'file' },
  { id: 'visit', label: '记录一次就诊', desc: '门诊/复诊医院、诊断与医嘱', icon: 'calendar' },
  { id: 'bp', label: '记录血压 / 心率', desc: '支持复制上次、连续录入', icon: 'heart' },
  { id: 'weight', label: '记录体重', desc: '体重与腰围，支持复制上次', icon: 'trend' },
  { id: 'symptom', label: '记录症状', desc: '部位、程度与模板快捷填入', icon: 'sparkle' },
  { id: 'med', label: '记录用药', desc: '新增或调整处方与剂量', icon: 'pill' },
  { id: 'followup', label: '添加复查计划', desc: '安排下次复诊或周期随访', icon: 'check' },
  { id: 'note', label: '随手记', desc: '快速记下日常不适、饮食或待问问题', icon: 'edit' },
];

const SYMPTOM_TEMPLATES = [
  { part: '头部', severity: 3, note: '轻度头痛/头晕' },
  { part: '全身', severity: 4, note: '乏力、易疲劳' },
  { part: '睡眠', severity: 4, note: '入睡困难/早醒' },
  { part: '胃肠', severity: 3, note: '腹胀/胃部不适' },
];

const recentActions: string[] = [];

function markRecent(id: string) {
  const idx = recentActions.indexOf(id);
  if (idx >= 0) recentActions.splice(idx, 1);
  recentActions.unshift(id);
  if (recentActions.length > 4) recentActions.length = 4;
}

const todayISO = () => new Date().toISOString().slice(0, 10);
const nowHHMM = () => {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const uid = (p: string) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function QuickEntryBody({ go, close }: { go: (to: string) => void; close: () => void }) {
  const { data, reload } = useStore();
  const openReport = useReportModal();
  const openMed = useMedModal();
  const openTodo = useTodoModal();

  const [view, setView] = useState<QuickEntryKind>('menu');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [savedCount, setSavedCount] = useState(0);

  // BP / Heart rate
  const [bpDate, setBpDate] = useState(todayISO);
  const [bpTime, setBpTime] = useState(nowHHMM);
  const [systolic, setSystolic] = useState('');
  const [diastolic, setDiastolic] = useState('');
  const [pulse, setPulse] = useState('');
  const [bpNote, setBpNote] = useState('');

  // Weight
  const [wDate, setWDate] = useState(todayISO);
  const [kg, setKg] = useState('');
  const [waist, setWaist] = useState('');
  const [wNote, setWNote] = useState('');

  // Symptom / Note
  const [sDate, setSDate] = useState(todayISO);
  const [sPart, setSPart] = useState('');
  const [sSeverity, setSSeverity] = useState('3');
  const [sNote, setSNote] = useState('');

  const handlePick = (id: string) => {
    markRecent(id);
    setMsg(null);
    setErr(null);
    if (id === 'report') {
      close();
      openReport({ mode: 'edit', onSaved: () => void reload() });
      return;
    }
    if (id === 'visit') {
      close();
      go('new-visit');
      return;
    }
    if (id === 'med') {
      close();
      openMed({ mode: 'edit', onSaved: () => void reload() });
      return;
    }
    if (id === 'followup') {
      close();
      openTodo({ onSaved: () => void reload() });
      return;
    }
    if (id === 'bp' || id === 'weight' || id === 'symptom' || id === 'note') {
      if (id === 'note') {
        setSPart('随手记');
        setSSeverity('');
      }
      setView(id);
    }
  };

  const copyLastBp = () => {
    const last = (data?.vitals ?? []).slice().reverse().find((v) => v.systolic != null || v.diastolic != null || v.pulse != null);
    if (!last) {
      setErr('暂无历史血压/心率记录可复制');
      return;
    }
    setSystolic(last.systolic != null ? String(last.systolic) : '');
    setDiastolic(last.diastolic != null ? String(last.diastolic) : '');
    setPulse(last.pulse != null ? String(last.pulse) : '');
    setBpNote(last.note || '');
    setMsg(`已复制 ${last.date} 的记录`);
  };

  const copyLastWeight = () => {
    const last = (data?.weights ?? []).slice().reverse()[0];
    if (!last) {
      setErr('暂无历史体重记录可复制');
      return;
    }
    setKg(last.kg != null ? String(last.kg) : '');
    setWaist(last.waist != null ? String(last.waist) : '');
    setWNote(last.note || '');
    setMsg(`已复制 ${last.date} 的记录`);
  };

  const copyLastSymptom = () => {
    const last = (data?.symptoms ?? []).slice().reverse()[0];
    if (!last) {
      setErr('暂无历史症状记录可复制');
      return;
    }
    setSPart(last.part || '');
    setSSeverity(last.severity != null ? String(last.severity) : '');
    setSNote(last.note || '');
    setMsg(`已复制 ${last.date} 的记录`);
  };

  const saveBp = async (keepOpen: boolean) => {
    const sys = systolic.trim() ? Number(systolic) : null;
    const dia = diastolic.trim() ? Number(diastolic) : null;
    const pul = pulse.trim() ? Number(pulse) : null;
    if (sys === null && dia === null && pul === null) {
      setErr('请至少填写收缩压、舒张压或心率之一');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const next = [
        ...(data?.vitals ?? []),
        {
          id: uid('v'),
          date: bpDate || todayISO(),
          measuredTime: bpTime.trim() || undefined,
          systolic: sys,
          diastolic: dia,
          pulse: pul,
          note: bpNote.trim(),
        },
      ];
      await api.putHistory({ vitals: next }, data?.snapshotVersion);
      await reload();
      setSavedCount((c) => c + 1);
      if (keepOpen) {
        setSystolic('');
        setDiastolic('');
        setPulse('');
        setBpNote('');
        setBpTime(nowHHMM());
        setMsg('已保存！可继续录入下一条');
      } else {
        close();
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存血压/心率失败');
    } finally {
      setBusy(false);
    }
  };

  const saveWeight = async (keepOpen: boolean) => {
    const k = kg.trim() ? Number(kg) : null;
    const w = waist.trim() ? Number(waist) : null;
    if (k === null && w === null) {
      setErr('请填写体重或腰围');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const next = [
        ...(data?.weights ?? []),
        { id: uid('w'), date: wDate || todayISO(), kg: k, waist: w, note: wNote.trim() },
      ];
      await api.putState({ weights: next }, data?.snapshotVersion);
      await reload();
      setSavedCount((c) => c + 1);
      if (keepOpen) {
        setKg('');
        setWaist('');
        setWNote('');
        setMsg('已保存！可继续录入下一条');
      } else {
        close();
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存体重失败');
    } finally {
      setBusy(false);
    }
  };

  const saveSymptom = async (keepOpen: boolean) => {
    const part = sPart.trim() || (view === 'note' ? '随手记' : '');
    if (!part) {
      setErr('请填写部位或主题');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const sev = sSeverity.trim() ? Number(sSeverity) : null;
      const next = [
        ...(data?.symptoms ?? []),
        { id: uid('sym'), date: sDate || todayISO(), part, severity: sev, note: sNote.trim() },
      ];
      await api.putHistory({ symptoms: next }, data?.snapshotVersion);
      await reload();
      setSavedCount((c) => c + 1);
      if (keepOpen) {
        setSNote('');
        setMsg('已保存！可继续录入下一条');
      } else {
        close();
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存记录失败');
    } finally {
      setBusy(false);
    }
  };

  if (view === 'menu') {
    const recentDefs = recentActions
      .map((id) => ACTIONS.find((a) => a.id === id))
      .filter((a): a is QuickActionDef => !!a);

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {recentDefs.length > 0 ? (
          <div>
            <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 6 }}>最近使用</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {recentDefs.map((a) => (
                <button key={a.id} type="button" className="btn btn-secondary btn-mini" onClick={() => handlePick(a.id)}>
                  <Icon name={a.icon} /> {a.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(185px, 1fr))', gap: 10 }}>
          {ACTIONS.map((a) => (
            <button
              key={a.id}
              type="button"
              className="btn btn-secondary"
              style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', padding: '12px 14px', textAlign: 'left', gap: 4, height: 'auto' }}
              onClick={() => handlePick(a.id)}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                <Icon name={a.icon} /> {a.label}
              </span>
              <span style={{ fontSize: 12, color: 'var(--muted)', fontWeight: 400 }}>{a.desc}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <button type="button" className="btn btn-secondary btn-mini" onClick={() => { setView('menu'); setErr(null); setMsg(null); }}>
          ← 返回全部录入项
        </button>
        {savedCount > 0 ? <span className="tag">本次已连录 {savedCount} 条</span> : null}
      </div>

      {err ? <div className="notice notice--warn" role="alert">{err}</div> : null}
      {msg ? <div className="notice notice--info" role="status">{msg}</div> : null}

      {view === 'bp' ? (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-secondary btn-mini" onClick={copyLastBp}>复制上次记录</button>
            <button type="button" className="btn btn-secondary btn-mini" onClick={() => { setBpTime('07:30'); setBpNote('晨起静息测量'); }}>模板：晨起血压</button>
            <button type="button" className="btn btn-secondary btn-mini" onClick={() => { setBpTime('21:30'); setBpNote('睡前静息测量'); }}>模板：睡前血压</button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 10 }}>
            <label>日期<input type="date" value={bpDate} onChange={(e) => setBpDate(e.target.value)} /></label>
            <label>时刻<input type="time" value={bpTime} onChange={(e) => setBpTime(e.target.value)} /></label>
            <label>收缩压 (mmHg)<input type="number" inputMode="decimal" value={systolic} onChange={(e) => setSystolic(e.target.value)} placeholder="如 120" /></label>
            <label>舒张压 (mmHg)<input type="number" inputMode="decimal" value={diastolic} onChange={(e) => setDiastolic(e.target.value)} placeholder="如 78" /></label>
            <label>心率 (次/分)<input type="number" inputMode="numeric" value={pulse} onChange={(e) => setPulse(e.target.value)} placeholder="如 72" /></label>
          </div>
          <label>备注<input type="text" value={bpNote} onChange={(e) => setBpNote(e.target.value)} placeholder="如：静坐 5 分钟后左臂测量" /></label>
          <div className="form-actions">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void saveBp(false)}>保存</button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void saveBp(true)}>保存并继续录入</button>
          </div>
        </>
      ) : null}

      {view === 'weight' ? (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-secondary btn-mini" onClick={copyLastWeight}>复制上次记录</button>
            <button type="button" className="btn btn-secondary btn-mini" onClick={() => setWNote('晨起空腹测量')}>模板：晨起空腹</button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 }}>
            <label>日期<input type="date" value={wDate} onChange={(e) => setWDate(e.target.value)} /></label>
            <label>体重 (kg)<input type="number" step="0.1" inputMode="decimal" value={kg} onChange={(e) => setKg(e.target.value)} placeholder="如 65.4" /></label>
            <label>腰围 (cm)<input type="number" step="0.5" inputMode="decimal" value={waist} onChange={(e) => setWaist(e.target.value)} placeholder="可选" /></label>
          </div>
          <label>备注<input type="text" value={wNote} onChange={(e) => setWNote(e.target.value)} placeholder="如：晨起空腹" /></label>
          <div className="form-actions">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void saveWeight(false)}>保存</button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void saveWeight(true)}>保存并继续录入</button>
          </div>
        </>
      ) : null}

      {view === 'symptom' || view === 'note' ? (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-secondary btn-mini" onClick={copyLastSymptom}>复制上次记录</button>
            {view === 'symptom' ? SYMPTOM_TEMPLATES.map((t) => (
              <button
                key={t.part}
                type="button"
                className="btn btn-secondary btn-mini"
                onClick={() => { setSPart(t.part); setSSeverity(String(t.severity)); setSNote(t.note); }}
              >
                模板：{t.part}
              </button>
            )) : null}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 }}>
            <label>日期<input type="date" value={sDate} onChange={(e) => setSDate(e.target.value)} /></label>
            <label>{view === 'note' ? '主题/标签' : '部位/症状'}<input type="text" value={sPart} onChange={(e) => setSPart(e.target.value)} placeholder={view === 'note' ? '如：随手记 / 复诊提问' : '如：头部、胸闷'} /></label>
            {view === 'symptom' ? (
              <label>程度 (1-10)<input type="number" min={1} max={10} inputMode="numeric" value={sSeverity} onChange={(e) => setSSeverity(e.target.value)} /></label>
            ) : null}
          </div>
          <label>详细记录<textarea rows={3} value={sNote} onChange={(e) => setSNote(e.target.value)} placeholder="记录具体表现、诱因或想问医生的问题" /></label>
          <div className="form-actions">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void saveSymptom(false)}>保存</button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void saveSymptom(true)}>保存并继续录入</button>
          </div>
        </>
      ) : null}
    </div>
  );
}

export function useQuickEntryModal(go: (to: string) => void) {
  const { openModal, closeModal } = useModal();
  return () => {
    openModal(
      <>
        <div className="modal-head">
          <div>
            <h2>＋ 新增记录</h2>
            <p>统一快速录入中心：支持最近使用、常用模板、复制上次记录与连续录入（快捷键 Alt+N）</p>
          </div>
          <button className="modal-close" type="button" aria-label="关闭" onClick={closeModal}>
            <Icon name="close" />
          </button>
        </div>
        <QuickEntryBody go={go} close={closeModal} />
      </>,
      'wide',
    );
  };
}
