// 日常健康 · 身体围度（复刻老版 js/app.views.body.js 的 bodyCardHTML + bodyFormHTML）。
//
// 约定（不可违反）：
//   - 围度是独立记录（body 表），与体重记录不合并、不互相换算，只做「同日关联展示」。
//   - 腰围只有一份：只存 body.waist。weights.waist 是旧字段，由 migrateWaistToBody 幂等搬过来。
//   - 围度没有参考区间，只做本人前后对比，绝不给「正常 / 异常」。
//   - 三项都可空但至少填一项；新增时同日已有记录则补进那一组，编辑时留空表示清掉这一项。
import { useState } from 'react';
import { Icon } from '../../components/icons';
import { useStore } from '../../store/useStore';
import { api } from '../../api/client';
import { EChart, type EChartSeries } from '../../lib/EChart';
import type { BodyMeasure, Weight } from '../../api/types';

const todayISO = () => new Date().toISOString().slice(0, 10);
const uid = () => 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const num = (v: number | null | undefined, dec = 1) =>
  v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(dec);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** 与老版 BODY_FIELDS 对齐；hint 是量尺位置提示，写进 placeholder。 */
export const BODY_FIELDS = [
  { k: 'chest' as const, label: '胸围', hint: '乳头水平一周', color: '#2F6B57' },
  { k: 'waist' as const, label: '腰围', hint: '肚脐水平一周，呼气末', color: '#B9583C' },
  { k: 'hip' as const, label: '臀围', hint: '臀部最突出处一周', color: '#A9752F' },
];
type BodyKey = (typeof BODY_FIELDS)[number]['k'];

export function bodyList(list: BodyMeasure[]): BodyMeasure[] {
  return list.slice().sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt || 0) - (b.createdAt || 0));
}
/** 同一天可能有多条，取最后一条（老版 bodyOf 语义）。 */
export function bodyOf(list: BodyMeasure[], date: string): BodyMeasure | null {
  const same = bodyList(list).filter((b) => b.date === date);
  return same.length ? same[same.length - 1] : null;
}
/** 同日体重：优先晨重（老版 weightOf 语义），只用于展示，不写回围度。 */
export function weightOf(weights: Weight[], date: string): Weight | null {
  return weights
    .filter((w) => w.date === date)
    .sort((a, b) => (a.tag === 'morning' ? -1 : 1) - (b.tag === 'morning' ? -1 : 1))[0] || null;
}

interface Draft { date: string; chest: string; waist: string; hip: string; note: string }
const emptyDraft = (date = todayISO()): Draft => ({ date, chest: '', waist: '', hip: '', note: '' });

export function BodySeg() {
  const { data, reload } = useStore();
  const body = data?.body ?? [];
  const weights = data?.weights ?? [];
  const [editing, setEditing] = useState<string | null>(null); // null=收起；''=新增；id=编辑
  const [draft, setDraft] = useState<Draft>(emptyDraft());
  const [msg, setMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const list = bodyList(body);

  // 写入 body 必须同时带上 weights/done —— 后端 replace_state 是整表替换，漏传会清空。
  // body 必须传真实数组（传 [] 会 DELETE FROM body），没有改动时传 undefined 不碰这张表。
  const persist = async (nextBody: BodyMeasure[] | undefined) => {
    setSaving(true);
    try {
      await api.putState({ weights, done: data?.done ?? {}, body: nextBody });
      await reload();
      return true;
    } catch (e) {
      setMsg('保存失败：' + (e instanceof Error ? e.message : String(e)));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const openAdd = () => { setEditing(''); setDraft(emptyDraft()); setMsg(null); };
  const openEdit = (b: BodyMeasure) => {
    setEditing(b.id);
    setDraft({
      date: b.date,
      chest: finite(b.chest) ? String(b.chest) : '',
      waist: finite(b.waist) ? String(b.waist) : '',
      hip: finite(b.hip) ? String(b.hip) : '',
      note: b.note || '',
    });
    setMsg(null);
  };

  const submit = async () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) { setMsg('请选择测量日期'); return; }
    const vals: Partial<Record<BodyKey, number>> = {};
    for (const f of BODY_FIELDS) {
      const raw = draft[f.k].trim();
      if (raw === '') continue;
      const n = Number(raw);
      // 老版口径：必须 > 1 且 <= 300（<= 1 视为填错，不是「1 厘米」）
      if (!Number.isFinite(n) || n <= 1 || n > 300) { setMsg(`${f.label}请填 1–300 之间的厘米数`); return; }
      vals[f.k] = n;
    }
    if (!Object.keys(vals).length) { setMsg('至少填一项围度'); return; }
    const note = draft.note.trim().slice(0, 120);

    let next: BodyMeasure[];
    if (editing) {
      // 编辑：整条替换，留空表示清掉这一项
      next = body.map((b) => (b.id === editing
        ? { ...b, date: draft.date, chest: null, waist: null, hip: null, ...vals, note }
        : b));
    } else {
      const cur = bodyOf(body, draft.date);
      next = cur
        // 新增且同日已有记录：补进当天那一组，不多出一条；备注留空时保留原备注
        ? body.map((b) => (b.id === cur.id ? { ...b, ...vals, note: note || b.note } : b))
        : [...body, { id: uid(), date: draft.date, chest: null, waist: null, hip: null, ...vals, note, createdAt: Date.now() } as BodyMeasure];
    }
    if (await persist(next)) { setEditing(null); setMsg(null); }
  };

  const del = async (b: BodyMeasure) => {
    const label = BODY_FIELDS.filter((f) => finite(b[f.k])).map((f) => `${f.label} ${b[f.k]}`).join('、');
    if (!confirm(`删除 ${b.date} 的围度记录（${label || '空'}）？`)) return;
    await persist(body.filter((x) => x.id !== b.id));
  };

  const series: EChartSeries[] = BODY_FIELDS
    .map((f) => ({ name: f.label, color: f.color, points: list.filter((b) => finite(b[f.k])).map((b) => ({ date: b.date, value: b[f.k] as number })) }))
    .filter((s) => s.points.length);

  const sum = BODY_FIELDS.map((f) => {
    const pts = list.filter((b) => finite(b[f.k])).map((b) => ({ date: b.date, value: b[f.k] as number }));
    const cur = pts.length ? pts[pts.length - 1] : undefined;
    const prev = pts.length > 1 ? pts[pts.length - 2] : undefined;
    const d = cur && prev ? cur.value - prev.value : null;
    const sub = !cur ? '还没记录'
      : d === null ? `${cur.date}　首次记录`
        : `${cur.date}　较上次 ${d > 0 ? '+' : ''}${d.toFixed(1)} cm`;
    return (
      <div className="bs-item" key={f.k}>
        <span className="bs-k">{f.label}</span>
        <span className="bs-v">{cur ? num(cur.value) : '—'}<small>cm</small></span>
        <span className={'bs-d' + (cur ? '' : ' none')}>{sub}</span>
      </div>
    );
  });

  const legend = (
    <div className="body-legend">
      {BODY_FIELDS.map((f) => (
        <span key={f.k}><i className="bl-dot" style={{ background: f.color }} />{f.label}</span>
      ))}
    </div>
  );

  return (
    <section className="card">
      <div className="bs-head">
        <h2>身体围度</h2>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          {list.length ? legend : null}
          <button className="btn btn-ghost" type="button" onClick={openAdd}><Icon name="plus" />记录围度</button>
        </div>
      </div>

      {editing !== null && (
        <div style={{ marginBottom: 16, padding: 12, background: 'var(--bg-sunken)', borderRadius: 'var(--r-sm)' }}>
          <div className="form-grid">
            <label className="field"><span>测量日期 *</span><input type="date" value={draft.date} onChange={(e) => setDraft((d) => ({ ...d, date: e.target.value }))} /></label>
            {BODY_FIELDS.map((f) => (
              <label className="field" key={f.k}>
                <span>{f.label} cm</span>
                <input type="number" step="0.1" min="1" max="300" value={draft[f.k]} placeholder={f.hint} onChange={(e) => setDraft((d) => ({ ...d, [f.k]: e.target.value }))} />
              </label>
            ))}
            <label className="field wide"><span>备注</span><input maxLength={120} value={draft.note} placeholder="如量尺位置、衣着、测量时间" onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))} /></label>
          </div>
          <p className="hint" style={{ marginTop: 10 }}>三项都可以不填，但至少填一项。同一天再记会更新当天那一组，不会多出一条；编辑时留空表示清掉这一项。</p>
          {msg && <p className="hint" style={{ color: 'var(--st-danger-fg)', margin: '6px 0 0' }} role="alert">{msg}</p>}
          <div className="form-actions">
            <button className="btn btn-primary" type="button" disabled={saving} onClick={() => void submit()}>{saving ? '保存中…' : editing ? '保存修改' : '保存围度'}</button>
            <button className="btn btn-secondary" type="button" onClick={() => { setEditing(null); setMsg(null); }}>取消</button>
          </div>
        </div>
      )}

      {!list.length ? (
        <div className="body-empty">还没有围度记录。量一次胸、腰、臀，才能看出腰围是不是跟着体重一起动。</div>
      ) : (
        <>
          <div className="body-sum">{sum}</div>
          <div className="chart-box">
            <EChart
              series={series}
              unit="cm"
              emptyText="还没有围度记录。"
              height={typeof window !== 'undefined' && window.innerWidth < 700 ? 230 : 270}
            />
          </div>
          <div className="table-wrap" style={{ marginTop: 6 }}>
            <table className="data b-table">
              <thead><tr><th>日期</th><th>胸围</th><th>腰围</th><th>臀围</th><th>同日体重</th><th>备注</th><th /></tr></thead>
              <tbody>
                {list.slice().reverse().map((b) => {
                  const w = weightOf(weights, b.date);
                  return (
                    <tr key={b.id}>
                      <td className="date">{b.date}</td>
                      <td className="ref" style={{ textAlign: 'left' }}>{finite(b.chest) ? num(b.chest) : '—'}</td>
                      <td className="ref" style={{ textAlign: 'left' }}>{finite(b.waist) ? num(b.waist) : '—'}</td>
                      <td className="ref" style={{ textAlign: 'left' }}>{finite(b.hip) ? num(b.hip) : '—'}</td>
                      <td className="ref" style={{ textAlign: 'left' }}>{w && finite(w.kg) ? `${num(w.kg)} kg` : '—'}</td>
                      <td style={{ color: 'var(--muted)', fontSize: 10.5 }}>{b.note || '—'}</td>
                      <td className="act">
                        <button type="button" onClick={() => openEdit(b)}>编辑</button>
                        <button className="danger" type="button" onClick={() => void del(b)}>删除</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="hint" style={{ marginTop: 12 }}>围度没有统一参考区间，这里只做同一个人前后对比。腰围按肚脐水平一周、呼气末量；同一位置同一时间量，数值才有可比性。</p>
        </>
      )}
    </section>
  );
}
