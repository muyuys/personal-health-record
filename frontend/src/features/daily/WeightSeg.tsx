// 日常健康 · 体重与饮食段（复刻旧 renderWeight / slImWeightHTML，js/app.views.body.js:331）。
// 内层三 tab：体重 / 饮食 / 复盘。体重段含：最近记录摘要、体重趋势、身体围度、身体成分、
// 记录明细（可编辑）、称重规则、当前计划（含减重进度）、两套口径说明。
import { useEffect, useRef, useState } from 'react';
import { useHead } from '../../components/head';
import { Icon } from '../../components/icons';
import { useStore } from '../../store/useStore';
import { api } from '../../api/client';
import { ARCHIVE } from '../../lib/archive';
import type { BodyMeasure, Weight } from '../../api/types';
import { EChart, type EChartPoint } from '../../lib/EChart';
import { DietSeg } from './DietSeg';
import { WeekSeg } from './WeekSeg';
import { BodySeg, bodyOf } from './BodySeg';
import { CompSeg, WEIGHT_METRICS, metricVal, type WeightMetricKey } from './CompSeg';

const today = () => new Date().toISOString().slice(0, 10);
const uid = () => 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const num = (v: number | null | undefined, dec = 1) =>
  v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(dec);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

// 体重趋势的时间范围快捷选项（与睡眠段一致的交互），按「最近 N 天」裁剪数据点。
type WeightRangeKey = '7' | '30' | '90' | 'all';
const WEIGHT_RANGES: { k: WeightRangeKey; label: string; days: number | null }[] = [
  { k: '7', label: '近 7 天', days: 7 },
  { k: '30', label: '近 30 天', days: 30 },
  { k: '90', label: '近 90 天', days: 90 },
  { k: 'all', label: '全部', days: null },
];

type InnerSeg = 'weight' | 'diet' | 'review';
const INNER = [
  { k: 'weight', label: '体重' },
  { k: 'diet', label: '饮食' },
  { k: 'review', label: '复盘' },
] as const;

function weightList(ws: Weight[]): Weight[] {
  return ws.slice().sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)));
}
function morningSeries(ws: Weight[]) {
  const m = new Map<string, number[]>();
  weightList(ws)
    .filter((w) => w.tag === 'morning' && Number.isFinite(w.kg as number))
    .forEach((w) => {
      const arr = m.get(w.date) || [];
      arr.push(w.kg as number);
      m.set(w.date, arr);
    });
  return Array.from(m.entries())
    .map(([date, arr]) => ({ date, kg: arr.reduce((s, x) => s + x, 0) / arr.length }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * 旧版腰围记在体重记录里（weights.waist）。围度表建立后腰围只认 body，
 * 这里把残留值搬过去；id 用 'b-' + 体重 id，重复执行不会翻倍（老版 migrateWaistToBody）。
 */
function migrateWaistToBody(weights: Weight[], body: BodyMeasure[]): { body: BodyMeasure[]; moved: number } {
  const out = body.slice();
  let moved = 0;
  for (const w of weights) {
    if (!finite(w.waist) || !(w.waist > 0)) continue;
    if (out.some((b) => b.id === 'b-' + w.id || (b.date === w.date && finite(b.waist)))) continue;
    out.push({
      id: 'b-' + w.id, date: w.date, chest: null, waist: w.waist, hip: null,
      note: '由旧体重记录里的腰围迁移', createdAt: Date.now(),
    });
    moved++;
  }
  return { body: out, moved };
}

interface Draft {
  date: string; kg: string; tag: string; waist: string; note: string;
  bodyFat: string; muscle: string; bmi: string; visceralFat: string; bmr: string; bone: string;
}
const emptyDraft = (): Draft => ({
  date: today(), kg: '', tag: 'morning', waist: '', note: '',
  bodyFat: '', muscle: '', bmi: '', visceralFat: '', bmr: '', bone: '',
});
const draftOf = (w: Weight): Draft => ({
  date: w.date, kg: finite(w.kg) ? String(w.kg) : '', tag: w.tag || 'morning',
  waist: '', note: w.note || '',
  bodyFat: finite(w.bodyFat) ? String(w.bodyFat) : '',
  muscle: finite(w.muscle) ? String(w.muscle) : '',
  bmi: finite(w.bmi) ? String(w.bmi) : '',
  visceralFat: finite(w.visceralFat) ? String(w.visceralFat) : '',
  bmr: finite(w.bmr) ? String(w.bmr) : '',
  bone: finite(w.bone) ? String(w.bone) : '',
});

export function WeightSeg() {
  const { data, reload } = useStore();
  const { setHead } = useHead();
  const [inner, setInner] = useState<InnerSeg>('weight');
  // editingId：null=收起；''=新增；其它=编辑该条
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [msg, setMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const migrated = useRef(false);

  const ws = data?.weights ?? [];
  const list = weightList(ws);
  const cur = list.length ? list[list.length - 1] : null;

  useEffect(() => {
    const label = INNER.find((s) => s.k === inner)?.label || '';
    setHead({
      eyebrow: '当前档案 · 我的档案',
      title: '减重',
      sub: '体重管理统一入口　·　体重记录与饮食合并为一个主题　·　当前：' + label,
      actions: (
        <>
          {inner === 'weight' && (
            <>
              <button className="btn btn-primary" type="button" onClick={() => { setEditingId(''); setDraft(emptyDraft()); setMsg(null); }}>
                <Icon name="plus" />
                记录体重
              </button>
              <button className="btn" type="button" onClick={() => setInner('diet')}>
                <Icon name="plus" />
                记录今天
              </button>
            </>
          )}
          {inner === 'diet' && (
            <button className="btn btn-primary" type="button" onClick={() => setInner('diet')}>
              <Icon name="plus" />
              记录今天
            </button>
          )}
          {inner === 'review' && (
            <button className="btn btn-primary" type="button" onClick={() => setInner('review')}>
              <Icon name="plus" />
              写周复盘
            </button>
          )}
        </>
      ),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inner]);

  /**
   * 写入体重。nextBody 传 undefined 表示本次不动围度表 ——
   * 后端 replace_state 对 body 是「传了就整表替换」，传 [] 会清空围度。
   */
  const persist = async (nextWeights: Weight[], nextBody?: BodyMeasure[]) => {
    setSaving(true);
    try {
      await api.putState({ weights: nextWeights, done: data?.done ?? {}, body: nextBody });
      await reload();
      return true;
    } catch (e) {
      setMsg('保存失败：' + (e instanceof Error ? e.message : String(e)));
      return false;
    } finally {
      setSaving(false);
    }
  };

  // 启动时把旧体重记录里的腰围搬进围度表（幂等，只在真有残留时写一次）
  useEffect(() => {
    if (migrated.current || !data) return;
    migrated.current = true;
    const { body: nextBody, moved } = migrateWaistToBody(data.weights ?? [], data.body ?? []);
    if (moved > 0) void persist(data.weights ?? [], nextBody);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const submit = async () => {
    const kg = parseFloat(draft.kg);
    if (!Number.isFinite(kg)) { setMsg('请填体重（kg）'); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) { setMsg('请选择日期'); return; }

    // 6 项体成分：空 / 非正数 → null，保持「可空」语义（老版 readWeightMetrics）
    const metrics = {} as Record<WeightMetricKey, number | null>;
    for (const m of WEIGHT_METRICS) {
      const raw = draft[m.k].trim();
      const n = raw === '' ? NaN : Number(raw);
      metrics[m.k] = Number.isFinite(n) && n > 0 ? n : null;
    }

    const rec: Weight = {
      id: editingId || uid(), date: draft.date, kg, tag: draft.tag,
      waist: null, // 腰围只存 body.waist，不再往 weights 写
      note: draft.note,
      bodyFat: metrics.bodyFat, muscle: metrics.muscle, bmi: metrics.bmi,
      visceralFat: metrics.visceralFat, bmr: metrics.bmr, bone: metrics.bone,
    };
    const nextWeights = editingId ? ws.map((w) => (w.id === editingId ? rec : w)) : [...ws, rec];

    // 体重表单里填的腰围 → 补进当天那一组围度（老版 upsertBody 语义）
    let nextBody: BodyMeasure[] | undefined;
    const waistRaw = draft.waist.trim();
    if (waistRaw !== '') {
      const waist = Number(waistRaw);
      if (!Number.isFinite(waist) || waist <= 1 || waist > 300) { setMsg('腰围请填 1–300 之间的厘米数'); return; }
      const body = data?.body ?? [];
      const same = bodyOf(body, draft.date);
      nextBody = same
        ? body.map((b) => (b.id === same.id ? { ...b, waist } : b))
        : [...body, { id: uid().replace(/^w/, 'b'), date: draft.date, chest: null, waist, hip: null, note: '', createdAt: Date.now() } as BodyMeasure];
    }

    if (await persist(nextWeights, nextBody)) {
      setEditingId(null);
      setDraft(emptyDraft());
      setMsg(null);
    }
  };

  const delWeight = async (id: string) => {
    if (!confirm('删除这条体重记录？')) return;
    await persist(ws.filter((w) => w.id !== id));
  };

  return (
    <div className="stack" style={{ minWidth: 0, maxWidth: '100%' }}>
      <div className="filter-row" style={{ marginBottom: 4, flexWrap: 'wrap' }}>
        {INNER.map((s) => (
          <button
            key={s.k}
            type="button"
            className={'filter-chip' + (s.k === inner ? ' on' : '')}
            onClick={() => setInner(s.k)}
          >
            {s.label}
          </button>
        ))}
      </div>

      {inner === 'diet' && <DietSeg />}
      {inner === 'review' && <WeekSeg />}
      {inner === 'weight' && (
        <WeightBody
          list={list}
          cur={cur}
          data={data}
          editingId={editingId}
          setEditingId={setEditingId}
          draft={draft}
          setDraft={setDraft}
          msg={msg}
          setMsg={setMsg}
          saving={saving}
          submit={submit}
          delWeight={delWeight}
        />
      )}
    </div>
  );
}

function WeightBody({
  list, cur, data, editingId, setEditingId, draft, setDraft, msg, setMsg, saving, submit, delWeight,
}: {
  list: Weight[];
  cur: Weight | null;
  data: NonNullable<ReturnType<typeof useStore>['data']> | null;
  editingId: string | null;
  setEditingId: (v: string | null) => void;
  draft: Draft;
  setDraft: (u: Draft | ((d: Draft) => Draft)) => void;
  msg: string | null;
  setMsg: (v: string | null) => void;
  saving: boolean;
  submit: () => Promise<void>;
  delWeight: (id: string) => Promise<void>;
}) {
  const body = data?.body ?? [];
  const mSeries = morningSeries(data?.weights ?? []);
  const bl = mSeries.length >= 7
    ? { ok: true, kg: mSeries.slice(-7).reduce((s, x) => s + x.kg, 0) / 7, days: mSeries.length, need: 0 }
    : { ok: false, kg: null as number | null, days: mSeries.length, need: 7 - mSeries.length };
  const target = Number.isFinite(ARCHIVE.weight?.target as number) ? (ARCHIVE.weight!.target as number) : null;
  const startKg = Number.isFinite(ARCHIVE.weight?.start as number) ? (ARCHIVE.weight!.start as number) : null;
  const prev = list.length > 1 ? list[list.length - 2] : null;
  const diff = cur && prev ? (cur.kg as number) - (prev.kg as number) : null;
  const since7 = list.filter((w) => Date.now() - Date.parse(w.date + 'T00:00:00') <= 7 * 864e5);
  const condLabel = (tag: string) => (tag === 'morning' ? '晨重' : tag === 'device' ? '设备测量' : tag === 'reported' ? '自报' : '其他时段');

  // 减重进度：没记录 / 没设起点或目标 → 不计算（老版 progressPct，不拿 0% 或 NaN 冒充）
  const pct = (() => {
    if (!cur || !finite(cur.kg) || startKg === null || target === null || startKg === target) return null;
    return Math.min(100, Math.max(0, ((startKg - cur.kg) / (startKg - target)) * 100));
  })();
  const progressText = !cur ? '还没有称重记录，暂不计算'
    : target === null ? '档案里还没设长期目标，暂不计算'
      : startKg === null ? '起点未定，暂不计算'
        : `${Math.round(pct as number)} %　·　距目标 ${((cur.kg as number) - target).toFixed(1)} kg`;

  const [range, setRange] = useState<WeightRangeKey>('all');
  const [includeTarget, setIncludeTarget] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [page, setPage] = useState(1);
  const PAGE = 20;
  const rangeMeta = WEIGHT_RANGES.find((r) => r.k === range) || WEIGHT_RANGES[WEIGHT_RANGES.length - 1];
  const rangeCut = rangeMeta.days != null ? Date.now() - rangeMeta.days * 864e5 : null;
  const points: EChartPoint[] = list
    .filter((w) => Number.isFinite(w.kg as number))
    .filter((w) => rangeCut == null || Date.parse(w.date + 'T00:00:00') >= rangeCut)
    .map((w) => ({ date: w.date, value: w.kg as number }));
  const pointVals = points.map((p) => p.value);
  const minVal = pointVals.length ? Math.min(...pointVals) : null;
  const maxVal = pointVals.length ? Math.max(...pointVals) : null;
  const targetOutOfRange =
    target !== null &&
    minVal !== null &&
    maxVal !== null &&
    (target < minVal - 0.5 || target > maxVal + 0.5);
  const showTargetSeries = includeTarget && targetOutOfRange && target !== null && points.length >= 2;
  const targetNote =
    target === null
      ? '未设长期目标'
      : showTargetSeries
        ? `已包含长期目标线 ${target.toFixed(1)} kg`
        : targetOutOfRange && minVal !== null && maxVal !== null
          ? `长期目标 ${target.toFixed(1)} kg（${target < minVal ? '低于' : '高于'}当前纵轴 ${minVal.toFixed(1)}–${maxVal.toFixed(1)} kg，可点右侧「含目标线」同屏查看）`
          : `虚线为长期目标 ${target.toFixed(1)} kg`;
  const revList = list.slice().reverse();
  const totalPages = Math.max(1, Math.ceil(revList.length / PAGE));
  const curPage = Math.min(page, totalPages);
  const pageRows = revList.slice((curPage - 1) * PAGE, curPage * PAGE);

  return (
    <>
      {/* 最近记录摘要 */}
      <section className="card" style={{ minWidth: 0 }}>
        <div className="card-head">
          <h2>最近记录</h2>
          <span className="link">{cur ? `${cur.date}　·　${condLabel(cur.tag)}` : '还没有记录'}</span>
        </div>
        {cur ? (
          <div className="stats-bar">
            <div className="stats-cell"><small>最近体重</small><b>{num(cur.kg)} kg</b></div>
            <div className="stats-cell"><small>较上次</small><b>{diff === null ? '—' : (diff > 0 ? '+' : '') + diff.toFixed(1) + ' kg'}</b>{diff !== null && prev && <i>{prev.date}</i>}</div>
            <div className="stats-cell"><small>最近 7 次晨重均值</small><b>{bl.ok ? `${num(bl.kg as number)} kg` : '—'}</b>{!bl.ok && <i>{bl.days ? `记录中 · 还需 ${bl.need} 天` : '未建立'}</i>}</div>
            <div className="stats-cell"><small>近 7 天</small><b>{since7.length} 次</b></div>
          </div>
        ) : (
          <p className="hint" style={{ margin: 0 }}>还没有称重记录。记下第一次体重后，这里会显示最近一条与趋势。</p>
        )}
      </section>

      {/* 记录体重 / 编辑体重表单 */}
      {editingId !== null && (
        <section className="card">
          <div className="card-head"><h2>{editingId ? '编辑体重' : '记录体重'}</h2></div>
          <div className="form-grid">
            <label className="field"><span>日期 *</span><input type="date" value={draft.date} onChange={(e) => setDraft((d) => ({ ...d, date: e.target.value }))} /></label>
            <label className="field"><span>体重 (kg)</span><input type="number" step="0.1" value={draft.kg} placeholder="如 62.5" onChange={(e) => setDraft((d) => ({ ...d, kg: e.target.value }))} /></label>
            <label className="field"><span>时段</span>
              <select value={draft.tag} onChange={(e) => setDraft((d) => ({ ...d, tag: e.target.value }))}>
                <option value="morning">晨重</option><option value="device">设备测量</option><option value="reported">自报</option><option value="other">其他时段</option>
              </select>
            </label>
            <label className="field"><span>腰围 (cm)</span><input type="number" step="0.1" value={draft.waist} placeholder="补进当天围度，可留空" onChange={(e) => setDraft((d) => ({ ...d, waist: e.target.value }))} /></label>
            <label className="field wide"><span>备注</span><input value={draft.note} onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))} /></label>
          </div>
          <p className="hint" style={{ margin: '12px 0 6px' }}>身体成分（体脂秤，可全部留空）：</p>
          <div className="form-grid">
            {WEIGHT_METRICS.map((m) => (
              <label className="field" key={m.k}>
                <span>{m.label}{m.unit ? ` (${m.unit})` : ''}</span>
                <input type="number" step={m.step} min="0" inputMode="decimal" value={draft[m.k]} placeholder="可空" onChange={(e) => setDraft((d) => ({ ...d, [m.k]: e.target.value }))} />
              </label>
            ))}
          </div>
          {msg && <p className="hint" style={{ color: 'var(--st-danger-fg)', margin: '8px 0 0' }} role="alert">{msg}</p>}
          <div className="form-actions">
            <button className="btn btn-primary" type="button" disabled={saving} onClick={() => void submit()}>{saving ? '保存中…' : editingId ? '保存修改' : '保存'}</button>
            <button className="btn btn-secondary" type="button" onClick={() => { setEditingId(null); setMsg(null); }}>取消</button>
          </div>
        </section>
      )}

      {/* 体重趋势 */}
      <section className="card chart-card" style={{ minWidth: 0, overflowX: 'hidden' }}>
        <div className="chart-head">
          <div className="chart-title" style={{ minWidth: 0 }}>
            <h2>体重趋势</h2>
            <p>
              {list.length
                ? `${rangeMeta.days != null ? `近 ${rangeMeta.days} 天` : '全部'} ${points.length} 个数据点　·　共 ${list.length} 条 / ${new Set(list.map((w) => w.date)).size} 天　·　${targetNote}　ㆍ可拖底部滑块选择区间`
                : '还没有称重记录，记两次以上才画得出趋势'}
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end', maxWidth: '100%', minWidth: 0 }}>
            <div className="segmented" role="tablist" aria-label="时间范围" style={{ maxWidth: '100%', overflowX: 'auto' }}>
              {WEIGHT_RANGES.map((r) => (
                <button
                  key={r.k}
                  role="tab"
                  type="button"
                  aria-selected={r.k === range}
                  className={r.k === range ? 'on' : ''}
                  onClick={() => setRange(r.k)}
                >
                  {r.label}
                </button>
              ))}
            </div>
            {targetOutOfRange && points.length >= 2 && (
              <button
                type="button"
                className={'filter-chip' + (includeTarget ? ' on' : '')}
                aria-pressed={includeTarget}
                onClick={() => setIncludeTarget((v) => !v)}
              >
                {includeTarget ? '已含目标线' : '含目标线'}
              </button>
            )}
            <span className={'chip chip-sm ' + (bl.ok ? 'green' : 'amber')}>{bl.ok ? '已建立晨重基线' : '基线待建立'}</span>
          </div>
        </div>
        <div className="chart-box" style={{ minWidth: 0, overflowX: 'hidden' }}>
          <EChart
            points={showTargetSeries ? undefined : points}
            series={
              showTargetSeries
                ? [
                    { name: '体重', points, color: '#2F6B57' },
                    {
                      name: `长期目标 (${target!.toFixed(1)} kg)`,
                      points: [
                        { date: points[0].date, value: target! },
                        { date: points[points.length - 1].date, value: target! },
                      ],
                      color: '#A9752F',
                    },
                  ]
                : undefined
            }
            target={showTargetSeries ? null : target}
            unit="kg"
            name="体重"
            emptyText="还没有称重记录。点右上角「记录体重」记第一次，之后每天一条就能看出趋势。"
            zoom
          />
        </div>
      </section>

      {/* 身体围度（独立记录，腰围只在这里） */}
      <BodySeg />

      {/* 身体成分（体脂秤 6 项 tab + 趋势） */}
      <CompSeg weights={data?.weights ?? []} />

      {/* 记录明细 */}
      <details className="detail-fold" open={detailOpen} onToggle={(e) => setDetailOpen((e.currentTarget as HTMLDetailsElement).open)}>
        <summary className="df-sum">
          <span className="df-title"><span className="df-chev" aria-hidden="true" />记录明细</span>
          <span className="df-count">{list.length} 条</span>
          <span className="df-hint">{detailOpen ? '收起' : '展开查看'}</span>
        </summary>
        <div className="df-body">
          {list.length === 0 ? <p className="hint">还没有称重记录。</p> : (
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th className="col-date">日期</th><th className="num">体重</th><th className="num">体脂率</th><th className="num">骨骼肌</th><th className="num">BMI</th><th className="num">基础代谢</th><th>条件</th><th>腰围</th><th>备注</th><th /></tr></thead>
                <tbody>
                  {pageRows.map((w) => {
                    const b = bodyOf(body, w.date);
                    return (
                      <tr key={w.id}>
                        <td className="date">{w.date}</td>
                        <td className="num">{num(w.kg)}<span style={{ color: 'var(--ink-5)', fontSize: 9 }}> kg</span></td>
                        <td className="num">{metricVal(w, 'bodyFat') !== null ? `${num(w.bodyFat)}%` : '—'}</td>
                        <td className="num">{metricVal(w, 'muscle') !== null ? `${num(w.muscle)}` : '—'}</td>
                        <td className="num">{metricVal(w, 'bmi') !== null ? num(w.bmi) : '—'}</td>
                        <td className="num">{metricVal(w, 'bmr') !== null ? num(w.bmr, 0) : '—'}</td>
                        <td><span className={'chip chip-sm ' + (w.tag === 'morning' ? 'green' : 'mute')}>{condLabel(w.tag)}</span></td>
                        <td>{b && finite(b.waist) ? `${b.waist} cm` : '—'}</td>
                        <td style={{ color: 'var(--ink-4)', fontSize: 10.5 }}>{w.note || '—'}</td>
                        <td className="act">
                          <button type="button" onClick={() => { setEditingId(w.id); setDraft(draftOf(w)); setMsg(null); }}>编辑</button>
                          <button className="danger" type="button" onClick={() => void delWeight(w.id)}>删除</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {totalPages > 1 && (
                <div className="pager" style={{ display: 'flex', gap: 8, justifyContent: 'center', alignItems: 'center', marginTop: 12 }}>
                  <button className="btn btn-ghost" type="button" disabled={curPage <= 1} onClick={() => setPage(curPage - 1)}>上一页</button>
                  <span className="hint">{curPage} / {totalPages}</span>
                  <button className="btn btn-ghost" type="button" disabled={curPage >= totalPages} onClick={() => setPage(curPage + 1)}>下一页</button>
                </div>
              )}
            </div>
          )}
        </div>
      </details>

      {/* 称重与记录规则 / 当前计划 */}
      <div className="grid-2" style={{ minWidth: 0 }}>
        <section className="card" style={{ minWidth: 0 }}>
          <div className="card-head"><h2>称重与记录规则</h2></div>
          {((ARCHIVE.weight?.rules as string[]) || []).map((r, i) => (
            <div className="task" key={i}><div className="task-body"><p className="task-text" style={{ fontSize: 12 }}>{i + 1}. {r}</p></div></div>
          ))}
        </section>
        <section className="card" style={{ minWidth: 0 }}>
          <div className="card-head"><h2>当前计划</h2><span className="chip amber chip-sm">建议值</span></div>
          <div className="tl-row"><time>摄入</time><p>{ARCHIVE.weight?.kcal || '未记录'}</p></div>
          <div className="tl-row"><time>阶段目标</time><p>{ARCHIVE.weight?.stageTarget || '未设'}</p></div>
          <div className="tl-row"><time>长期目标</time><p>{target === null ? '档案里还没设长期目标' : target.toFixed(1) + ' kg'}</p></div>
          <div className="tl-row"><time>减重进度</time><p>{progressText}</p></div>
          <p className="hint" style={{ marginTop: 10 }}>以上为自行复盘计划，未设置提醒；体重变化需结合实际记录与身体反应调整。</p>
        </section>
      </div>

      {/* 两套体重口径说明 */}
      <details className="detail-fold">
        <summary className="df-sum">
          <span className="df-title"><span className="df-chev" aria-hidden="true" />两套体重口径怎么区分</span>
          <span className="df-hint">只读说明</span>
        </summary>
        <div className="df-body">
          <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--ink-4)', fontSize: 12.5, lineHeight: 1.9 }}>
            <li><b>每日晨重</b>：减重打卡用的体重，在「饮食」段逐日记录，按统一条件称量（晨起排尿后、进食前、同一台秤），用来看每天的变化与减重趋势。</li>
            <li><b>就诊体重</b>：就诊时测得、随病历记下的体重，记录在本段的记录表里，是病历资料的一部分。</li>
            <li>两套口径的称量场景不同，数值本来就会有差别，所以各自独立记录、不自动合并、也不互相换算。看减重趋势以每日晨重为准；就诊引用体重时，以病历记录为准。</li>
          </ul>
        </div>
      </details>
    </>
  );
}
