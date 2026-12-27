// 日常健康 · 体重与饮食 · 饮食段（复刻旧 dietDayFormHTML，js/app.views.body.js:814）。
// 每日饮食记录：三餐、加餐、摄入估算、完整度、小结，含近 7 天执行摘要。
// 增强：每餐支持拍照 → AI 估算热量范围与营养素，回填到该餐记录（照片暂存本地 /files/）。
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../store/useStore';
import { showWriteError } from '../../lib/writeFeedback';
import { api } from '../../api/client';
import { attachmentUrl } from '../../api/profile';
import { getCapabilities } from '../../api/runtime';
import { EChart, type EChartPoint } from '../../lib/EChart';
import { dailyMeasurements, morningWeightPoints } from './measurements';
import { shrinkImage, IMAGE_PRESETS } from '../../lib/image';
import type { DietDay } from '../../api/types';

const today = () => new Date().toISOString().slice(0, 10);
const uid = () => 'dd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const numOrNull = (s: string) => (s === '' ? null : Number.isFinite(parseFloat(s)) ? parseFloat(s) : null);
const COMPLETENESS = ['全部记录', '大部分记录', '部分记录', '仅主食', '未填'];

// 四餐：key 对应 DietDay 上的文本字段（早/午/晚/加餐）
const MEALS: { key: 'breakfast' | 'lunch' | 'dinner' | 'snack'; label: string }[] = [
  { key: 'breakfast', label: '早餐' },
  { key: 'lunch', label: '午餐' },
  { key: 'dinner', label: '晚餐' },
  { key: 'snack', label: '加餐 / 零食' },
];

type MealNutrition = { protein?: number | null; fat?: number | null; carb?: number | null; fiber?: number | null };
type MealEstimate = {
  dish: string;
  kcal: { low: number | null; center: number | null; high: number | null };
  nutrition: MealNutrition;
  items: { name: string; portion: string; kcal: number | null }[];
  confidence: string;
  note: string;
};
// nutrition 字段：顶层四项是当日合计，meals 保存各餐各自的估算（用于重算合计，后识别的餐不覆盖前餐）。
type DayNutrition = MealNutrition & { meals?: Record<string, MealEstimate> };
type MealEst = { busy: boolean; err: string; est: MealEstimate | null; startedAt?: number };

const parseNutrition = (s?: string): DayNutrition => {
  if (!s) return {};
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as DayNutrition) : {};
  } catch { return {}; }
};
// 每餐独立照片：photo 字段存 JSON 映射 {breakfast:"/files/..", lunch:"..", ...}。
// 兼容旧数据：若 photo 是单张路径字符串，归到其 meal 键下；无 meal 则归 breakfast。
const parsePhotos = (photo?: string, meal?: string): Record<string, string> => {
  if (!photo) return {};
  const s = String(photo).trim();
  if (s.startsWith('{')) {
    try {
      const o = JSON.parse(s);
      if (o && typeof o === 'object' && !Array.isArray(o)) {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(o)) if (v) out[k] = String(v);
        return out;
      }
    } catch { /* fall through */ }
  }
  // 旧版单张
  return { [meal || 'breakfast']: s };
};
const photosToStr = (m: Record<string, string>): string => {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(m)) if (v) clean[k] = v;
  return Object.keys(clean).length ? JSON.stringify(clean) : '';
};

const NUTRIENTS = ['protein', 'fat', 'carb', 'fiber'] as const;
const round1 = (n: number) => Math.round(n * 10) / 10;

// 当日摄入合计 = 各餐有效估算之和。只统计中心值有效（>0）的餐次；
// 没有有效餐次时返回 null，不改动原有数值（不把真实数据冲成 0）。
function sumMeals(meals: Record<string, MealEstimate>) {
  const list = Object.values(meals).filter(
    (m) => m && m.kcal && typeof m.kcal.center === 'number' && Number.isFinite(m.kcal.center) && m.kcal.center > 0,
  );
  if (!list.length) return null;
  let center = 0, low = 0, high = 0;
  const nu: Record<string, number> = {};
  const has: Record<string, boolean> = {};
  for (const m of list) {
    const c = m.kcal.center as number;
    center += c;
    low += typeof m.kcal.low === 'number' && Number.isFinite(m.kcal.low) ? m.kcal.low : c;
    high += typeof m.kcal.high === 'number' && Number.isFinite(m.kcal.high) ? m.kcal.high : c;
    for (const k of NUTRIENTS) {
      const v = m.nutrition?.[k];
      if (typeof v === 'number' && Number.isFinite(v)) {
        nu[k] = (nu[k] || 0) + v;
        has[k] = true;
      }
    }
  }
  const nutrition: MealNutrition = {};
  for (const k of NUTRIENTS) if (has[k]) nutrition[k] = round1(nu[k]);
  return { kcalCenter: Math.round(center), kcalLow: Math.round(low), kcalHigh: Math.round(high), nutrition };
}

// 编辑已有记录时，把持久化的各餐估算还原到每餐的估算卡片。
function estOfMeals(nutrition?: string): Record<string, MealEst> {
  const out: Record<string, MealEst> = {};
  const meals = parseNutrition(nutrition).meals;
  if (!meals || typeof meals !== 'object') return out;
  for (const { key } of MEALS) {
    const m = meals[key];
    if (m && m.kcal && typeof m.kcal === 'object') out[key] = { busy: false, err: '', est: m };
  }
  return out;
}

export function DietSeg() {
  const { data, reload } = useStore();
  const [form, setForm] = useState<null | DietDay>(null);
  const [saving, setSaving] = useState(false);
  // 每餐的照片估算状态：mealKey → {busy, err, est}
  const [est, setEst] = useState<Record<string, MealEst>>({});
  const fileRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const [nowTs, setNowTs] = useState(Date.now());
  const anyBusy = MEALS.some(({ key }) => est[key]?.busy);
  useEffect(() => {
    if (!anyBusy) return;
    setNowTs(Date.now());
    const id = setInterval(() => setNowTs(Date.now()), 500);
    return () => clearInterval(id);
  }, [anyBusy]);

  const blank: DietDay = {
    id: '', date: today(), morningWeight: null, weightNote: '', waist: null, sleep: '', hunger: '', ankle: '',
    breakfast: '', lunch: '', dinner: '', snack: '', kcalCenter: null, kcalLow: null, kcalHigh: null,
    budget: '', completeness: '', summary: '', note: '', photo: '', meal: '', nutrition: '', createdAt: 0,
  };

  // 选图 → 本地预览 + 调 AI 估算 → 回填该餐文本与热量/营养素（保留照片 dataURL，保存时由后端落盘）
  const onPickMeal = async (mealKey: string, file: File) => {
    const startedAt = Date.now();
    // 先压到长边 ≤1024 的 JPEG 再送模型：手机原图常有数 MB，压缩后上传与识别明显更快，识别食物也够用
    let dataUrl: string;
    try {
      dataUrl = await shrinkImage(file, IMAGE_PRESETS.meal);
    } catch {
      setEst((e) => ({ ...e, [mealKey]: { busy: false, err: '无法读取这张图片，请换一张 JPG / PNG 照片', est: null, startedAt } }));
      return;
    }
    // 把照片存进该餐对应的位置（保留其它餐已有的照片，不再互相覆盖）
    setForm((f) => {
      if (!f) return f;
      const map = parsePhotos(f.photo, f.meal);
      map[mealKey] = dataUrl;
      return { ...f, photo: photosToStr(map) };
    });
    if (!getCapabilities().ai) return;
    setEst((e) => ({ ...e, [mealKey]: { busy: true, err: '', est: null, startedAt } }));
    try {
      const r = await api.ai.meal(dataUrl);
      const estimate: MealEstimate = {
        dish: String(r?.dish ?? ''),
        kcal: {
          low: r?.kcal?.low ?? null,
          center: r?.kcal?.center ?? null,
          high: r?.kcal?.high ?? null,
        },
        nutrition: r?.nutrition ?? {},
        items: Array.isArray(r?.items) ? r.items : [],
        confidence: String(r?.confidence ?? ''),
        note: String(r?.note ?? ''),
      };
      setEst((e) => ({ ...e, [mealKey]: { busy: false, err: '', est: estimate, startedAt } }));
      // 回填：仅当确实估出有效热量才写入（识别失败返回 0/空时保留原值，不把真实数据冲成 0）
      const kcalC = estimate.kcal.center;
      const valid = kcalC != null && kcalC > 0;
      setForm((f) => {
        if (!f) return f;
        const map = parsePhotos(f.photo, f.meal);
        map[mealKey] = dataUrl;
        const next: DietDay = {
          ...f,
          [mealKey]: f[mealKey as keyof DietDay]
            ? String(f[mealKey as keyof DietDay])
            : estimate.dish,
          photo: photosToStr(map),
        };
        if (valid) {
          // 各餐估算分别保存在 nutrition.meals 中，当日合计按所有有效餐次重算（不再被后识别的一餐覆盖）
          const nu = parseNutrition(f.nutrition);
          const meals: Record<string, MealEstimate> = { ...(nu.meals || {}), [mealKey]: estimate };
          const total = sumMeals(meals);
          if (total) {
            next.kcalCenter = total.kcalCenter;
            next.kcalLow = total.kcalLow;
            next.kcalHigh = total.kcalHigh;
            next.nutrition = JSON.stringify({ ...total.nutrition, meals });
          }
        }
        return next;
      });
    } catch (e: any) {
      setEst((x) => ({ ...x, [mealKey]: { busy: false, err: e?.message || '估算失败', est: null, startedAt } }));
    }
  };

  const days = (data?.dietDays ?? []).slice().sort((a, b) => b.date.localeCompare(a.date));
  const days7 = days.filter((d) => Date.now() - Date.parse(d.date + 'T00:00:00') <= 7 * 864e5);
  const kcal7 = days7.map((d) => d.kcalCenter).filter((n): n is number => Number.isFinite(n as number));
  const kcalAvg = kcal7.length ? kcal7.reduce((s, x) => s + x, 0) / kcal7.length : null;
  const complete7 = days7.filter((d) => d.completeness && d.completeness !== '未填').length;

  // 执行趋势双图数据（按日期升序，不编造未记录值）
  const { weightPoints, kcalPoints } = useMemo(() => {
    const asc = (data?.dietDays ?? []).slice().sort((a, b) => a.date.localeCompare(b.date));
    const wp = morningWeightPoints(dailyMeasurements(data).weights);
    const kp: EChartPoint[] = [];
    for (const d of asc) {
      if (!d.date) continue;
      if (typeof d.kcalCenter === 'number' && Number.isFinite(d.kcalCenter)) {
        kp.push({ date: d.date, value: d.kcalCenter });
      } else if (
        typeof d.kcalLow === 'number' &&
        Number.isFinite(d.kcalLow) &&
        typeof d.kcalHigh === 'number' &&
        Number.isFinite(d.kcalHigh)
      ) {
        kp.push({ date: d.date, value: Math.round(((d.kcalLow + d.kcalHigh) / 2) * 10) / 10 });
      }
    }
    return { weightPoints: wp, kcalPoints: kp };
  }, [data]);

  const save = async () => {
    if (!form) return;
    setSaving(true);
    try {
      const existing = form.id ? days.find((day) => day.id === form.id) : days.find((day) => day.date === form.date);
      if (form.id && !existing) { showWriteError(new Error('这条饮食记录已被移除，请核对最新档案。')); return; }
      const rec: DietDay = {
        ...existing, ...form, id: existing?.id || uid(), createdAt: existing?.createdAt || Date.now(),
        morningWeight: existing?.morningWeight ?? null, waist: existing?.waist ?? null,
        sleep: existing?.sleep ?? '', weightNote: existing?.weightNote ?? '',
      };
      if (existing && (rec.morningWeight != null || rec.waist != null || String(rec.sleep ?? '').trim())) rec.date = existing.date;
      const next = existing ? days.map((day) => day.id === rec.id ? rec : day) : [...days, rec];
      await api.putTable('diet-days', next, data?.snapshotVersion);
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
      await api.putTable('diet-days', (data?.dietDays ?? []).filter((d) => d.id !== id), data?.snapshotVersion);
      await reload();
    } catch (error) {
      showWriteError(error);
    }
  };

  const field = (label: string, key: keyof DietDay, type = 'text', extra: Record<string, unknown> = {}) => (
    <label className="field">
      <span>{label}</span>
      <input
        type={type}
        value={(form?.[key] as string | number | undefined) ?? ''}
        onChange={(e) => setForm((f) => (f ? { ...f, [key]: type === 'number' ? numOrNull(e.target.value) : e.target.value } : f))}
        {...extra}
      />
    </label>
  );

  return (
    <>
      {/* 近 7 天执行摘要 */}
      <section className="card">
        <div className="card-head"><h2>近 7 天饮食执行</h2><span className="link">{days7.length} 天有记录</span></div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 12 }}>
          <div className="stat"><small>摄入中心均值</small><b>{kcalAvg === null ? '—' : Math.round(kcalAvg)}</b><i>{kcalAvg === null ? '无估算' : 'kcal'}</i></div>
          <div className="stat"><small>完整记录天数</small><b>{complete7}</b><i>/ {days7.length} 天</i></div>
          <div className="stat"><small>累计每日记录</small><b>{days.length}</b><i>条</i></div>
        </div>
        <p className="hint" style={{ marginTop: 12 }}>摄入为估算中心值，仅回看趋势，不作为极端减餐依据；「完整度」按你记录时自评。</p>
      </section>

      {/* 执行趋势双图：晨重 + 每日摄入 */}
      <section className="card">
        <div className="card-head">
          <h2>执行趋势</h2>
          <span className="link">晨重 {weightPoints.length} 次 · 摄入 {kcalPoints.length} 条</span>
        </div>
        <div className="grid-2" style={{ gap: 'var(--sp-4)' }}>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 }}>
              <b style={{ fontSize: 13, color: 'var(--ink-2)' }}>晨重趋势（kg）</b>
              <span className="hint" style={{ margin: 0 }}>{weightPoints.length} 天有记录</span>
            </div>
            <EChart
              points={weightPoints}
              unit="kg"
              name="晨重"
              height={220}
              onePerDay
              emptyText="请在「体重」中记录晨重"
            />
          </div>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 }}>
              <b style={{ fontSize: 13, color: 'var(--ink-2)' }}>每日摄入趋势（kcal）</b>
              <span className="hint" style={{ margin: 0 }}>{kcalPoints.length} 天有记录</span>
            </div>
            <EChart
              points={kcalPoints}
              unit="kcal"
              name="每日摄入"
              height={220}
              onePerDay
              emptyText="还没有记录每日摄入热量估算"
            />
          </div>
        </div>
        <p className="hint" style={{ marginTop: 10 }}>仅绘制已填写日期的数据，未填晨重或未估算热量的日期不补零、不插值。</p>
      </section>

      {form ? (
        <section className="card">
          <div className="card-head"><h2>{form.id ? '编辑每日记录' : '记录今天'}</h2></div>
          <div className="form-grid">
            {field('日期 *', 'date', 'date', { readOnly: form.morningWeight != null || form.waist != null || !!String(form.sleep ?? '').trim() })}
            <p className="hint wide">晨重、腰围与睡眠请在对应的日常健康记录中填写。</p>
            <label className="field wide"><span>饥饿 / 精神状态</span><input value={form.hunger} onChange={(e) => setForm((f) => (f ? { ...f, hunger: e.target.value } : f))} /></label>
            <label className="field wide"><span>活动后反应</span><input value={form.ankle} onChange={(e) => setForm((f) => (f ? { ...f, ankle: e.target.value } : f))} /></label>
            {MEALS.map(({ key, label }) => {
              const st = est[key];
              const photoMap = parsePhotos(form.photo, form.meal);
              const showPhoto = photoMap[key] || null;
              const removePhoto = () => setForm((f) => {
                if (!f) return f;
                const map = parsePhotos(f.photo, f.meal);
                delete map[key];
                return { ...f, photo: photosToStr(map) };
              });
              return (
                <div className="field wide" key={key} style={{ gridColumn: '1 / -1' }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {label}
                    <label className="btn-plain" style={{ fontSize: 12, cursor: 'pointer', color: 'var(--pine-2)' }}>
                      📷 {getCapabilities().ai ? '拍照估算' : '添加照片'}
                      <input
                        ref={(el) => { fileRefs.current[key] = el; }}
                        type="file" accept="image/*" hidden
                        onChange={(e) => { const f = e.target.files?.[0]; if (f) void onPickMeal(key, f); e.target.value = ''; }}
                      />
                    </label>
                    {st?.busy && (
                      <span className="hint" style={{ margin: 0 }}>
                        AI 估算中… {Math.max(0, Math.floor((nowTs - (st.startedAt || nowTs)) / 1000))}s
                      </span>
                    )}
                  </span>
                  <input value={String(form[key as 'breakfast' | 'lunch' | 'dinner' | 'snack'] ?? '')} onChange={(e) => setForm((f) => (f ? { ...f, [key]: e.target.value } : f))} placeholder="未吃写「未吃」，没记写「未记录」" />
                  {st?.err && <span className="hint" style={{ margin: 0, color: 'var(--st-danger)' }}>{st.err}</span>}
                  {showPhoto && (
                    <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 6 }}>
                      <div style={{ position: 'relative' }}>
                        <img src={attachmentUrl(showPhoto)} alt="餐食照片" style={{ width: 84, height: 84, objectFit: 'cover', borderRadius: 'var(--r-sm)', border: '1px solid var(--line)' }} />
                        <button type="button" onClick={removePhoto} title="移除这张照片"
                          style={{ position: 'absolute', top: -6, right: -6, width: 18, height: 18, borderRadius: '50%', border: 'none', background: 'var(--st-danger, #B4553F)', color: '#fff', fontSize: 11, lineHeight: '18px', cursor: 'pointer', padding: 0 }}>×</button>
                      </div>
                      {st?.est && (
                        <div className="hint" style={{ margin: 0, lineHeight: 1.6 }}>
                          <b style={{ color: 'var(--ink)' }}>{st.est.dish || label}</b>
                          {st.est.kcal.center != null && <> · 约 <b>{st.est.kcal.low ?? '?'}–{st.est.kcal.high ?? '?'}</b> kcal（中心 {st.est.kcal.center}）</>}
                          <br />蛋白质 {st.est.nutrition.protein ?? '—'}g · 脂肪 {st.est.nutrition.fat ?? '—'}g · 碳水 {st.est.nutrition.carb ?? '—'}g · 膳食纤维 {st.est.nutrition.fiber ?? '—'}g
                          {st.est.confidence && <><br />把握度：{st.est.confidence}{st.est.note ? ` · ${st.est.note}` : ''}</>}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {field('摄入中心值 kcal', 'kcalCenter', 'number', { step: '1' })}
            {field('摄入下限 kcal', 'kcalLow', 'number', { step: '1' })}
            {field('摄入上限 kcal', 'kcalHigh', 'number', { step: '1' })}
            <label className="field"><span>当日预算 kcal</span><input value={form.budget} onChange={(e) => setForm((f) => (f ? { ...f, budget: e.target.value } : f))} placeholder="当前起步 1800" /></label>
            <label className="field"><span>完整度</span>
              <select value={form.completeness} onChange={(e) => setForm((f) => (f ? { ...f, completeness: e.target.value } : f))}>
                <option value="">未填</option>
                {COMPLETENESS.filter((c) => c !== '未填').map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            <label className="field wide"><span>当天小结 / 明日只调整一件事</span><input value={form.summary} onChange={(e) => setForm((f) => (f ? { ...f, summary: e.target.value } : f))} /></label>
            <label className="field wide"><span>备注</span><input value={form.note} onChange={(e) => setForm((f) => (f ? { ...f, note: e.target.value } : f))} /></label>
          </div>
          <p className="hint" style={{ marginTop: 10 }}>空白 = 未记录，不代表 0；没吃请写「未吃」。摄入中心值与范围是估算，不是精确测量。</p>
          <div className="form-actions">
            <button className="btn btn-primary" type="button" disabled={saving} onClick={() => void save()}>{saving ? '保存中…' : form.id ? '保存修改' : '保存每日记录'}</button>
            <button className="btn btn-secondary" type="button" onClick={() => { setForm(null); setEst({}); }}>取消</button>
            {form.id && <button className="btn btn-secondary" type="button" onClick={() => { void del(form.id); setForm(null); setEst({}); }}>删除这条</button>}
          </div>
        </section>
      ) : (
        <>
          <div className="form-actions" style={{ marginTop: 0 }}>
            <button className="btn btn-primary" type="button" onClick={() => { setForm({ ...blank }); setEst({}); }}>
              + 记录今天
            </button>
          </div>
          <section className="card">
            <div className="card-head"><h2>每日记录</h2><span className="link">{days.length} 条</span></div>
            {days.length === 0 ? <p className="hint">还没有每日记录。可以先记今天的三餐与摄入估算。</p> : (
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th>日期</th><th>照片</th><th>历史晨重</th><th>摄入中心</th><th>营养素</th><th>完整度</th><th /></tr></thead>
                  <tbody>
                    {days.slice(0, 60).map((d) => {
                      const nu = parseNutrition(d.nutrition);
                      const hasNu = nu.protein != null || nu.fat != null || nu.carb != null || nu.fiber != null;
                      const pMap = parsePhotos(d.photo, d.meal);
                      const pKeys = Object.keys(pMap);
                      return (
                        <tr key={d.id}>
                          <td className="date">{d.date}</td>
                          <td>
                            {pKeys.length === 0 ? '—' : (
                              <div style={{ position: 'relative', display: 'inline-block' }}>
                                <img src={attachmentUrl(pMap[pKeys[0]])} alt="餐食" style={{ width: 40, height: 40, objectFit: 'cover', borderRadius: 6, border: '1px solid var(--line)' }} />
                                {pKeys.length > 1 && (
                                  <span style={{ position: 'absolute', bottom: -4, right: -4, background: 'var(--pine-2)', color: '#fff', fontSize: 9, lineHeight: 1, padding: '2px 4px', borderRadius: 8 }}>{pKeys.length}</span>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="num">{d.morningWeight != null ? `${d.morningWeight} kg` : '—'}</td>
                          <td className="num">
                            {d.kcalLow != null || d.kcalHigh != null
                              ? `${d.kcalLow ?? '?'}–${d.kcalHigh ?? '?'}`
                              : d.kcalCenter != null ? `${d.kcalCenter} kcal` : '—'}
                            {(d.kcalLow != null || d.kcalHigh != null) && d.kcalCenter != null && <small style={{ color: 'var(--ink-4)' }}> 中心 {d.kcalCenter}</small>}
                          </td>
                          <td>{hasNu ? <span style={{ fontSize: 12 }}>P{nu.protein ?? '—'} F{nu.fat ?? '—'} C{nu.carb ?? '—'}</span> : '—'}</td>
                          <td>{d.completeness || '未填'}</td>
                          <td className="act">
                            <button type="button" onClick={() => { setForm({ ...d }); setEst(estOfMeals(d.nutrition)); }}>编辑</button>
                            <button className="danger" type="button" onClick={() => void del(d.id)}>删除</button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
}
