/* ======================= 渲染：日常健康（027 §6） ======================= */
const BODY_COLORS = { chest: 'var(--pine-500)', waist: 'var(--st-abnormal-fg)', hip: 'var(--st-due-dot)' };
const BODY_CHART_COLORS = () => {
  const th = getChartTheme();
  return { chest: th.pine, waist: th.warn, hip: th.target };
};

function bodySeries(k) {
  return bodyList().filter(b => Number.isFinite(b[k])).map(b => ({ date: b.date, value: b[k] }));
}

/* 三线共用一条 y 轴：三围数值本来就在同一量级，分轴反而不好比 */
function paintBodyChart(host, recs) {
  if (!host) return;
  const bc = BODY_CHART_COLORS();
  const series = BODY_FIELDS.map(f => ({
    name: f.label, color: bc[f.k],
    points: recs.filter(r => Number.isFinite(r[f.k])).map(r => ({ date: r.date, value: r[f.k] }))
  })).filter(s => s.points.length);
  if (!series.length) { host.innerHTML = ''; return; }
  // 只有一天的数据画不出趋势，画了也是三个孤零零的点，不如直说还缺一次
  const days = [...new Set(series.flatMap(s => s.points.map(p => p.date)))];
  if (days.length < 2) {
    host.style.height = '';
    host.style.minHeight = '0';
    host.innerHTML = `<div class="empty" style="padding:24px 12px;color:var(--ink-4);text-align:center">围度目前只有 ${esc(days[0])} 一次记录。再量一次，才看得出围度有没有跟着体重动。</div>`;
    return;
  }
  echartsChart(host, {
    series,
    unit: 'cm',
    gapDays: 30,
    height: window.innerWidth < 700 ? 220 : 270
  });
}

function bodyCardHTML() {
  const list = bodyList();
  const legend = `<div class="body-legend">${[['胸围', 'chest'], ['腰围', 'waist'], ['臀围', 'hip']]
    .map(([l, k]) => `<span><i class="bl-dot" style="background:${BODY_COLORS[k]}"></i>${l}</span>`).join('')}</div>`;

  const sum = BODY_FIELDS.map(f => {
    const pts = bodySeries(f.k);
    const cur = pts.at(-1), prev = pts.at(-2);
    const d = cur && prev ? cur.value - prev.value : null;
    const sub = !cur ? '还没记录'
      : d === null ? `${cur.date}　首次记录`
        : `${cur.date}　较上次 ${d > 0 ? '+' : ''}${d.toFixed(1)} cm`;
    return `<div class="bs-item">
      <span class="bs-k">${f.label}</span>
      <span class="bs-v">${cur ? num(cur.value) : '—'}<small>cm</small></span>
      <span class="bs-d ${cur ? '' : 'none'}">${sub}</span>
    </div>`;
  }).join('');

  if (!list.length) {
    return `<section class="card">
      <div class="bs-head">
        <h2>身体围度</h2>
        <button class="btn btn-ghost" data-act="body-add">${I.plus}记录围度</button>
      </div>
      <div class="body-empty">还没有围度记录。量一次胸、腰、臀，才能看出腰围是不是跟着体重一起动。</div>
    </section>`;
  }

  const rows = list.slice().reverse().map(b => {
    const w = weightOf(b.date);
    return `<tr>
      <td class="date" data-label="日期">${esc(b.date)}</td>
      <td class="ref" data-label="胸围" style="text-align:left">${Number.isFinite(b.chest) ? num(b.chest) : '—'}</td>
      <td class="ref" data-label="腰围" style="text-align:left">${Number.isFinite(b.waist) ? num(b.waist) : '—'}</td>
      <td class="ref" data-label="臀围" style="text-align:left">${Number.isFinite(b.hip) ? num(b.hip) : '—'}</td>
      <td class="ref" data-label="同日体重" style="text-align:left">${w ? kg1(w.kg) + ' kg' : '—'}</td>
      <td data-label="备注" style="color:var(--ink-4);font-size:12px">${esc(b.note || '—')}</td>
      <td class="act"><button data-act="body-edit" data-id="${esc(b.id)}">编辑</button><button class="danger" data-act="body-del" data-id="${esc(b.id)}">删除</button></td>
    </tr>`;
  }).join('');

  return `<section class="card">
    <div class="bs-head">
      <h2>身体围度</h2>
      <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
        ${legend}
        <button class="btn btn-ghost" data-act="body-add">${I.plus}记录围度</button>
      </div>
    </div>
    <div class="body-sum">${sum}</div>
    <div class="chart-box" id="bodyChart"></div>
    <div class="table-wrap" style="margin-top:6px">
      <table class="data b-table">
        <thead><tr><th>日期</th><th>胸围</th><th>腰围</th><th>臀围</th><th>同日体重</th><th>备注</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <p class="hint" style="margin-top:12px">围度没有统一参考区间，这里只做同一个人前后对比。腰围按肚脐水平一周、呼气末量；同一位置同一时间量，数值才有可比性。</p>
  </section>`;
}

/* ---------- 身体成分（体脂秤指标）：录入表单 / 展示卡片 ---------- */
function weightMetricInputsHTML(w) {
  return WEIGHT_METRICS.map(m => {
    const v = w && Number.isFinite(w[m.k]) ? w[m.k] : '';
    return `<div class="field"><label>${m.label}${m.unit ? ` <small style="color:var(--ink-4);font-weight:400">${m.unit}</small>` : ''}</label>
      <input type="number" step="${m.step}" name="${m.k}" value="${v}" placeholder="可空" min="0" inputmode="decimal"></div>`;
  }).join('');
}

/* 从表单读取 6 项身体成分：空值 / 非正数 → null，保持「可空」语义 */
function readWeightMetrics(fd) {
  const out = {};
  WEIGHT_METRICS.forEach(m => {
    const raw = fd.get(m.k);
    if (raw === null || raw === undefined || String(raw).trim() === '') { out[m.k] = null; return; }
    const n = Number(raw);
    out[m.k] = Number.isFinite(n) && n > 0 ? n : null;
  });
  return out;
}

function compCardHTML() {
  const stats = WEIGHT_METRICS.map(m => {
    const rec = latestMetricRecord(m.k);
    const withVal = weightList().filter(w => weightMetricVal(w, m.k) !== null);
    const prev = withVal.slice(-2)[0];
    const cur = rec ? weightMetricVal(rec, m.k) : null;
    const d = rec && prev && prev.id !== rec.id ? cur - weightMetricVal(prev, m.k) : null;
    const sub = !rec ? '还没录入'
      : d === null ? `${rec.date}`
        : `${rec.date}　较上次 ${d > 0 ? '+' : ''}${d.toFixed(m.dec)}`;
    return `<div class="bs-item">
      <span class="bs-k">${m.label}</span>
      <span class="bs-v">${rec ? num(cur, m.dec) : '—'}${m.unit ? `<small>${m.unit}</small>` : ''}</span>
      <span class="bs-d ${rec ? '' : 'none'}">${sub}</span>
    </div>`;
  }).join('');

  const series = WEIGHT_METRICS.filter(m => weightMetricSeries(m.k).length);
  if (!series.length) {
    return `<section class="card">
      <div class="bs-head"><h2>身体成分（体脂秤）</h2><span class="link">未录入</span></div>
      <div class="body-empty">还没有体脂秤数据。新增或编辑体重记录时可补录体脂率、肌肉量、BMI、内脏脂肪、基础代谢、骨量，指标会自动出现在这里做趋势对比。</div>
    </section>`;
  }
  if (!series.some(m => m.k === ui.compMetric)) ui.compMetric = series[0].k;
  const tabs = series.map(m => `<button class="filter-chip ${ui.compMetric === m.k ? 'on' : ''}" data-act="comp-metric" data-k="${m.k}">${m.label}</button>`).join('');

  return `<section class="card">
    <div class="bs-head">
      <h2>身体成分（体脂秤）</h2>
      <div class="filter-row" style="margin:0">${tabs}</div>
    </div>
    <div class="body-sum">${stats}</div>
    <div class="chart-box" id="compChart"></div>
    <p class="hint" style="margin-top:10px">体脂秤指标受水分、进食影响大，只做同一个人前后对比，不设固定参考区间。<b style="font-weight:600">线断开的地方是那段时间没有记录，不是数值没变</b>；同一天称了多次只画当天最后一次，其余仍在下方明细里。数据缺项可留空，不影响体重本身的计算。</p>
  </section>`;
}

function paintCompChart() {
  const host = $('#compChart');
  if (!host) return;
  const m = WEIGHT_METRICS.find(x => x.k === ui.compMetric);
  if (!m) return;
  const pts = weightMetricSeries(m.k);
  if (!pts.length) { host.innerHTML = ''; return; }
  echartsChart(host, {
    series: [{ name: m.label, points: pts }],
    unit: m.unit || undefined,
    gapDays: 10,
    onePerDay: true,
    height: window.innerWidth < 700 ? 210 : 240
  });
}

/* ---------- 日常健康外层 4 段与 body 段内层 3 项（027 §2.4 & §6.1） ---------- */
const DAILY_SEGS = [
  { k: 'body', label: '体重与饮食' },
  { k: 'vitals', label: '血压等体征' },
  { k: 'symptoms', label: '症状' },
  { k: 'sleep', label: '睡眠' }
];
const DAILY_BODY_TABS = [
  { k: 'weight', label: '体重' },
  { k: 'diet', label: '饮食' },
  { k: 'review', label: '复盘' }
];
const LS_DAILY_SEG = 'personal-health-daily-seg-v1';
const LS_DAILY_BODYTAB = 'personal-health-daily-bodytab-v1';

function currentDailySeg() {
  const qs = new URLSearchParams((location.hash || '').split('?')[1] || '');
  const fromUrl = qs.get('seg');
  if (DAILY_SEGS.some(s => s.k === fromUrl)) return fromUrl;
  try {
    const saved = localStorage.getItem(LS_DAILY_SEG);
    if (DAILY_SEGS.some(s => s.k === saved)) return saved;
  } catch (e) {}
  return 'body';
}
function currentBodyTab() {
  const qs = new URLSearchParams((location.hash || '').split('?')[1] || '');
  const fromUrl = qs.get('tab');
  if (DAILY_BODY_TABS.some(t => t.k === fromUrl)) return fromUrl;
  try {
    const saved = localStorage.getItem(LS_DAILY_BODYTAB);
    if (DAILY_BODY_TABS.some(t => t.k === saved)) return saved;
  } catch (e) {}
  return 'weight';
}
function setDailySeg(seg) {
  if (!DAILY_SEGS.some(s => s.k === seg)) return;
  try { localStorage.setItem(LS_DAILY_SEG, seg); } catch (e) {}
  const qs = new URLSearchParams((location.hash || '').split('?')[1] || '');
  qs.set('seg', seg);
  if (seg !== 'body') qs.delete('tab');
  try { history.replaceState(null, '', '#/daily?' + qs); } catch (e) { location.hash = '#/daily?' + qs; return; }
  route();
}
function setBodyTab(tab) {
  if (!DAILY_BODY_TABS.some(t => t.k === tab)) return;
  try { localStorage.setItem(LS_DAILY_BODYTAB, tab); } catch (e) {}
  const qs = new URLSearchParams((location.hash || '').split('?')[1] || '');
  qs.set('seg', 'body');
  qs.set('tab', tab);
  try { history.replaceState(null, '', '#/daily?' + qs); } catch (e) { location.hash = '#/daily?' + qs; return; }
  route();
}
function dailySegBarHTML(active) {
  return `<div class="daily-seg" role="tablist" aria-label="日常健康分段">${DAILY_SEGS.map(s =>
    `<button role="tab" aria-selected="${s.k === active ? 'true' : 'false'}" class="daily-seg-btn${s.k === active ? ' is-on' : ''}" data-act="daily-seg" data-seg="${s.k}">${esc(s.label)}</button>`
  ).join('')}</div>`;
}
function bodyTabChipsHTML(active) {
  return `<div class="filter-row" role="tablist" aria-label="体重与饮食子项">${DAILY_BODY_TABS.map(t =>
    `<button role="tab" aria-selected="${t.k === active ? 'true' : 'false'}" class="filter-chip${t.k === active ? ' on' : ''}" data-act="daily-bodytab" data-tab="${t.k}">${esc(t.label)}</button>`
  ).join('')}</div>`;
}

/* 每日记录 + 提醒 + 执行趋势（body / diet 段） */
function slImDietHTML() {
  const days = dietDaysSorted();
  const weeks = dietWeeksSorted();
  const remind = dietReminders(days, weeks);
  const remindCard = remind.length ? `
    <section class="card" style="border-left:3px solid var(--st-due-dot)">
      <div class="card-head"><h2>提醒</h2><span class="link">${I.info || ''}</span></div>
      <ul style="margin:0;padding-left:18px;color:var(--ink-3);font-size:13px;line-height:1.85">
        ${remind.map(m => `<li>${esc(m)}</li>`).join('')}
      </ul>
    </section>` : '';

  const wPts = dietTrendPoints('morningWeight');
  const kPts = dietTrendPoints('kcalCenter');
  const trendCard = (wPts.length || kPts.length) ? `
    <section class="card">
      <div class="card-head"><h2>执行趋势</h2><span class="link">${days.length} 天 · ${weeks.length} 周</span></div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px">
        ${wPts.length ? `<div><div class="chart-title"><h2 style="font-size:13px">晨重（kg）</h2><p>仅统计填了晨重的天；缺测不补</p></div><div class="chart-box" id="dietWeightChart" style="min-height:200px"></div></div>` : ''}
        ${kPts.length ? `<div><div class="chart-title"><h2 style="font-size:13px">每日摄入中心值（kcal）</h2><p>仅统计估算了摄入的天；数值为估算</p></div><div class="chart-box" id="dietKcalChart" style="min-height:200px"></div></div>` : ''}
      </div>
    </section>` : '';

  const dayRows = days.map(d => {
    const comp = d.completeness ? `<span class="chip chip-sm">${esc(d.completeness)}</span>` : '<span style="color:var(--ink-4)">—</span>';
    const kcal = Number.isFinite(d.kcalCenter)
      ? `${num(d.kcalCenter, 0)}${(Number.isFinite(d.kcalLow) && Number.isFinite(d.kcalHigh)) ? ` <small style="color:var(--ink-4)">(${num(d.kcalLow, 0)}–${num(d.kcalHigh, 0)})</small>` : ''}`
      : '—';
    const ank = [d.ankle, d.summary].filter(Boolean).join('；') || '—';
    return `<tr>
      <td class="date" data-label="日期">${esc(d.date)}</td>
      <td class="num" data-label="晨重">${Number.isFinite(d.morningWeight) ? num(d.morningWeight, 1) + '<span style="color:var(--ink-4);font-size:12px"> kg</span>' : '—'}</td>
      <td class="num" data-label="摄入中心">${kcal}</td>
      <td data-label="完整度">${comp}</td>
      <td data-label="活动 / 小结" style="color:var(--ink-3)">${esc(ank)}</td>
      <td class="act"><button data-act="diet-day-edit" data-id="${esc(d.id)}">编辑</button><button class="danger" data-act="diet-day-del" data-id="${esc(d.id)}">删除</button></td>
    </tr>`;
  }).join('');
  const dayCard = `
    <section class="card">
      <div class="card-head"><h2>每日记录</h2><span class="link">${days.length} 条</span></div>
      ${!days.length ? `<div class="empty" style="display:flex;flex-direction:column;gap:12px;align-items:flex-start;padding:18px 6px">
          <p style="margin:0;color:var(--ink-4)">还没有每日记录。每天花一分钟记：晨重、三餐与饮料份量、当天摄入估算和「完整度」。空白一律表示「未记录」，不等于没吃；没吃请写「未吃」。</p>
          <button class="btn btn-ghost" data-act="diet-day-add">${I.plus}记录今天</button>
        </div>`
        : `<div class="table-wrap"><table class="data"><thead><tr><th>日期</th><th>晨重</th><th>摄入中心（范围）</th><th>完整度</th><th>活动 / 踝 / 小结</th><th></th></tr></thead><tbody>${dayRows}</tbody></table></div>
           <p class="hint" style="margin-top:12px">「未记录」与「未吃」分开；运动热量不从摄入扣除。数据用于个人整理，不能替代医生解读。</p>`}
    </section>`;

  return { html: `${remindCard}${trendCard}${dayCard}`, wPts, kPts };
}

/* 每周复盘表（body / review 段） */
function slImWeekHTML() {
  const weeks = dietWeeksSorted();
  const weekRows = weeks.map(w => {
    const span = [w.weekStart, w.weekEnd].filter(Boolean).join(' → ') || '—';
    const wa = Number.isFinite(w.weightAvg) ? num(w.weightAvg, 1) + ' kg' : '—';
    const kcal = Number.isFinite(w.kcalCenter) ? num(w.kcalCenter, 0) + ' kcal' : '—';
    const cd = Number.isFinite(w.completeDays) ? num(w.completeDays, 0) + ' 天' : '—';
    return `<tr>
      <td class="date" data-label="周起止">${esc(span)}${w.reviewDate ? `<small style="color:var(--ink-4);display:block">复盘 ${esc(w.reviewDate)}</small>` : ''}</td>
      <td class="num" data-label="晨重均值">${wa}</td>
      <td class="num" data-label="完整天数">${cd}</td>
      <td class="num" data-label="平均摄入">${kcal}</td>
      <td data-label="下周重点" style="color:var(--ink-3)">${esc(w.nextFocus || w.observeDiff || '—')}</td>
      <td class="act"><button data-act="diet-week-edit" data-id="${esc(w.id)}">编辑</button><button class="danger" data-act="diet-week-del" data-id="${esc(w.id)}">删除</button></td>
    </tr>`;
  }).join('');
  return `
    <section class="card">
      <div class="card-head"><h2>每周复盘</h2><span class="link">${weeks.length} 周</span></div>
      ${!weeks.length ? `<div class="empty" style="display:flex;flex-direction:column;gap:12px;align-items:flex-start;padding:18px 6px">
          <p style="margin:0;color:var(--ink-4)">还没有每周复盘。每 7 天填一次：晨重均值、完整饮食天数、平均摄入与身体反应，以及下周只改进的一件事。</p>
          <button class="btn btn-ghost" data-act="diet-week-add">写第一份周复盘</button>
        </div>`
        : `<div class="table-wrap"><table class="data"><thead><tr><th>周起止</th><th>晨重均值</th><th>完整饮食天数</th><th>平均摄入中心</th><th>下周重点</th><th></th></tr></thead><tbody>${weekRows}</tbody></table></div>`}
    </section>`;
}

function weightTagLabel(tag) {
  if (tag === 'morning') return '晨重';
  if (tag === 'device') return '设备';
  if (tag === 'reported') return '自报';
  if (tag === 'other') return '其他时段';
  return '未标注';
}

/* 「体重」段（body / weight）：最近一条摘要 → 趋势图 → 围度/体成分 → 记录明细 → 折叠说明 */
function slImWeightHTML() {
  const list = weightList();
  const cur = list.at(-1);
  const prev = list.length >= 2 ? list.at(-2) : null;
  const diff = (cur && prev) ? cur.kg - prev.kg : null;
  const pg = paginate(list.slice().reverse(), 'weight');

  const summaryCard = cur
    ? `<section class="card daily-latest">
        <span class="dl-label">最近记录</span>
        <span class="dl-main">${esc(cur.date)} · <b>${kg1(cur.kg)} kg</b>${diff !== null ? ` · 比上次 ${diff > 0 ? '+' : ''}${diff.toFixed(1)} kg` : ''}</span>
        <span class="chip ${cur.tag === 'morning' ? 'green' : 'mute'} chip-sm">${weightTagLabel(cur.tag)}</span>
      </section>`
    : `<section class="card daily-latest"><span class="dl-main" style="color:var(--ink-4)">还没有体重记录。</span><button class="btn btn-ghost" data-act="weight-add">${I.plus}记录体重</button></section>`;

  const chartCard = list.length ? `
    <section class="card chart-card">
      <div class="chart-head">
        <div class="chart-title"><h2>体重趋势</h2><p>共 ${list.length} 条记录 / ${new Set(list.map(w => w.date)).size} 天　·　线断开处为没有称重的时段</p></div>
      </div>
      <div class="chart-box" id="weightChart"></div>
    </section>` : `<section class="card">${emptyGuide({
      icon: 'pulse',
      title: '记下第一次体重后，这里会显示体重趋势。',
      actions: `<button class="btn btn-ghost" data-act="weight-add">${I.plus}记录体重</button>`
    })}</section>`;

  const rulesHTML = `
    <ul style="margin:0;padding-left:18px;color:var(--ink-3);font-size:13px;line-height:1.85">
      ${((ARCHIVE.weight && ARCHIVE.weight.rules) || []).map(r => `<li>${esc(r)}</li>`).join('')}
      <li>体重记录与饮食页的「每日晨重」各自独立，不自动合并覆盖。</li>
      <li>数据用于个人整理，不能替代医生解读。</li>
    </ul>`;

  return `
    ${summaryCard}
    ${chartCard}
    ${bodyCardHTML()}
    ${compCardHTML()}
    ${list.length ? detailFold('weight', '记录明细', list.length, `
      ${(() => {
        const kgs = list.map(w => w.kg).filter(Number.isFinite);
        const dates = list.map(w => w.date).filter(Boolean).sort();
        return statsBar([
          kgs.length ? { label: '最低', value: kg1(Math.min(...kgs)) + ' kg' } : null,
          kgs.length ? { label: '最高', value: kg1(Math.max(...kgs)) + ' kg' } : null,
          kgs.length ? { label: '均值', value: kg1(avg(kgs)) + ' kg', sub: `${kgs.length} 次` } : null,
          dates.length ? { label: '记录区间', value: esc(dates[0] + ' ~ ' + dates[dates.length - 1]), sub: `${dates.length} 天` } : null
        ]);
      })()}
      <div class="table-wrap">
        <table class="data w-table">
          <thead><tr><th>日期</th><th>体重</th><th>条件</th><th>腰围</th><th>身体成分</th><th>备注</th><th></th></tr></thead>
          <tbody>
            ${pg.rows.map(w => `<tr>
              <td class="date" data-label="日期">${esc(w.date)}</td>
              <td class="num" data-label="体重">${kg1(w.kg)}<span style="color:var(--ink-4);font-size:12px;font-weight:400"> kg</span></td>
              <td data-label="条件"><span class="chip ${w.tag === 'morning' ? 'green' : 'mute'} chip-sm">${weightTagLabel(w.tag)}</span></td>
              <td class="ref" data-label="腰围" style="text-align:left">${(() => { const b = bodyOf(w.date); return b && Number.isFinite(b.waist) ? num(b.waist) + ' cm' : '—'; })()}</td>
              <td data-label="身体成分" style="color:var(--ink-4);font-size:12px">${(() => { const parts = WEIGHT_METRICS.filter(m => weightMetricVal(w, m.k) !== null).map(m => `${m.label} ${num(weightMetricVal(w, m.k), m.dec)}${m.unit || ''}`); return parts.length ? parts.join('　') : '—'; })()}</td>
              <td data-label="备注" style="color:var(--ink-4);font-size:12px">${esc(w.note || '—')}</td>
              <td class="act"><button data-act="weight-edit" data-id="${esc(w.id)}">编辑</button><button class="danger" data-act="weight-del" data-id="${esc(w.id)}">删除</button></td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
      ${pagerHTML('weight', pg)}
    `) : ''}
    <section class="card">${detailFold('weight-rules', '称重与记录说明', rulesHTML)}</section>`;
}

/* ======================= 日常健康主渲染（027 §6） ======================= */
function renderDaily() {
  const seg = currentDailySeg();
  const bodyTab = seg === 'body' ? currentBodyTab() : null;

  const actionsBySeg = {
    body: bodyTab === 'diet'
      ? `<button class="btn btn-ghost" data-act="diet-week-add">写周复盘</button><button class="btn btn-primary" data-act="diet-day-add">${I.plus}记录今天</button>`
      : bodyTab === 'review'
        ? `<button class="btn btn-primary" data-act="diet-week-add">${I.plus}写周复盘</button>`
        : `<button class="btn btn-primary" data-act="weight-add">${I.plus}记录体重</button>`,
    vitals: `<button class="btn btn-primary" data-act="vital-add">${I.plus}记录体征</button>`,
    symptoms: `<button class="btn btn-primary" data-act="symptom-add">${I.plus}记录症状</button>`,
    sleep: `<button class="btn btn-primary" data-act="sleep-import">${I.upload}导入设备数据</button>`
  };

  setHead('', '日常健康',
    '体重与饮食、血压等体征、症状和睡眠的日常记录',
    actionsBySeg[seg] || '', false);

  let bodyHTML = '';
  let postMount = null;

  if (seg === 'body') {
    const innerChips = bodyTabChipsHTML(bodyTab);
    if (bodyTab === 'diet') {
      const r = slImDietHTML();
      bodyHTML = innerChips + r.html;
      postMount = () => {
        if (r.wPts.length) { const h = $('#dietWeightChart'); if (h) echartsChart(h, { series: [{ name: '晨重', points: r.wPts }], unit: 'kg', height: 200 }); }
        if (r.kPts.length) { const h = $('#dietKcalChart'); if (h) echartsChart(h, { series: [{ name: '摄入', points: r.kPts }], unit: 'kcal', height: 200 }); }
      };
    } else if (bodyTab === 'review') {
      bodyHTML = innerChips + slImWeekHTML();
    } else {
      bodyHTML = innerChips + slImWeightHTML();
      postMount = () => {
        const list = weightList();
        const wc = $('#weightChart');
        if (wc && list.length) {
          echartsChart(wc, {
            series: [{ name: '体重', points: list.map(w => ({ date: w.date, value: w.kg })) }],
            unit: 'kg',
            gapDays: 10,
            onePerDay: true,
            height: window.innerWidth < 700 ? 220 : 260
          });
        }
        const bc = $('#bodyChart');
        if (bc) paintBodyChart(bc, bodyList());
        paintCompChart();
      };
    }
  } else if (seg === 'vitals') {
    const r = buildVitalsSeg();
    bodyHTML = r.html;
    postMount = r.mount;
  } else if (seg === 'symptoms') {
    bodyHTML = buildSymptomsSeg();
  } else {
    const r = buildSleepSeg();
    bodyHTML = r.html;
    postMount = r.mount;
  }

  $('#view').innerHTML = `<div class="stack">${dailySegBarHTML(seg)}${bodyHTML}</div>`;
  if (postMount) postMount();
}

/* 兼容旧回调入口：增删改后统一刷新当前日常健康分段 */
function renderWeight() { return renderDaily(); }
function renderVitals() { return renderDaily(); }
function renderSleep() { return renderDaily(); }
function renderSymptoms() { return renderDaily(); }
function renderDiet() { return renderDaily(); }

/* ======================= 分段：血压等体征 ======================= */
/* 单条记录把异常项标红（↑偏高 / ↓偏低），正常保持本色；参考区间见 VITAL_RANGES。 */
function vitalFlagText(k, v, rec) {
  const f = vitalFlag(k, v, rec);
  return f === 'H' ? '偏高' : f === 'L' ? '偏低' : f === 'N' ? '正常' : '';
}

function buildVitalsSeg() {
  const list = vitalsSorted();
  const noteHTML = `<p class="hint" style="margin:0">参考区间（成人静息，仅供观察）：血压 90–139 / 60–89 mmHg、心率 60–100 次/分、体温 36.0–37.3 ℃、血氧 95–100 %、空腹血糖 3.9–6.1 mmol/L。数据用于个人整理，不能替代医生解读。</p>`;

  if (!list.length) {
    return {
      html: `
        <section class="card">${emptyGuide({
          icon: 'pulse',
          title: '还没有体征记录',
          desc: '一次测了哪几项就填哪几项。记录后可查看趋势，超出一般参考范围的数值会标示。',
          actions: `<button class="btn btn-ghost" data-act="vital-add">${I.plus}记录体征</button>`
        })}</section>
        <section class="card">${detailFold('vitals-note', '参考区间与说明（仅供观察）', noteHTML)}</section>`,
      mount: null
    };
  }

  // 当前选择的指标没有数据，就自动切到第一个有数据的指标
  if (!vitals.some(v => Number.isFinite(v[ui.vitalMetric]))) {
    const first = VITAL_METRICS.find(m => vitals.some(v => Number.isFinite(v[m.k])));
    if (first) ui.vitalMetric = first.k;
  }
  const metric = VITAL_METRICS.find(m => m.k === ui.vitalMetric) || VITAL_METRICS[0];

  const metricTile = (k) => {
    const m = VITAL_METRICS.find(x => x.k === k);
    const rec = latestVitalOf(k);
    if (!rec) {
      return `<div class="vital-tile is-empty">
        <div class="vt-k">${m.label}</div>
        <div class="vt-v">—</div>
        <div class="vt-s">未记录</div></div>`;
    }
    const v = rec[k];
    const f = vitalFlag(k, v, rec);
    const bad = f === 'H' || f === 'L';
    return `<div class="vital-tile">
      <div class="vt-k">${m.label}</div>
      <div class="vt-v${bad ? ' is-bad' : ''}">${num(v, m.dec)}<small> ${m.unit}</small></div>
      <div class="vt-s${bad ? ' is-bad' : ''}">${esc(rec.date)}${bad ? ' · ' + vitalFlagText(k, v, rec) : ''}</div>
    </div>`;
  };

  // 血压单独一卡：高压/低压同一条记录里成对显示
  const bpRec = (() => {
    const rows = vitalsSorted().filter(v => Number.isFinite(v.systolic) || Number.isFinite(v.diastolic));
    return rows.length ? rows[rows.length - 1] : null;
  })();
  const bpBad = bpRec && (
    ['H', 'L'].includes(vitalFlag('systolic', bpRec.systolic, bpRec)) ||
    ['H', 'L'].includes(vitalFlag('diastolic', bpRec.diastolic, bpRec)));
  const bpTile = bpRec ? `<div class="vital-tile">
      <div class="vt-k">血压</div>
      <div class="vt-v${bpBad ? ' is-bad' : ''}">${Number.isFinite(bpRec.systolic) ? bpRec.systolic : '—'}/${Number.isFinite(bpRec.diastolic) ? bpRec.diastolic : '—'}<small> mmHg</small></div>
      <div class="vt-s${bpBad ? ' is-bad' : ''}">${esc(bpRec.date)}${bpBad ? ' · 超出参考' : ''}</div>
    </div>` : `<div class="vital-tile is-empty">
      <div class="vt-k">血压</div>
      <div class="vt-v">—</div>
      <div class="vt-s">未记录</div></div>`;

  const rows = list.slice().reverse().map(v => {
    const cell = (k, label) => {
      const m = VITAL_METRICS.find(x => x.k === k);
      const val = v[k];
      if (!Number.isFinite(val)) return `<td class="num" data-label="${label}" style="color:var(--ink-4)">—</td>`;
      const f = vitalFlag(k, val, v);
      const bad = f === 'H' || f === 'L';
      const arrow = f === 'H' ? '↑' : f === 'L' ? '↓' : '';
      return `<td class="num" data-label="${label}" style="color:${bad ? 'var(--st-abnormal-fg)' : 'inherit'};font-weight:${bad ? 600 : 400}">${num(val, m.dec)}${arrow ? ` <span style="font-size:11px">${arrow}</span>` : ''}</td>`;
    };
    const bp = (Number.isFinite(v.systolic) || Number.isFinite(v.diastolic))
      ? `${Number.isFinite(v.systolic) ? v.systolic : '—'}/${Number.isFinite(v.diastolic) ? v.diastolic : '—'}`
      : '—';
    const bpRowBad = ['H', 'L'].includes(vitalFlag('systolic', v.systolic, v)) || ['H', 'L'].includes(vitalFlag('diastolic', v.diastolic, v));
    const glucoseTagTxt = Number.isFinite(v.glucose) ? (GLUCOSE_TAGS.find(t => t[0] === v.glucoseTag) || ['', ''])[1] : '';
    return `<tr>
      <td class="date" data-label="日期">${esc(v.date)}</td>
      <td class="num" data-label="血压" style="color:${bpRowBad ? 'var(--st-abnormal-fg)' : 'inherit'};font-weight:${bpRowBad ? 600 : 400}">${bp}</td>
      ${cell('pulse', '心率')}
      ${cell('temperature', '体温')}
      ${cell('spo2', '血氧')}
      <td class="num" data-label="血糖" style="color:${['H', 'L'].includes(vitalFlag('glucose', v.glucose, v)) ? 'var(--st-abnormal-fg)' : 'inherit'}">${Number.isFinite(v.glucose) ? num(v.glucose, 1) + (glucoseTagTxt ? `<span style="font-size:11px;color:var(--ink-4)"> ${glucoseTagTxt}</span>` : '') : '<span style="color:var(--ink-4)">—</span>'}</td>
      <td data-label="备注" style="color:var(--ink-4);font-size:12px">${esc(v.note || '—')}</td>
      <td class="act"><button data-act="vital-edit" data-id="${esc(v.id)}">编辑</button><button class="danger" data-act="vital-del" data-id="${esc(v.id)}">删除</button></td>
    </tr>`;
  }).join('');

  const html = `
    <section class="card">
      <div class="card-head"><h2>最近一次</h2><span class="link">按最近记录</span></div>
      <div class="vital-grid">
        ${bpTile}
        ${metricTile('pulse')}
        ${metricTile('temperature')}
        ${metricTile('spo2')}
        ${metricTile('glucose')}
      </div>
    </section>

    <section class="card chart-card">
      <div class="chart-head">
        <div class="chart-title"><h2>${metric.label}趋势</h2><p>共 ${vitalPoints(metric.k).length} 条记录　·　底色为一般参考区间（仅供观察）</p></div>
        <div class="chart-tools"><label class="select"><select id="vitalMetricSelect" aria-label="选择体征指标">${VITAL_METRICS.map(m => `<option value="${m.k}" ${m.k === ui.vitalMetric ? 'selected' : ''}>${m.label}</option>`).join('')}</select></label></div>
      </div>
      <div class="chart-box" id="vitalsChart"></div>
    </section>

    ${detailFold('vitals', '记录明细', list.length, `
      <div class="table-wrap">
        <table class="data">
          <thead><tr><th>日期</th><th>血压</th><th>心率</th><th>体温</th><th>血氧</th><th>血糖</th><th>备注</th><th></th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `)}

    <section class="card">${detailFold('vitals-note', '参考区间与说明（仅供观察）', noteHTML)}</section>`;

  const mount = () => {
    const sel = $('#vitalMetricSelect');
    if (sel) sel.addEventListener('change', () => { ui.vitalMetric = sel.value; renderDaily(); });
    const host = $('#vitalsChart');
    if (host) {
      const pts = vitalPoints(metric.k);
      if (!pts.length) {
        host.innerHTML = '<div class="empty">这项还没有记录</div>';
      } else {
        let low = null, high = null;
        if (metric.k === 'glucose') {
          const lastRec = pts[pts.length - 1].rec;
          [low, high] = vitalRange('glucose', lastRec);
        } else {
          [low, high] = vitalRange(metric.k);
        }
        echartsChart(host, {
          series: [{ name: metric.label, points: pts.map(p => ({ date: p.date, value: p.value })) }],
          low, high, unit: metric.unit,
          height: window.innerWidth < 700 ? 220 : 260
        });
      }
    }
  };
  return { html, mount };
}

/* ======================= 分段：睡眠 ======================= */
function sleepMetricPoints() {
  return sleepLogs.filter(s => Number.isFinite(s.hours))
    .slice().sort((a, b) => a.date.localeCompare(b.date))
    .map(s => ({ date: s.date, value: Math.round(s.hours * 10) / 10 }));
}
function buildSleepSeg() {
  const list = sleepLogsSorted();
  const noteHTML = `<p class="hint" style="margin:0">支持小米运动健康导出的睡眠汇总 CSV（*_hlth_center_aggregated_fitness_data.csv）。数据仅在本机解析，7–9 小时为成人一般参考区间，仅供参考，不能替代医生解读。</p>`;

  if (!list.length) {
    return {
      html: `
        <section class="card">${emptyGuide({
          icon: 'clock',
          title: '还没有睡眠记录',
          desc: '还没有睡眠记录。可以用设备导入，也可以手动补一次。',
          actions: `<button class="btn btn-ghost" data-act="go" data-to="me?sec=device">${I.upload}导入设备数据</button>`
        })}</section>
        <section class="card">${detailFold('sleep-note', '睡眠记录说明', noteHTML)}</section>`,
      mount: null
    };
  }

  const withH = list.filter(s => Number.isFinite(s.hours));
  const avg7 = (() => {
    const cut = Date.now() - 7 * 864e5;
    const r = withH.filter(s => Date.parse(s.date + 'T00:00:00') >= cut);
    return r.length ? { n: r.length, h: avg(r.map(s => s.hours)) } : { n: 0, h: null };
  })();
  const last = withH[0];
  const lastScore = last && Number.isFinite(last.score) ? last.score : null;

  const pgSleep = paginate(list, 'sleep');
  const rows = pgSleep.rows.map(s => `<tr>
      <td class="date" data-label="日期">${esc(s.date)}</td>
      <td class="num" data-label="睡眠时长">${Number.isFinite(s.hours) ? num(s.hours, 1) + '<span style="color:var(--ink-4);font-size:12px"> h</span>' : '<span style="color:var(--ink-4)">—</span>'}</td>
      <td class="ref" data-label="折算" style="text-align:left">${Number.isFinite(s.minutes) ? Math.round(s.minutes) + ' 分钟' : '—'}</td>
      <td class="num" data-label="评分">${Number.isFinite(s.score) ? s.score : '<span style="color:var(--ink-4)">—</span>'}</td>
      <td data-label="入睡/起床" style="color:var(--ink-4);font-size:12px">${esc([s.bedtime, s.wake].filter(Boolean).join(' → ') || '—')}</td>
      <td data-label="来源" style="color:var(--ink-4);font-size:12px">${esc(s.note || (s.source === 'mi-band' ? '小米手环' : '—'))}</td>
      <td class="act"><button class="danger" data-act="sleep-del" data-id="${esc(s.id)}">删除</button></td>
    </tr>`).join('');

  const sleepStats = (() => {
    const hs = list.map(s => s.hours).filter(Number.isFinite);
    const dates = list.map(s => s.date).filter(Boolean).sort();
    return statsBar([
      hs.length ? { label: '最短', value: num(Math.min(...hs), 1) + ' h' } : null,
      hs.length ? { label: '最长', value: num(Math.max(...hs), 1) + ' h' } : null,
      hs.length ? { label: '均值', value: num(avg(hs), 1) + ' h', sub: `${hs.length} 晚` } : null,
      dates.length ? { label: '记录区间', value: esc(dates[0] + ' ~ ' + dates[dates.length - 1]), sub: `${dates.length} 天` } : null
    ]);
  })();

  const tiles = `
    <div class="vital-grid">
      <div class="vital-tile">
        <div class="vt-k">最近一晚</div>
        <div class="vt-v">${last ? num(last.hours, 1) : '—'}<small> h</small></div>
        <div class="vt-s">${last ? esc(last.date) : '未记录'}</div>
      </div>
      <div class="vital-tile">
        <div class="vt-k">近 7 天均值</div>
        <div class="vt-v">${avg7.h != null ? num(avg7.h, 1) : '—'}<small> h</small></div>
        <div class="vt-s">${avg7.n ? avg7.n + ' 晚' : '近 7 天无记录'}</div>
      </div>
      <div class="vital-tile">
        <div class="vt-k">最近睡眠评分</div>
        <div class="vt-v">${lastScore != null ? lastScore : '—'}</div>
        <div class="vt-s">${lastScore != null ? '设备自评' : '设备未提供'}</div>
      </div>
    </div>`;

  const html = `
    <section class="card">
      <div class="card-head"><h2>最近睡眠</h2><span class="link">按最近记录</span></div>
      ${tiles}
    </section>
    <section class="card chart-card">
      <div class="chart-head">
        <div class="chart-title"><h2>睡眠时长趋势</h2><p>共 ${withH.length} 条记录　·　底色为 7–9 小时一般参考区间</p></div>
      </div>
      <div class="chart-box" id="sleepChart"></div>
    </section>
    ${detailFold('sleep', '记录明细', list.length, `
      ${sleepStats}
      <div class="table-wrap">
        <table class="data">
          <thead><tr><th>日期</th><th>睡眠时长</th><th>折算</th><th>评分</th><th>入睡/起床</th><th>来源</th><th></th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      ${pagerHTML('sleep', pgSleep)}
    `)}
    <section class="card">${detailFold('sleep-note', '睡眠记录说明', noteHTML)}</section>`;

  const mount = () => {
    const host = $('#sleepChart');
    if (host) {
      const pts = sleepMetricPoints();
      if (!pts.length) host.innerHTML = '<div class="empty">这项还没有记录</div>';
      else echartsChart(host, {
        series: [{ name: '睡眠时长', points: pts }],
        low: 7, high: 9, unit: 'h',
        height: window.innerWidth < 700 ? 220 : 260
      });
    }
  };
  return { html, mount };
}

/* ======================= 分段：症状日记 ======================= */
function buildSymptomsSeg() {
  const all = symptomsSorted();
  const noteHTML = `<p class="hint" style="margin:0">程度为自评分 1–10（1 很轻、10 难以忍受）。记录的是主观感受，不能替代医生诊断；若症状持续或加重，请就医。</p>`;

  if (!all.length) {
    return `
      <section class="card">${emptyGuide({
        icon: 'info',
        title: '还没有症状记录',
        desc: '哪里不舒服、多久了，写一句就够。之后可按部位回看变化。',
        actions: `<button class="btn btn-ghost" data-act="symptom-add">${I.plus}记录症状</button>`
      })}</section>
      <section class="card">${detailFold('sym-note', '症状记录说明', noteHTML)}</section>`;
  }

  const last = all[0];
  const parts = symptomParts();
  if (ui.symptomTheme && !parts.includes(ui.symptomTheme)) ui.symptomTheme = '';
  const list = ui.symptomTheme ? all.filter(s => s.part === ui.symptomTheme) : all;
  const filters = [['', '全部', all.length]].concat(parts.map(p => [p, p, all.filter(s => s.part === p).length]));

  const rows = list.map(s => {
    const sev = severityMeta(s.severity);
    const sevCell = sev.n != null
      ? `<span class="chip chip-sm ${sev.tone}">${sev.label} ${sev.n}/10</span>`
      : '<span style="color:var(--ink-4)">—</span>';
    return `<tr>
      <td class="date" data-label="日期">${esc(s.date)}</td>
      <td data-label="部位 / 主题"><b>${esc(s.part)}</b></td>
      <td data-label="程度">${sevCell}</td>
      <td data-label="诱因" style="color:var(--ink-3)">${esc(s.trigger || '—')}</td>
      <td data-label="备注" style="color:var(--ink-3)">${esc(s.note || '—')}</td>
      <td class="act"><button data-act="symptom-edit" data-id="${esc(s.id)}">编辑</button><button class="danger" data-act="symptom-del" data-id="${esc(s.id)}">删除</button></td>
    </tr>`;
  }).join('');

  return `
    <section class="card daily-latest">
      <span class="dl-label">最近记录</span>
      <span class="dl-main">${esc(last.date)} · <b>${esc(last.part)}</b>${last.note ? ' · ' + esc(last.note) : ''}</span>
    </section>
    <div class="filter-row">
      ${filters.map(([k, label, n]) => `<button class="filter-chip ${ui.symptomTheme === k ? 'on' : ''}" data-act="symptom-filter" data-k="${esc(k)}">${esc(label)} ${n}</button>`).join('')}
    </div>
    <section class="card">
      <div class="card-head"><h2>${ui.symptomTheme ? esc(ui.symptomTheme) : '全部症状'}</h2><span class="link">${list.length} 条</span></div>
      <div class="table-wrap">
        <table class="data">
          <thead><tr><th>日期</th><th>部位 / 主题</th><th>程度</th><th>诱因</th><th>备注</th><th></th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </section>
    <section class="card">${detailFold('sym-note', '症状记录说明', noteHTML)}</section>`;
}

/* ======================= 减重执行辅助函数 ======================= */
function dietTrendPoints(key) {
  return dietDaysSorted()
    .filter(d => Number.isFinite(d[key]) && d[key] > 0)
    .map(d => ({ date: d.date, value: d[key] }))
    .sort((a, b) => a.date.localeCompare(b.date));
}
/* 空记录 / 断记提醒：只做提示，不补造任何数据 */
function dietReminders(days, weeks) {
  const msgs = [];
  if (!days.length) {
    msgs.push('还没有每日记录——先记今天的三餐、晨重与摄入估算。');
  } else {
    const last = days[0].date;
    const gap = Math.floor((Date.now() - Date.parse(last + 'T00:00:00')) / 86400000);
    if (gap >= 2) msgs.push(`最近一次每日记录在 ${last}，已 ${gap} 天没记；断记时趋势不可信。`);
  }
  if (!weeks.length) msgs.push('还没有每周复盘——每 7 天填一次，回看晨重均值与平均摄入。');
  return msgs;
}

/* ---------- 每日记录表单 ---------- */
const DIET_DAY_NUMS = ['morningWeight', 'waist', 'sleep', 'kcalCenter', 'kcalLow', 'kcalHigh', 'budget'];
function dietDayFormHTML(rec, presetDate) {
  const r = rec || { date: presetDate || todayISO() };
  const compOpts = DIET_COMPLETENESS.map(c => `<option ${(r.completeness || '') === c ? 'selected' : ''}>${c}</option>`).join('');
  return `
    <form id="dietDayForm" data-id="${rec ? esc(rec.id) : ''}">
      <div class="form-grid">
        <div class="field"><label>日期 <b>*</b></label><input type="date" name="date" value="${esc(r.date)}" required></div>
        <div class="field"><label>标准晨重 <small style="color:var(--ink-4);font-weight:400">kg</small></label><input type="number" step="0.1" min="0" name="morningWeight" value="${r.morningWeight ?? ''}" placeholder="晨起排尿后、进食前、同秤"></div>
        <div class="field wide"><label>称重条件 / 其他体重</label><input name="weightNote" maxlength="120" value="${esc(r.weightNote || '')}" placeholder="如 是否晨起排尿后、进食前、同一台秤；其他条件体重单独记"></div>
        <div class="field"><label>腰围 <small style="color:var(--ink-4);font-weight:400">cm</small></label><input type="number" step="0.1" min="0" name="waist" value="${r.waist ?? ''}"></div>
        <div class="field"><label>睡眠 <small style="color:var(--ink-4);font-weight:400">小时</small></label><input type="number" step="0.5" min="0" max="24" name="sleep" value="${r.sleep ?? ''}"></div>
        <div class="field wide"><label>饥饿 / 精神状态</label><input name="hunger" maxlength="120" value="${esc(r.hunger || '')}" placeholder="如 下午饿、精力一般"></div>
        <div class="field wide"><label>右踝反应</label><input name="ankle" maxlength="120" value="${esc(r.ankle || '')}" placeholder="活动前 / 中 / 当晚 / 翌日、有无肿胀"></div>
        <div class="field wide"><label>早餐（食物、份量、做法）</label><input name="breakfast" maxlength="300" value="${esc(r.breakfast || '')}" placeholder="未吃写“未吃”，没记写“未记录”"></div>
        <div class="field wide"><label>午餐（食物、份量、做法）</label><input name="lunch" maxlength="300" value="${esc(r.lunch || '')}" placeholder="同上"></div>
        <div class="field wide"><label>晚餐（食物、份量、做法）</label><input name="dinner" maxlength="300" value="${esc(r.dinner || '')}" placeholder="同上"></div>
        <div class="field wide"><label>饮料 / 零食 / 加餐</label><input name="snack" maxlength="300" value="${esc(r.snack || '')}" placeholder="含奶糖饮料、酒也要记；未记录不能视作未摄入"></div>
        <div class="field"><label>摄入中心值 <small style="color:var(--ink-4);font-weight:400">kcal</small></label><input type="number" step="1" min="0" name="kcalCenter" value="${r.kcalCenter ?? ''}"></div>
        <div class="field"><label>摄入下限 <small style="color:var(--ink-4);font-weight:400">kcal</small></label><input type="number" step="1" min="0" name="kcalLow" value="${r.kcalLow ?? ''}"></div>
        <div class="field"><label>摄入上限 <small style="color:var(--ink-4);font-weight:400">kcal</small></label><input type="number" step="1" min="0" name="kcalHigh" value="${r.kcalHigh ?? ''}"></div>
        <div class="field"><label>当日预算 <small style="color:var(--ink-4);font-weight:400">kcal</small></label><input type="number" step="1" min="0" name="budget" value="${r.budget ?? ''}" placeholder="当前起步 1800"></div>
        <div class="field"><label>完整度</label><select name="completeness"><option value="" ${!r.completeness ? 'selected' : ''}>未填</option>${compOpts}</select></div>
        <div class="field wide"><label>当天小结 / 明日只调整一件事</label><input name="summary" maxlength="300" value="${esc(r.summary || '')}"></div>
        <div class="field wide"><label>备注</label><input name="note" maxlength="200" value="${esc(r.note || '')}"></div>
      </div>
      <p class="hint" style="margin-top:10px">空白 = 未记录，不代表 0；没吃请写「未吃」。摄入中心值与范围是估算，不是精确测量；单日数据仅供回看，不据此极端减餐。</p>
      <div class="form-actions">
        <button class="btn btn-primary" type="submit">${rec ? '保存修改' : '保存每日记录'}</button>
        <button class="btn btn-ghost" type="button" data-act="close">取消</button>
        ${rec ? `<button class="btn btn-ghost btn-danger" type="button" data-act="diet-day-del" data-id="${esc(rec.id)}">删除这条</button>` : ''}
        <span class="form-msg" id="ddMsg"></span>
      </div>
    </form>`;
}
function openDietDay(rec) {
  openModal(`
    <div class="modal-head">
      <div><h2>${rec ? '编辑每日记录' : '记录今天'}</h2><p>${storeMode === 'server' ? '记录会写进本机数据库 data/health.db' : '本机服务没连上，记录只存在当前浏览器'}</p></div>
      <button class="modal-close" data-act="close" aria-label="关闭">${I.close}</button>
    </div>
    ${dietDayFormHTML(rec)}`, 'wide');
  bindDietDayForm();
}
function bindDietDayForm() {
  const form = $('#dietDayForm');
  if (!form) return;
  const editingId = form.dataset.id || '';
  const msg = (t, err = true) => { const m = $('#ddMsg'); if (m) { m.textContent = t; m.className = 'form-msg' + (err ? ' err' : ''); } };
  form.addEventListener('submit', e => {
    e.preventDefault();
    const fd = new FormData(form);
    const date = String(fd.get('date') || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { msg('请选择日期'); return; }
    const vals = {};
    let bad = '';
    DIET_DAY_NUMS.forEach(k => {
      const raw = fd.get(k);
      if (raw === '' || raw === null) return;
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0) bad = '数值请填非负数字';
      else vals[k] = n;
    });
    if (bad) { msg(bad); return; }
    const prev = editingId ? dietDays.find(x => x.id === editingId) : null;
    const base = {
      id: editingId || newId('dd'),
      date,
      ...vals,
      weightNote: String(fd.get('weightNote') || '').trim().slice(0, 120),
      hunger: String(fd.get('hunger') || '').trim().slice(0, 120),
      ankle: String(fd.get('ankle') || '').trim().slice(0, 120),
      breakfast: String(fd.get('breakfast') || '').trim().slice(0, 300),
      lunch: String(fd.get('lunch') || '').trim().slice(0, 300),
      dinner: String(fd.get('dinner') || '').trim().slice(0, 300),
      snack: String(fd.get('snack') || '').trim().slice(0, 300),
      completeness: String(fd.get('completeness') || ''),
      summary: String(fd.get('summary') || '').trim().slice(0, 300),
      note: String(fd.get('note') || '').trim().slice(0, 200),
      createdAt: (prev && prev.createdAt) || Date.now()
    };
    const cur = editingId ? null : dietDayOf(date);
    if (editingId) {
      dietDays = dietDays.map(x => x.id === editingId ? normDietDay(base) : x);
    } else if (cur) {
      dietDays = dietDays.map(x => x.id === cur.id ? normDietDay({ ...base, id: cur.id, createdAt: cur.createdAt || Date.now() }) : x);
    } else {
      dietDays.push(normDietDay(base));
    }
    persistDietDays();
    closeModal();
    renderDiet();
    toast((editingId || cur) ? '每日记录已更新' : '每日记录已保存');
  });
}

/* ---------- 每周复盘表单 ---------- */
const DIET_WEEK_NUMS = ['weightDays', 'weightAvg', 'weightPrevAvg', 'waist', 'completeDays', 'kcalCenter', 'kcalLow', 'kcalHigh'];
const DIET_WEEK_TEXTS = [['weekEnd', 10], ['reviewDate', 10], ['ankle', 200], ['energy', 200], ['observeMiss', 200], ['observeHabit', 200], ['observeDiff', 200], ['nextFocus', 200], ['adjust', 200], ['note', 200]];
function dietWeekFormHTML(rec) {
  const r = rec || { weekStart: '', weekEnd: '', reviewDate: todayISO() };
  return `
    <form id="dietWeekForm" data-id="${rec ? esc(rec.id) : ''}">
      <div class="form-grid">
        <div class="field"><label>周起始 <b>*</b></label><input type="date" name="weekStart" value="${esc(r.weekStart || '')}" required></div>
        <div class="field"><label>周结束</label><input type="date" name="weekEnd" value="${esc(r.weekEnd || '')}"></div>
        <div class="field"><label>复盘日期</label><input type="date" name="reviewDate" value="${esc(r.reviewDate || '')}"></div>
        <div class="field"><label>标准晨重记录数 <small style="color:var(--ink-4);font-weight:400">天</small></label><input type="number" min="0" max="7" step="1" name="weightDays" value="${r.weightDays ?? ''}"></div>
        <div class="field"><label>晨重均值 <small style="color:var(--ink-4);font-weight:400">kg</small></label><input type="number" step="0.1" min="0" name="weightAvg" value="${r.weightAvg ?? ''}"></div>
        <div class="field"><label>上周均值 <small style="color:var(--ink-4);font-weight:400">kg</small></label><input type="number" step="0.1" min="0" name="weightPrevAvg" value="${r.weightPrevAvg ?? ''}"></div>
        <div class="field"><label>腰围 <small style="color:var(--ink-4);font-weight:400">cm</small></label><input type="number" step="0.1" min="0" name="waist" value="${r.waist ?? ''}"></div>
        <div class="field"><label>完整饮食天数 <small style="color:var(--ink-4);font-weight:400">天</small></label><input type="number" min="0" max="7" step="1" name="completeDays" value="${r.completeDays ?? ''}"></div>
        <div class="field"><label>完整日平均摄入中心 <small style="color:var(--ink-4);font-weight:400">kcal</small></label><input type="number" step="1" min="0" name="kcalCenter" value="${r.kcalCenter ?? ''}"></div>
        <div class="field"><label>平均范围下限 <small style="color:var(--ink-4);font-weight:400">kcal</small></label><input type="number" step="1" min="0" name="kcalLow" value="${r.kcalLow ?? ''}"></div>
        <div class="field"><label>平均范围上限 <small style="color:var(--ink-4);font-weight:400">kcal</small></label><input type="number" step="1" min="0" name="kcalHigh" value="${r.kcalHigh ?? ''}"></div>
        <div class="field wide"><label>活动与踝部反应</label><input name="ankle" maxlength="200" value="${esc(r.ankle || '')}" placeholder="时长、舒适度、当晚 / 翌日有无加重"></div>
        <div class="field wide"><label>饥饿 / 精力 / 睡眠</label><input name="energy" maxlength="200" value="${esc(r.energy || '')}" placeholder="是否能持续执行"></div>
        <div class="field wide"><label>最易漏记的食物 / 份量</label><input name="observeMiss" maxlength="200" value="${esc(r.observeMiss || '')}"></div>
        <div class="field wide"><label>最有帮助的一个习惯</label><input name="observeHabit" maxlength="200" value="${esc(r.observeHabit || '')}"></div>
        <div class="field wide"><label>主要困难与身体反应</label><input name="observeDiff" maxlength="200" value="${esc(r.observeDiff || '')}"></div>
        <div class="field wide"><label>下周只优先改进的一件事</label><input name="nextFocus" maxlength="200" value="${esc(r.nextFocus || '')}"></div>
        <div class="field wide"><label>是否调整预算 / 活动及原因</label><input name="adjust" maxlength="200" value="${esc(r.adjust || '')}" placeholder="写明依据与生效日期；连续 2–3 周数据较完整再判断"></div>
        <div class="field wide"><label>备注</label><input name="note" maxlength="200" value="${esc(r.note || '')}"></div>
      </div>
      <p class="hint" style="margin-top:10px">周均值由你按模板口径填写：合格晨重之和 ÷ 实际记录天数；缺测不按 0 补齐。不同称量条件、不完整饮食日不混算。</p>
      <div class="form-actions">
        <button class="btn btn-primary" type="submit">${rec ? '保存修改' : '保存周复盘'}</button>
        <button class="btn btn-ghost" type="button" data-act="close">取消</button>
        ${rec ? `<button class="btn btn-ghost btn-danger" type="button" data-act="diet-week-del" data-id="${esc(rec.id)}">删除这份</button>` : ''}
        <span class="form-msg" id="dwMsg"></span>
      </div>
    </form>`;
}
function openDietWeek(rec) {
  openModal(`
    <div class="modal-head">
      <div><h2>${rec ? '编辑周复盘' : '写周复盘'}</h2><p>${storeMode === 'server' ? '记录会写进本机数据库 data/health.db' : '本机服务没连上，记录只存在当前浏览器'}</p></div>
      <button class="modal-close" data-act="close" aria-label="关闭">${I.close}</button>
    </div>
    ${dietWeekFormHTML(rec)}`, 'wide');
  bindDietWeekForm();
}
function bindDietWeekForm() {
  const form = $('#dietWeekForm');
  if (!form) return;
  const editingId = form.dataset.id || '';
  const msg = (t, err = true) => { const m = $('#dwMsg'); if (m) { m.textContent = t; m.className = 'form-msg' + (err ? ' err' : ''); } };
  form.addEventListener('submit', e => {
    e.preventDefault();
    const fd = new FormData(form);
    const weekStart = String(fd.get('weekStart') || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) { msg('请选择周起始日期'); return; }
    const vals = {};
    let bad = '';
    DIET_WEEK_NUMS.forEach(k => {
      const raw = fd.get(k);
      if (raw === '' || raw === null) return;
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0) bad = '数值请填非负数字';
      else vals[k] = n;
    });
    if (bad) { msg(bad); return; }
    const prev = editingId ? dietWeeks.find(x => x.id === editingId) : null;
    const base = {
      id: editingId || newId('dw'),
      weekStart, ...vals,
      createdAt: (prev && prev.createdAt) || Date.now()
    };
    DIET_WEEK_TEXTS.forEach(([k, max]) => { base[k] = String(fd.get(k) || '').trim().slice(0, max); });
    const cur = editingId ? null : dietWeekOf(weekStart);
    if (editingId) {
      dietWeeks = dietWeeks.map(x => x.id === editingId ? normDietWeek(base) : x);
    } else if (cur) {
      dietWeeks = dietWeeks.map(x => x.id === cur.id ? normDietWeek({ ...base, id: cur.id, createdAt: cur.createdAt || Date.now() }) : x);
    } else {
      dietWeeks.push(normDietWeek(base));
    }
    persistDietWeeks();
    closeModal();
    renderDiet();
    toast((editingId || cur) ? '周复盘已更新' : '周复盘已保存');
  });
}
