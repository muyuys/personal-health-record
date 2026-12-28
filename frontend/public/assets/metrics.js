/* Pure aggregation of existing records. No inference, unit conversion or sample mixing. */
var HealthMetrics = (() => {
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const text = value => String(value || '').trim();
  const dateOK = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '') &&
    !Number.isNaN(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
  const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
  const OBSERVED_AT = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i;
  const hhmm = value => { const s = text(value); return HHMM.test(s) ? s : null; };
  function observedTime(record) {
    const raw = text(record.observedAt);
    if (!raw) return null;
    if (HHMM.test(raw)) return raw;
    const timeOnly = /^(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(raw);
    if (timeOnly) return hhmm(timeOnly[1] + ':' + timeOnly[2]);
    const m = OBSERVED_AT.exec(raw);
    if (!m || m[1] !== text(record.date)) return null;
    return hhmm(m[2] + ':' + m[3]);
  }
  function samplingTime(record) {
    const measured = text(record.measuredTime);
    if (measured) return hhmm(measured);
    return observedTime(record);
  }
  function compareOrder(a, b) {
    const da = text(a.date), db = text(b.date);
    if (da !== db) return da < db ? -1 : 1;
    const ta = samplingTime(a), tb = samplingTime(b);
    if (ta && tb && ta !== tb) return ta < tb ? -1 : 1;
    return 0;
  }
  function sortOrdered(list) {
    return list.map((record, index) => ({ record, index }))
      .sort((a, b) => compareOrder(a.record, b.record) || a.index - b.index)
      .map(item => item.record);
  }
  function pickLatest(list) {
    if (!list.length) return { latest: null, candidates: [] };
    const lastDate = list.reduce((max, record) => {
      const day = text(record.date);
      return day > max ? day : max;
    }, text(list[0].date));
    const day = list.filter(record => text(record.date) === lastDate);
    if (day.length === 1) return { latest: day[0], candidates: [] };
    const timed = day.map(record => ({ record, time: samplingTime(record) }));
    if (timed.every(item => item.time)) {
      const maxTime = timed.reduce((max, item) => item.time > max ? item.time : max, timed[0].time);
      const top = timed.filter(item => item.time === maxTime).map(item => item.record);
      if (top.length === 1) return { latest: top[0], candidates: [] };
      return { latest: null, candidates: sortOrdered(top) };
    }
    return { latest: null, candidates: sortOrdered(day) };
  }
  const comparatorOf = value => {
    const normalized = text(value).replace(/[＜＞＝]/g, c => ({ '＜': '<', '＞': '>', '＝': '=' }[c] || c))
      .replace('≤', '<=').replace('≥', '>=').replace(/\s/g, '');
    return /^(?:<=?|>=?|=)$/.test(normalized) ? normalized : '';
  };
  const rowComparator = row => {
    const direct = comparatorOf(row.comparator);
    if (direct) return direct;
    const m = /^报告记为[ \t]+([<>=]+)[ \t]*(-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)$/im.exec(String(row.note || ''));
    return m && Number(m[2]) === row.value ? comparatorOf(m[1]) : '';
  };
  function labKey(row, report) {
    return JSON.stringify(['labs', text(row.category), text(row.name), text(row.unit), text(report?.specimen)]);
  }
  function collect(data) {
    const groups = new Map();
    const reports = new Map((data.reports || []).map(r => [r.id, r]));
    function add(key, definition, row, value, extra = {}) {
      if (!dateOK(row.date) || (!finite(value) && !extra.qualitative)) return;
      if (!groups.has(key)) groups.set(key, { key, ...definition, records: [] });
      groups.get(key).records.push({ id: row.id, date: row.date, value: finite(value) ? value : null,
        low: null, high: null, note: row.note || '', createdAt: row.createdAt || 0,
        ...extra, order: groups.get(key).records.length });
    }
    (data.labs || []).forEach(row => {
      const report = reports.get(row.reportId);
      if (!text(row.name)) return;
      add(labKey(row, report), { kind: 'labs', label: text(row.name), unit: text(row.unit),
        category: text(row.category) || '检验', detail: text(report?.specimen) || '样本未记录' }, row, row.value,
        { low: finite(row.low) ? row.low : null, high: finite(row.high) ? row.high : null,
          qualitative: row.qualitative || '', comparator: rowComparator(row), flag: row.flag || '',
          reportId: report?.id || '', observedAt: text(row.observedAt),
          source: [report?.title, report?.hospital || row.source].filter(Boolean).join(' · ') || '手动录入 / 未关联报告' });
    });
    const fields = {
      weights: [['kg', '体重', 'kg'], ['bodyFat', '体脂率', '%'], ['muscle', '肌肉量', 'kg'], ['bmi', 'BMI', ''],
        ['visceralFat', '内脏脂肪等级', '级'], ['bmr', '基础代谢', 'kcal/日'], ['bone', '骨量', 'kg']],
      body: [['chest', '胸围', 'cm'], ['waist', '腰围', 'cm'], ['hip', '臀围', 'cm']],
      vitals: [['systolic', '收缩压', 'mmHg'], ['diastolic', '舒张压', 'mmHg'], ['pulse', '心率', '次/分'],
        ['temperature', '体温', '℃'], ['spo2', '血氧饱和度', '%'], ['glucose', '血糖', 'mmol/L']],
      sleepLogs: [['hours', '睡眠时长', '小时'], ['score', '睡眠评分', '分']]
    };
    const categories = { weights: '体重与身体成分', body: '身体围度', vitals: '生命体征', sleepLogs: '睡眠' };
    for (const [kind, definitions] of Object.entries(fields)) {
      (data[kind] || []).forEach(row => definitions.forEach(([field, label, unit]) => {
        const detail = field === 'glucose' ? ({ fasting: '空腹', post2h: '餐后 2 小时', random: '随机 / 其他' }[row.glucoseTag] || text(row.glucoseTag) || '测量条件未记录') : '';
        const extra = { source: row.measurementSource || categories[kind] + (detail ? ' · ' + detail : '') };
        if (kind === 'vitals') extra.measuredTime = text(row.measuredTime);
        add(JSON.stringify([kind, field, detail]), { kind, label, unit, category: categories[kind], detail },
          row, row[field], extra);
      }));
    }
    return [...groups.values()].map(group => {
      group.records = sortOrdered(group.records);
      return group;
    }).sort((a, b) => (a.kind === 'labs' ? 0 : 1) - (b.kind === 'labs' ? 0 : 1) ||
      b.records.length - a.records.length || a.label.localeCompare(b.label, 'zh'));
  }
  function filter(records, from = '', to = '') {
    return records.filter(r => (!from || r.date >= from) && (!to || r.date <= to));
  }
  function summary(records) {
    const ordered = sortOrdered(records || []);
    const numeric = ordered.filter(r => finite(r.value) && (!r.comparator || r.comparator === '='));
    const picked = pickLatest(ordered);
    const latest = picked.latest;
    const latestCandidates = picked.candidates;
    const latestNumeric = pickLatest(numeric);
    let previous = null, delta = null;
    if (latest && latest === latestNumeric.latest && !latestNumeric.candidates.length && finite(latest.value)) {
      const rest = numeric.filter(r => r !== latest);
      const prevPick = pickLatest(rest);
      if (prevPick.latest && !prevPick.candidates.length) {
        previous = prevPick.latest;
        delta = Number((latest.value - previous.value).toPrecision(12));
      }
    }
    const values = numeric.map(r => r.value);
    const ranges = new Set(numeric.map(r => JSON.stringify([r.low, r.high])));
    const sharedRange = ranges.size === 1 && numeric.length && finite(numeric[0].low) && finite(numeric[0].high)
      ? { low: numeric[0].low, high: numeric[0].high } : null;
    return { latest, latestCandidates, count: ordered.length, days: new Set(ordered.map(r => r.date)).size,
      numeric, min: values.length ? Math.min(...values) : null, max: values.length ? Math.max(...values) : null,
      previous, delta, sharedRange, variedRange: ranges.size > 1 };
  }
  return { collect, labKey, filter, summary, finite, dateOK };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = HealthMetrics;
