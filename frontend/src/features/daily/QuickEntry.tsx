// 连续录入与指定日期快捷补录：同类记录可按连续多天依次保存，也可在同一天快速追加下一条。
// 保存始终追加到当前成员快照的原始列表，不覆盖已有同日记录；失败保留当前输入与版本冲突提示。
import { useState } from 'react';
import { api } from '../../api/client';
import { useStore } from '../../store/useStore';
import { showWriteError } from '../../lib/writeFeedback';
import type { SleepLog, Snapshot, Symptom, Vital, Weight } from '../../api/types';
import { normalizeMeasuredTime } from './vitalsOrder';
import {
  QUICK_META,
  addDays,
  consecutiveDates,
  todayStr,
  type QuickSeg,
} from './QuickShared';
import { useMemoryDraft } from './useMemoryDraft';

interface Draft {
  kg: string;
  weightTag: string;
  measuredTime: string;
  systolic: string;
  diastolic: string;
  pulse: string;
  temperature: string;
  spo2: string;
  glucose: string;
  glucoseTag: string;
  hours: string;
  bedtime: string;
  wake: string;
  part: string;
  severity: string;
  trigger: string;
  note: string;
}

const blankDraft = (): Draft => ({
  kg: '',
  weightTag: 'morning',
  measuredTime: '',
  systolic: '',
  diastolic: '',
  pulse: '',
  temperature: '',
  spo2: '',
  glucose: '',
  glucoseTag: 'fasting',
  hours: '',
  bedtime: '',
  wake: '',
  part: '',
  severity: 'mild',
  trigger: '',
  note: '',
});

interface QuickFormState {
  kind: QuickSeg;
  startDate: string;
  days: number;
  cursor: number;
  confirmedKey: string | null;
  draft: Draft;
}

const initialQuickForm = (): QuickFormState => ({
  kind: 'vitals',
  startDate: todayStr(),
  days: 1,
  cursor: 0,
  confirmedKey: null,
  draft: blankDraft(),
});

const isBlankQuickForm = (state: QuickFormState): boolean => {
  const base = blankDraft();
  const fields = Object.keys(base) as (keyof Draft)[];
  return state.kind === 'vitals'
    && state.days === 1
    && state.cursor === 0
    && state.confirmedKey === null
    && state.startDate === todayStr()
    && fields.every((k) => state.draft[k] === base[k]);
};

let quickSeq = 0;
function quickId(prefix: string): string {
  quickSeq += 1;
  return prefix + Date.now().toString(36) + quickSeq.toString(36) + Math.random().toString(36).slice(2, 6);
}

function parseNum(raw: string): number | null {
  const text = raw.trim();
  if (text === '') return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

function validateDraft(kind: QuickSeg, draft: Draft): string | null {
  if (kind === 'body') {
    const kg = parseNum(draft.kg);
    if (kg === null || kg <= 0) return '请填写有效的体重（kg）';
    return null;
  }
  if (kind === 'vitals') {
    const raws = [draft.systolic, draft.diastolic, draft.pulse, draft.temperature, draft.spo2, draft.glucose];
    if (raws.some((s) => s.trim() !== '' && parseNum(s) === null)) return '体征数值格式不正确';
    if (raws.every((s) => parseNum(s) === null)) return '请至少填写一项体征指标';
    return null;
  }
  if (kind === 'sleep') {
    const hours = parseNum(draft.hours);
    if (hours === null || hours <= 0) return '请填写有效的睡眠时长（小时）';
    return null;
  }
  if (!draft.part.trim()) return '请填写症状部位';
  return null;
}

function existingCount(data: Snapshot | null, kind: QuickSeg, date: string): number {
  if (kind === 'body') return (data?.weights ?? []).filter((row) => row.date === date).length;
  if (kind === 'vitals') return (data?.vitals ?? []).filter((row) => row.date === date).length;
  if (kind === 'sleep') return (data?.sleepLogs ?? []).filter((row) => row.date === date).length;
  return (data?.symptoms ?? []).filter((row) => row.date === date).length;
}

export function QuickEntry({ onClose }: { onClose?: () => void }) {
  const { data, reload } = useStore();
  const {
    value: formState,
    setValue: setFormState,
    restored,
    keepEditing,
    discard,
    clear,
  } = useMemoryDraft<QuickFormState>('daily-quick-entry', initialQuickForm(), isBlankQuickForm);
  const { kind, startDate, days, cursor, confirmedKey, draft } = formState;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const dates = consecutiveDates(startDate, days);
  const planKey = `${startDate}|${days}`;
  const confirmed = dates.length > 0 && confirmedKey === planKey;
  const safeCursor = dates.length ? Math.min(cursor, dates.length - 1) : 0;
  const currentDate = dates[safeCursor] || startDate;
  const label = QUICK_META[kind].label;
  const sameDayCount = existingCount(data, kind, currentDate);

  const setField = (key: keyof Draft, value: string) =>
    setFormState((prev) => ({ ...prev, draft: { ...prev.draft, [key]: value } }));

  const changeKind = (next: QuickSeg) => {
    setFormState((prev) => ({ ...prev, kind: next, cursor: 0 }));
    setError(null);
    setStatus(null);
  };

  const changeStartDate = (value: string) => {
    setFormState((prev) => ({ ...prev, startDate: value, cursor: 0, confirmedKey: null }));
    setError(null);
    setStatus(null);
  };

  const changeDays = (value: string) => {
    const n = Number(value);
    const next = Number.isFinite(n) && n >= 1 ? Math.min(31, Math.floor(n)) : 1;
    setFormState((prev) => ({ ...prev, days: next, cursor: 0, confirmedKey: null }));
    setError(null);
    setStatus(null);
  };

  const discardDraft = () => {
    discard();
    setError(null);
    setStatus(null);
  };

  const save = async () => {
    if (saving) return;
    if (!dates.length) {
      setError('请选择有效日期');
      setStatus(null);
      return;
    }
    if (!confirmed) {
      setError('请先勾选确认要录入的日期');
      setStatus(null);
      return;
    }
    const invalid = validateDraft(kind, draft);
    if (invalid) {
      setError(invalid);
      setStatus(null);
      return;
    }

    const date = currentDate;
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      if (kind === 'body') {
        const rec: Weight = {
          id: quickId('qw'),
          date,
          kg: parseNum(draft.kg) as number,
          tag: draft.weightTag || 'morning',
          waist: null,
          note: draft.note.trim(),
          bodyFat: null,
          muscle: null,
          bmi: null,
          visceralFat: null,
          bmr: null,
          bone: null,
        };
        // 复用现有体重保存接口：整表写入当前原始 weights，保留已有同日记录
        await api.putState({ weights: [...(data?.weights ?? []), rec], done: data?.done ?? {} }, data?.snapshotVersion);
      } else if (kind === 'vitals') {
        const time = normalizeMeasuredTime(draft.measuredTime);
        const rec: Vital = {
          id: quickId('qv'),
          date,
          ...(time ? { measuredTime: time } : {}),
          systolic: parseNum(draft.systolic),
          diastolic: parseNum(draft.diastolic),
          pulse: parseNum(draft.pulse),
          temperature: parseNum(draft.temperature),
          spo2: parseNum(draft.spo2),
          glucose: parseNum(draft.glucose),
          glucoseTag: draft.glucoseTag || 'fasting',
          note: draft.note.trim(),
          createdAt: Date.now(),
        };
        await api.putTable('vitals', [...(data?.vitals ?? []), rec], data?.snapshotVersion);
      } else if (kind === 'sleep') {
        const hours = parseNum(draft.hours) as number;
        const rec: SleepLog = {
          id: quickId('qsl'),
          date,
          hours,
          minutes: Math.round(hours * 60),
          score: null,
          bedtime: draft.bedtime,
          wake: draft.wake,
          note: draft.note.trim(),
          source: 'manual',
          createdAt: Date.now(),
        };
        await api.putTable('sleep-logs', [...(data?.sleepLogs ?? []), rec], data?.snapshotVersion);
      } else {
        const rec: Symptom = {
          id: quickId('qsy'),
          date,
          part: draft.part.trim(),
          severity: draft.severity || 'mild',
          trigger: draft.trigger.trim(),
          note: draft.note.trim(),
          createdAt: Date.now(),
        };
        await api.putTable('symptoms', [...(data?.symptoms ?? []), rec], data?.snapshotVersion);
      }

      await reload();
      const nextDraft: Draft = {
        ...blankDraft(),
        weightTag: draft.weightTag,
        glucoseTag: draft.glucoseTag,
        severity: draft.severity,
      };

      if (dates.length > 1 && safeCursor < dates.length - 1) {
        const nextDate = dates[safeCursor + 1];
        setFormState((prev) => ({ ...prev, draft: nextDraft, cursor: safeCursor + 1 }));
        setStatus(`已保存 ${date} 的${label}；下一条日期：${nextDate}。`);
      } else if (dates.length > 1) {
        const nextDate = addDays(dates[dates.length - 1], 1);
        setFormState((prev) => ({ ...prev, draft: nextDraft, startDate: nextDate, days: 1, cursor: 0, confirmedKey: null }));
        setStatus(`已保存 ${date} 的${label}；已切换到下一天 ${nextDate}，请确认日期后继续。`);
      } else {
        setFormState((prev) => ({ ...prev, draft: nextDraft }));
        setStatus(`已保存 ${date} 的${label}；可继续在同一天快速追加下一条，原记录会保留。`);
      }
      // 保存成功即清除内存草稿；之后若继续录入会重新生成新草稿
      clear();
    } catch (err) {
      showWriteError(err);
      setError('保存失败：' + (err instanceof Error ? err.message : String(err)) + '；当前输入已保留。');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="card">
      <div className="card-head">
        <h2>连续录入 / 指定日期补录</h2>
        <span className="link">当前：{currentDate} · {label}</span>
      </div>

      {restored && (
        <div className="notice notice--info" role="status" style={{ margin: '0 0 10px' }}>
          <div>
            <p style={{ margin: 0 }}><b>已恢复上次未保存的草稿</b>（仅保存在本页内存，按当前成员隔离，不写入本地存储；保存或放弃后清除）</p>
            <div className="form-actions" style={{ marginTop: 8 }}>
              <button className="btn btn-primary btn-mini" type="button" onClick={keepEditing}>继续编辑</button>
              <button className="btn btn-secondary btn-mini" type="button" onClick={discardDraft}>放弃草稿</button>
            </div>
          </div>
        </div>
      )}

      <div className="form-grid">
        <label className="field">
          <span>类别</span>
          <select value={kind} onChange={(e) => changeKind(e.target.value as QuickSeg)}>
            <option value="vitals">体征</option>
            <option value="body">体重</option>
            <option value="sleep">睡眠</option>
            <option value="symptoms">症状</option>
          </select>
        </label>
        <label className="field">
          <span>起始日期（可指定过去日期补录）</span>
          <input type="date" value={startDate} onChange={(e) => changeStartDate(e.target.value)} />
        </label>
        <label className="field">
          <span>连续天数（1–31 天，含起始日）</span>
          <input type="number" min={1} max={31} value={days} onChange={(e) => changeDays(e.target.value)} />
        </label>
      </div>
      <p className="hint" style={{ margin: '8px 0 6px' }}>选择连续多天会按日期依次录入同一类记录；每天保存后自动追加下一条，不会覆盖已有同日记录。</p>

      <div className="filter-row" style={{ flexWrap: 'wrap', marginBottom: 8 }}>
        {dates.length === 0 ? (
          <span className="hint">请选择有效日期</span>
        ) : dates.map((d, index) => {
          const count = existingCount(data, kind, d);
          const active = index === safeCursor;
          return (
            <span key={d} className={'chip chip-sm ' + (active ? 'amber' : count > 0 ? 'mute' : 'green')}>
              {d}{active ? ' · 当前' : ''}{count > 0 ? ` · 已有 ${count} 条` : ''}
            </span>
          );
        })}
      </div>

      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, margin: '4px 0 8px' }}>
        <input
          id="quick-date-confirm"
          type="checkbox"
          checked={confirmed}
          disabled={dates.length === 0}
          onChange={(e) => {
            setFormState((prev) => ({ ...prev, confirmedKey: e.target.checked ? planKey : null }));
            setError(null);
          }}
        />
        <label htmlFor="quick-date-confirm" style={{ fontSize: 12.5, color: 'var(--ink-2)' }}>
          我确认录入日期：{dates.length ? dates.join('、') : '（日期无效）'}
          {dates.length > 1 ? `（共 ${dates.length} 天，当前第 ${safeCursor + 1} 天）` : ''}
        </label>
      </div>

      {sameDayCount > 0 && (
        <p className="hint" style={{ margin: '0 0 8px', color: '#A9752F' }}>
          该日期已有 {sameDayCount} 条{label}记录；保存会追加一条新记录，不会覆盖已有记录。
        </p>
      )}

      {kind === 'body' && (
        <div className="form-grid">
          <label className="field"><span>体重 (kg) *</span><input type="number" step="0.1" inputMode="decimal" value={draft.kg} placeholder="如 62.5" onChange={(e) => setField('kg', e.target.value)} /></label>
          <label className="field">
            <span>时段</span>
            <select value={draft.weightTag} onChange={(e) => setField('weightTag', e.target.value)}>
              <option value="morning">晨重</option>
              <option value="device">设备测量</option>
              <option value="reported">自报</option>
              <option value="other">其他时段</option>
            </select>
          </label>
          <label className="field wide"><span>备注</span><input value={draft.note} onChange={(e) => setField('note', e.target.value)} /></label>
        </div>
      )}

      {kind === 'vitals' && (
        <div className="form-grid">
          <label className="field"><span>测量时间 HH:mm（可留空）</span><input type="time" step={60} value={draft.measuredTime} onChange={(e) => setField('measuredTime', e.target.value)} /></label>
          <label className="field"><span>收缩压 mmHg</span><input type="number" value={draft.systolic} onChange={(e) => setField('systolic', e.target.value)} /></label>
          <label className="field"><span>舒张压 mmHg</span><input type="number" value={draft.diastolic} onChange={(e) => setField('diastolic', e.target.value)} /></label>
          <label className="field"><span>心率 次/分</span><input type="number" value={draft.pulse} onChange={(e) => setField('pulse', e.target.value)} /></label>
          <label className="field"><span>体温 ℃</span><input type="number" step="0.1" value={draft.temperature} onChange={(e) => setField('temperature', e.target.value)} /></label>
          <label className="field"><span>血氧 %</span><input type="number" value={draft.spo2} onChange={(e) => setField('spo2', e.target.value)} /></label>
          <label className="field"><span>血糖 mmol/L</span><input type="number" step="0.1" value={draft.glucose} onChange={(e) => setField('glucose', e.target.value)} /></label>
          <label className="field">
            <span>血糖时机</span>
            <select value={draft.glucoseTag} onChange={(e) => setField('glucoseTag', e.target.value)}>
              <option value="fasting">空腹</option>
              <option value="post2h">餐后2h</option>
              <option value="random">随机</option>
            </select>
          </label>
          <label className="field wide"><span>备注</span><input value={draft.note} onChange={(e) => setField('note', e.target.value)} /></label>
        </div>
      )}

      {kind === 'sleep' && (
        <div className="form-grid">
          <label className="field"><span>睡眠时长 (小时) *</span><input type="number" step="0.1" value={draft.hours} onChange={(e) => setField('hours', e.target.value)} /></label>
          <label className="field"><span>入睡</span><input type="time" value={draft.bedtime} onChange={(e) => setField('bedtime', e.target.value)} /></label>
          <label className="field"><span>醒来</span><input type="time" value={draft.wake} onChange={(e) => setField('wake', e.target.value)} /></label>
          <label className="field wide"><span>备注</span><input value={draft.note} onChange={(e) => setField('note', e.target.value)} /></label>
        </div>
      )}

      {kind === 'symptoms' && (
        <div className="form-grid">
          <label className="field"><span>部位 *</span><input value={draft.part} placeholder="如 头部 / 咳嗽" onChange={(e) => setField('part', e.target.value)} /></label>
          <label className="field">
            <span>程度</span>
            <select value={draft.severity} onChange={(e) => setField('severity', e.target.value)}>
              <option value="mild">轻</option>
              <option value="moderate">中</option>
              <option value="severe">重</option>
            </select>
          </label>
          <label className="field"><span>诱因</span><input value={draft.trigger} onChange={(e) => setField('trigger', e.target.value)} /></label>
          <label className="field wide"><span>备注</span><input value={draft.note} onChange={(e) => setField('note', e.target.value)} /></label>
        </div>
      )}

      {error && <p className="hint" style={{ color: 'var(--st-danger-fg)', margin: '8px 0 0' }} role="alert">{error}</p>}
      {status && <p className="hint" style={{ margin: '8px 0 0' }} role="status">{status}</p>}

      <div className="form-actions">
        <button className="btn btn-primary" type="button" disabled={saving || !confirmed || dates.length === 0} onClick={() => void save()}>
          {saving ? '保存中…' : '保存并追加下一条'}
        </button>
        {onClose && <button className="btn btn-secondary" type="button" disabled={saving} onClick={onClose}>收起</button>}
      </div>
    </section>
  );
}
