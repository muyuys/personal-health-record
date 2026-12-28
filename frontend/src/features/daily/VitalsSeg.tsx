// 日常健康 · 血压等体征段（复刻旧 renderVitals，js/app.views.body.js:471）。
// 最近一次统计 tiles + 指标趋势图（可切换指标）+ 记录明细。
// Task 039：支持实际测量时分 measuredTime；同日多条按实际时分或「最后录入」处理，趋势按天聚合。
import { useEffect, useState } from 'react';
import { useHead } from '../../components/head';
import { Icon } from '../../components/icons';
import { useStore } from '../../store/useStore';
import { showWriteError } from '../../lib/writeFeedback';
import { api } from '../../api/client';
import type { Vital } from '../../api/types';
import { VitalsTrendChart } from './VitalsTrendChart';
import { useRevealNewForm } from './useRevealNewForm';
import { useMemoryDraft } from './useMemoryDraft';
import {
  latestVital,
  latestVitalForMetric,
  normalizeMeasuredTime,
  orderVitals,
  vitalDayInfo,
  vitalMeasuredTime,
  vitalTrend,
  vitalValue,
  type VitalMetric,
} from './vitalsOrder';

const today = () => new Date().toISOString().slice(0, 10);
const uid = () => 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const numOrNull = (s: string) => (s === '' ? null : Number.isFinite(parseFloat(s)) ? parseFloat(s) : null);

export const VITAL_METRICS = [
  { k: 'systolic', label: '收缩压', unit: 'mmHg', dec: 0 },
  { k: 'diastolic', label: '舒张压', unit: 'mmHg', dec: 0 },
  { k: 'pulse', label: '心率', unit: '次/分', dec: 0 },
  { k: 'temperature', label: '体温', unit: '℃', dec: 1 },
  { k: 'spo2', label: '血氧饱和度', unit: '%', dec: 0 },
  { k: 'glucose', label: '血糖', unit: 'mmol/L', dec: 1 },
] as const;
export const GLUCOSE_TAGS: [string, string][] = [['fasting', '空腹'], ['post2h', '餐后2h'], ['random', '随机']];
const VITAL_RANGES: Record<string, [number, number]> = {
  systolic: [90, 139], diastolic: [60, 89], pulse: [60, 100],
  temperature: [36.0, 37.3], spo2: [95, 100], glucose: [3.9, 6.1],
};
function vitalRange(k: string, rec?: Vital): [number, number] {
  if (k === 'glucose' && rec?.glucoseTag && rec.glucoseTag !== 'fasting') return [3.9, 7.8];
  return VITAL_RANGES[k] || [0, 0];
}
function vitalFlag(k: string, v: number | null | undefined, rec?: Vital): '' | 'H' | 'L' | 'N' {
  if (v === null || v === undefined || !Number.isFinite(v)) return '';
  const [lo, hi] = vitalRange(k, rec);
  if (v < lo) return 'L';
  if (v > hi) return 'H';
  return 'N';
}
const flagColor = (f: string) => (f === 'H' || f === 'L' ? '#B4553F' : undefined);

function isBlankVitalForm(form: Vital | null): boolean {
  if (!form) return true;
  if (form.id) return false;
  return form.date === today()
    && !form.measuredTime
    && form.systolic == null
    && form.diastolic == null
    && form.pulse == null
    && form.temperature == null
    && form.spo2 == null
    && form.glucose == null
    && (form.glucoseTag || 'fasting') === 'fasting'
    && !form.note;
}

export function VitalsSeg({ openNew = false }: { openNew?: boolean }) {
  const { data, reload } = useStore();
  const { setHead } = useHead();
  const [metric, setMetric] = useState<string>('systolic');
  const {
    value: form,
    setValue: setForm,
    restored,
    keepEditing,
    discard,
  } = useMemoryDraft<Vital | null>('daily-vitals-form', openNew ? blankVital() : null, isBlankVitalForm);
  const [saving, setSaving] = useState(false);
  const formRef = useRevealNewForm<HTMLElement>(openNew);
  const raw = data?.vitals ?? [];
  // 日期升序；同日时间完整按实际时分，否则按录入先后（不把录入时间当测量时间）。
  const list = orderVitals(raw);
  const dayInfo = vitalDayInfo(raw);

  useEffect(() => {
    setHead({
      eyebrow: 'VITALS　生命体征',
      title: '生命体征',
      sub: '血压 / 心率 / 体温 / 血氧 / 血糖，按日记录并可看趋势',
      actions: (
        <button className="btn btn-primary" type="button" onClick={() => setForm(blankVital())}>
          <Icon name="plus" />
          记录体征
        </button>
      ),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const trend = vitalTrend(raw, metric as VitalMetric);
  const m = VITAL_METRICS.find((x) => x.k === metric) || VITAL_METRICS[0];

  const latestMeta = (rec: Vital, info: { dateCount: number; marker: 'time' | 'last-entered' }) => {
    const parts: string[] = [rec.date];
    const time = vitalMeasuredTime(rec);
    parts.push(time || '时间未知');
    if (info.dateCount > 1) parts.push(`当日 ${info.dateCount} 次`);
    if (info.marker === 'last-entered') parts.push('最后录入');
    return parts.join(' · ');
  };

  const save = async () => {
    if (!form) return;
    setSaving(true);
    try {
      const { measuredTime: rawTime, ...rest } = form;
      const time = normalizeMeasuredTime(rawTime);
      const rec: Vital = {
        ...rest,
        id: form.id || uid(),
        createdAt: form.createdAt || Date.now(),
        ...(time ? { measuredTime: time } : {}),
      };
      const isNew = !form.id;
      const next = isNew ? [...raw, rec] : raw.map((v) => (v.id === rec.id ? rec : v));
      await api.putTable('vitals', next, data?.snapshotVersion);
      await reload();
      setForm(null);
    } catch (error) {
      showWriteError(error);
    } finally {
      setSaving(false);
    }
  };
  const del = async (id: string) => {
    try {
      await api.putTable('vitals', raw.filter((v) => v.id !== id), data?.snapshotVersion);
      await reload();
    } catch (error) {
      showWriteError(error);
    }
  };

  const tile = (k: VitalMetric) => {
    const mm = VITAL_METRICS.find((x) => x.k === k)!;
    const info = latestVitalForMetric(raw, k);
    const val = info ? vitalValue(info.record, k) : null;
    if (!info || val === null) {
      return (
        <div style={{ border: '1px dashed var(--line-strong)', borderRadius: 10, padding: '12px 14px' }}>
          <div style={{ fontSize: 10, letterSpacing: '.08em', color: 'var(--ink-4)' }}>{mm.label}</div>
          <div style={{ font: '600 18px/1.25 var(--font-serif)', marginTop: 6, color: 'var(--ink-5)' }}>—</div>
          <div style={{ fontSize: 10, color: 'var(--ink-5)', marginTop: 4 }}>未记录</div>
        </div>
      );
    }
    const rec = info.record;
    const f = vitalFlag(k, val, rec);
    const bad = f === 'H' || f === 'L';
    return (
      <div style={{ border: '1px solid var(--line)', borderRadius: 10, padding: '12px 14px' }}>
        <div style={{ fontSize: 10, letterSpacing: '.08em', color: 'var(--ink-4)' }}>{mm.label}</div>
        <div style={{ font: '600 20px/1.25 var(--font-serif)', marginTop: 6, color: bad ? '#B4553F' : 'inherit' }}>
          {val.toFixed(mm.dec)}<span style={{ fontSize: 10, fontWeight: 400, color: 'var(--ink-5)' }}> {mm.unit}</span>
        </div>
        <div style={{ fontSize: 10, color: bad ? '#B4553F' : 'var(--ink-5)', marginTop: 4 }}>{latestMeta(rec, info)}{bad ? ' · ' + (f === 'H' ? '偏高' : '偏低') : ''}</div>
      </div>
    );
  };

  const bpLatest = latestVital(raw, (v) => vitalValue(v, 'systolic') !== null || vitalValue(v, 'diastolic') !== null);
  const bpTile = bpLatest ? (() => {
    const rec = bpLatest.record;
    const sys = vitalValue(rec, 'systolic');
    const dia = vitalValue(rec, 'diastolic');
    const bpBad = ['H', 'L'].includes(vitalFlag('systolic', sys, rec)) || ['H', 'L'].includes(vitalFlag('diastolic', dia, rec));
    return (
      <div style={{ border: '1px solid var(--line)', borderRadius: 10, padding: '12px 14px' }}>
        <div style={{ fontSize: 10, letterSpacing: '.08em', color: 'var(--ink-4)' }}>血压</div>
        <div style={{ font: '600 20px/1.25 var(--font-serif)', marginTop: 6, color: bpBad ? '#B4553F' : 'inherit' }}>
          {sys !== null ? sys : '—'}/{dia !== null ? dia : '—'}
          <span style={{ fontSize: 10, fontWeight: 400, color: 'var(--ink-5)' }}> mmHg</span>
        </div>
        <div style={{ fontSize: 10, color: bpBad ? '#B4553F' : 'var(--ink-5)', marginTop: 4 }}>{latestMeta(rec, bpLatest)}{bpBad ? ' · 超出参考' : ''}</div>
      </div>
    );
  })() : (
    <div style={{ border: '1px dashed var(--line-strong)', borderRadius: 10, padding: '12px 14px' }}>
      <div style={{ fontSize: 10, letterSpacing: '.08em', color: 'var(--ink-4)' }}>血压</div>
      <div style={{ font: '600 18px/1.25 var(--font-serif)', marginTop: 6, color: 'var(--ink-5)' }}>—</div>
      <div style={{ fontSize: 10, color: 'var(--ink-5)', marginTop: 4 }}>未记录</div>
    </div>
  );

  return (
    <div className="stack">
      {restored && (
        <div className="notice notice--info" role="status">
          <div>
            <p style={{ margin: 0 }}><b>已恢复上次未保存的体征草稿</b>（仅保存在本页内存，按当前成员隔离，不写入本地存储；保存或放弃后清除）</p>
            <div className="form-actions" style={{ marginTop: 8 }}>
              <button className="btn btn-primary btn-mini" type="button" onClick={keepEditing}>继续编辑</button>
              <button
                className="btn btn-secondary btn-mini"
                type="button"
                onClick={() => { discard(); setForm(null); }}
              >
                放弃草稿
              </button>
            </div>
          </div>
        </div>
      )}
      {list.length === 0 ? (
        <section className="card">
          <div className="card-head"><h2>还没有体征记录</h2><span className="link">0 条</span></div>
          <div className="empty" style={{ display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'flex-start', padding: '22px 6px' }}>
            <p style={{ margin: 0, color: 'var(--ink-4)' }}>血压、心率、体温、血氧、血糖都可以在这里记。一次测了哪几项就填哪几项，之后能看到走势，超出参考范围的会标红。</p>
            <button className="btn btn-primary" type="button" onClick={() => setForm(blankVital())}><Icon name="plus" />记录第一组体征</button>
          </div>
          <p className="hint">参考区间（成人静息）：血压 90–139 / 60–89 mmHg、心率 60–100 次/分、体温 36.0–37.3 ℃、血氧 95–100 %、空腹血糖 3.9–6.1 mmol/L。仅供观察，不替代医生判断。</p>
        </section>
      ) : (
        <>
          <section className="card">
            <div className="card-head"><h2>最近一次</h2><span className="link">同日缺时间时标「最后录入」</span></div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 12 }}>
              {bpTile}
              {tile('pulse')}
              {tile('temperature')}
              {tile('spo2')}
              {tile('glucose')}
            </div>
          </section>

          <section className="card chart-card">
            <div className="chart-head">
              <div className="chart-title"><h2>{m.label}趋势</h2><p>共 {trend.dayCount} 天 · {trend.recordCount} 条记录　·　阴影为一般参考区间，越界点标红</p></div>
              <div className="chart-tools"><label className="select">
                <select value={metric} onChange={(e) => setMetric(e.target.value)}>
                  {VITAL_METRICS.map((x) => <option key={x.k} value={x.k}>{x.label}</option>)}
                </select>
              </label></div>
            </div>
            <div className="chart-box">
              <VitalsTrendChart
                points={trend.points}
                dayCount={trend.dayCount}
                recordCount={trend.recordCount}
                low={vitalRange(metric)[0]}
                high={vitalRange(metric)[1]}
                unit={m.unit}
                name={m.label}
                emptyText="这项还没有记录"
              />
            </div>
          </section>

          <details className="detail-fold">
            <summary className="df-sum">
              <span className="df-title"><span className="df-chev" aria-hidden="true" />记录明细</span>
              <span className="df-count">{list.length} 条</span>
              <span className="df-hint">展开查看</span>
            </summary>
            <div className="df-body">
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th>日期</th><th>时间</th><th>血压</th><th>心率</th><th>体温</th><th>血氧</th><th>血糖</th><th>备注</th><th /></tr></thead>
                  <tbody>
                    {list.slice().reverse().map((v) => {
                      const sys = vitalValue(v, 'systolic');
                      const dia = vitalValue(v, 'diastolic');
                      const bp = sys !== null || dia !== null ? `${sys !== null ? sys : '—'}/${dia !== null ? dia : '—'}` : '—';
                      const bpRowBad = ['H', 'L'].includes(vitalFlag('systolic', sys, v)) || ['H', 'L'].includes(vitalFlag('diastolic', dia, v));
                      const info = dayInfo.get(v.date);
                      const time = vitalMeasuredTime(v);
                      const lastEntered = Boolean(
                        info && info.count > 1 && info.lastEnteredId === v.id
                        && (!info.timesComplete || info.tiedLatestTime),
                      );
                      const cell = (k: VitalMetric) => {
                        const val = vitalValue(v, k);
                        if (val === null) return <td className="num" style={{ color: 'var(--ink-5)' }}>—</td>;
                        const f = vitalFlag(k, val, v);
                        return <td className="num" style={{ color: flagColor(f), fontWeight: f === 'H' || f === 'L' ? 600 : 400 }}>{val}{f === 'H' ? ' ↑' : f === 'L' ? ' ↓' : ''}</td>;
                      };
                      return (
                        <tr key={v.id}>
                          <td className="date">
                            <div>{v.date}</div>
                            {info && info.count > 1 && (
                              <div style={{ fontSize: 10, color: 'var(--ink-4)', marginTop: 2 }}>
                                当日 {info.count} 次{lastEntered ? <span style={{ color: '#A9752F', fontWeight: 600 }}> · 最后录入</span> : null}
                              </div>
                            )}
                          </td>
                          <td className="num" style={{ color: time ? 'inherit' : 'var(--ink-5)' }}>{time || '未知'}</td>
                          <td className="num" style={{ color: bpRowBad ? '#B4553F' : 'inherit', fontWeight: bpRowBad ? 600 : 400 }}>{bp}</td>
                          {cell('pulse')}
                          {cell('temperature')}
                          {cell('spo2')}
                          {cell('glucose')}
                          <td style={{ color: 'var(--ink-4)', fontSize: 10.5 }}>{v.note || '—'}</td>
                          <td className="act"><button type="button" onClick={() => setForm({ ...v, measuredTime: vitalMeasuredTime(v) ?? '' })}>编辑</button><button className="danger" type="button" onClick={() => void del(v.id)}>删除</button></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </details>
        </>
      )}

      {form && (
        <VitalForm form={form} setForm={setForm} saving={saving} onSave={save} formRef={formRef} />
      )}
    </div>
  );
}

function blankVital(): Vital {
  return { id: '', date: today(), measuredTime: '', systolic: null, diastolic: null, pulse: null, temperature: null, spo2: null, glucose: null, glucoseTag: 'fasting', note: '', createdAt: 0 };
}

function VitalForm({ form, setForm, saving, onSave, formRef }: { form: Vital; setForm: (f: Vital | null) => void; saving: boolean; onSave: () => Promise<void>; formRef: (el: HTMLElement | null) => void }) {
  const setN = (k: keyof Vital, s: string) => setForm({ ...form, [k]: numOrNull(s) });
  return (
    <section className="card" ref={formRef}>
      <div className="card-head"><h2>{form.id ? '编辑体征' : '记录体征'}</h2></div>
      <div className="form-grid">
        <label className="field"><span>日期 *</span><input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></label>
        <label className="field"><span>测量时间 HH:mm（可留空）</span><input type="time" step={60} value={form.measuredTime ?? ''} onChange={(e) => setForm({ ...form, measuredTime: e.target.value })} /></label>
        <label className="field"><span>收缩压 mmHg</span><input type="number" value={form.systolic ?? ''} onChange={(e) => setN('systolic', e.target.value)} /></label>
        <label className="field"><span>舒张压 mmHg</span><input type="number" value={form.diastolic ?? ''} onChange={(e) => setN('diastolic', e.target.value)} /></label>
        <label className="field"><span>心率 次/分</span><input type="number" value={form.pulse ?? ''} onChange={(e) => setN('pulse', e.target.value)} /></label>
        <label className="field"><span>体温 ℃</span><input type="number" step="0.1" value={form.temperature ?? ''} onChange={(e) => setN('temperature', e.target.value)} /></label>
        <label className="field"><span>血氧 %</span><input type="number" value={form.spo2 ?? ''} onChange={(e) => setN('spo2', e.target.value)} /></label>
        <label className="field"><span>血糖 mmol/L</span><input type="number" step="0.1" value={form.glucose ?? ''} onChange={(e) => setN('glucose', e.target.value)} /></label>
        <label className="field"><span>血糖时机</span>
          <select value={form.glucoseTag} onChange={(e) => setForm({ ...form, glucoseTag: e.target.value })}>
            {GLUCOSE_TAGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <label className="field wide"><span>备注</span><input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></label>
      </div>
      <p className="hint" style={{ margin: '8px 0 0' }}>测量时间填实际测量的时分；留空表示未知，不会自动用当前时间填充。</p>
      <div className="form-actions">
        <button className="btn btn-primary" type="button" disabled={saving} onClick={() => void onSave()}>{saving ? '保存中…' : '保存'}</button>
        <button className="btn btn-secondary" type="button" onClick={() => setForm(null)}>取消</button>
      </div>
    </section>
  );
}
