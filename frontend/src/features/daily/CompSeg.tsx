// 日常健康 · 身体成分（体脂秤 6 项）：复刻老版 js/app.views.body.js 的 compCardHTML / paintCompChart。
//
// 约定：
//   - 6 项附着在每条体重记录上（bodyFat/muscle/bmi/visceralFat/bmr/bone），全部可空 —— 普通体重秤只填 kg。
//   - 取值口径同老版 weightMetricVal：非有限值或 <= 0 一律当 null（没测就是没测，不补 0）。
//   - 体脂秤指标受水分、进食影响大，只做本人前后对比，不设固定参考区间。
//   - 同一天称了多次，趋势图只画当天最后一次，其余仍在明细表里。
import { useState } from 'react';
import { EChart, type EChartPoint } from '../../lib/EChart';
import type { Weight } from '../../api/types';

/** 与老版 WEIGHT_METRICS 对齐。dec 是显示小数位，step 是录入步长。 */
export const WEIGHT_METRICS = [
  { k: 'bodyFat' as const, label: '体脂率', unit: '%', dec: 1, step: 0.1 },
  { k: 'muscle' as const, label: '肌肉量', unit: 'kg', dec: 1, step: 0.1 },
  { k: 'bmi' as const, label: 'BMI', unit: '', dec: 1, step: 0.1 },
  { k: 'visceralFat' as const, label: '内脏脂肪', unit: '级', dec: 0, step: 1 },
  { k: 'bmr' as const, label: '基础代谢', unit: 'kcal', dec: 0, step: 1 },
  { k: 'bone' as const, label: '骨量', unit: 'kg', dec: 1, step: 0.1 },
];
export type WeightMetricKey = (typeof WEIGHT_METRICS)[number]['k'];

const num = (v: number | null | undefined, dec = 1) =>
  v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(dec);

/** 老版 weightMetricVal：非有限值或 <= 0 一律返回 null。 */
export function metricVal(w: Weight | null | undefined, k: WeightMetricKey): number | null {
  if (!w) return null;
  const v = w[k];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

function weightList(ws: Weight[]): Weight[] {
  return ws.slice().sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)));
}

/** 某指标最近一次有值的记录（老版 latestMetricRecord）。 */
function latestRecord(list: Weight[], k: WeightMetricKey): Weight | null {
  return list.slice().reverse().find((w) => metricVal(w, k) !== null) || null;
}

/** 趋势序列：同日多次只取当天最后一次（老版 onePerDay: true）。 */
function metricSeries(list: Weight[], k: WeightMetricKey): EChartPoint[] {
  const byDate = new Map<string, number>();
  for (const w of list) {
    const v = metricVal(w, k);
    if (v !== null) byDate.set(w.date, v); // list 已按日期升序，后写的即当天最后一次
  }
  return Array.from(byDate.entries()).map(([date, value]) => ({ date, value }));
}

export function CompSeg({ weights }: { weights: Weight[] }) {
  const list = weightList(weights);
  const [metric, setMetric] = useState<WeightMetricKey>('bodyFat');

  const withData = WEIGHT_METRICS.filter((m) => metricSeries(list, m.k).length);
  const active = withData.some((m) => m.k === metric) ? metric : withData[0]?.k;

  const stats = WEIGHT_METRICS.map((m) => {
    const rec = latestRecord(list, m.k);
    const withVal = list.filter((w) => metricVal(w, m.k) !== null);
    const prev = withVal.slice(-2)[0];
    const cur = metricVal(rec, m.k);
    const d = rec && prev && prev.id !== rec.id ? (cur as number) - (metricVal(prev, m.k) as number) : null;
    const sub = !rec ? '还没录入'
      : d === null ? rec.date
        : `${rec.date}　较上次 ${d > 0 ? '+' : ''}${d.toFixed(m.dec)}`;
    return (
      <div className="bs-item" key={m.k}>
        <span className="bs-k">{m.label}</span>
        <span className="bs-v">{rec ? num(cur, m.dec) : '—'}{m.unit ? <small>{m.unit}</small> : null}</span>
        <span className={'bs-d' + (rec ? '' : ' none')}>{sub}</span>
      </div>
    );
  });

  if (!withData.length) {
    return (
      <section className="card">
        <div className="bs-head"><h2>身体成分（体脂秤）</h2><span className="link">未录入</span></div>
        <div className="body-empty">还没有体脂秤数据。新增或编辑体重记录时可补录体脂率、肌肉量、BMI、内脏脂肪、基础代谢、骨量，指标会自动出现在这里做趋势对比。</div>
      </section>
    );
  }

  const cur = WEIGHT_METRICS.find((m) => m.k === active)!;

  return (
    <section className="card">
      <div className="bs-head">
        <h2>身体成分（体脂秤）</h2>
        <div className="segmented" role="tablist" aria-label="身体成分指标">
          {withData.map((m) => (
            <button
              key={m.k}
              role="tab"
              type="button"
              aria-selected={m.k === active}
              className={m.k === active ? 'on' : ''}
              onClick={() => setMetric(m.k)}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>
      <div className="body-sum">{stats}</div>
      <div className="chart-box">
        <EChart
          points={metricSeries(list, cur.k)}
          unit={cur.unit || undefined}
          name={cur.label}
          height={typeof window !== 'undefined' && window.innerWidth < 700 ? 210 : 240}
          emptyText="这项还没有可画的数据"
        />
      </div>
      <p className="hint" style={{ marginTop: 10 }}>体脂秤指标受水分、进食影响大，只做同一个人前后对比，不设固定参考区间。同一天称了多次只画当天最后一次，其余仍在下方明细里。数据缺项可留空，不影响体重本身的计算。</p>
    </section>
  );
}
