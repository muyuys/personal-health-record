// 健康事件关联分析面板：用药前后指标对比、就诊前后症状变化、异常期间相关事件、主题长期变化、自定义两时段对比。
import { useMemo, useState } from 'react';
import type { Snapshot } from '../../api/types';
import { medEventsFromOrganizer, medEventLabel } from '../meds/medEvents';
import { readCustomThemes } from '../themes/themesModel';
import {
  compareCustomPeriods,
  compareMetricAroundMedEvent,
  compareSymptomsAroundVisit,
  eventsDuringAbnormalPeriod,
  NON_CAUSAL_DISCLAIMER,
  themeLongTermSummary,
} from './eventCorrelation';

type TabId = 'med' | 'visit' | 'abnormal' | 'theme' | 'period';

interface Props {
  data: Snapshot;
  metricName: string;
  unit: string;
}

export function EventCorrelationPanel({ data, metricName, unit }: Props) {
  const [tab, setTab] = useState<TabId>('med');
  const [windowDays, setWindowDays] = useState(90);

  const medEventOptions = useMemo(() => {
    const medById = new Map((data.medications ?? []).map((m) => [m.id, m]));
    const list: { key: string; date: string; label: string }[] = [];
    for (const ev of medEventsFromOrganizer(data.organizer)) {
      if (!ev.date) continue;
      const m = medById.get(ev.medId);
      list.push({
        key: `ev:${ev.id}`,
        date: ev.date,
        label: `${ev.date} · ${m?.name || ev.medId}（${medEventLabel(ev.kind)}）`,
      });
    }
    for (const m of data.medications ?? []) {
      if (m.startDate) {
        list.push({ key: `start:${m.id}`, date: m.startDate, label: `${m.startDate} · ${m.name}（开始用药）` });
      }
      if (m.endDate) {
        list.push({ key: `end:${m.id}`, date: m.endDate, label: `${m.endDate} · ${m.name}（停药）` });
      }
    }
    return list.sort((a, b) => b.date.localeCompare(a.date));
  }, [data.medications, data.organizer]);

  const [selectedMedKey, setSelectedMedKey] = useState(() => medEventOptions[0]?.key || '');
  const activeMedOpt = medEventOptions.find((x) => x.key === selectedMedKey) || medEventOptions[0];

  const visits = useMemo(
    () => (data.visits ?? []).slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))),
    [data.visits],
  );
  const [selectedVisitId, setSelectedVisitId] = useState(() => visits[0]?.id || '');
  const activeVisit = visits.find((v) => v.id === selectedVisitId) || visits[0];

  const themes = useMemo(() => readCustomThemes(data), [data]);
  const [selectedThemeId, setSelectedThemeId] = useState(() => themes[0]?.id || '');

  const curYear = new Date().getFullYear();
  const [aFrom, setAFrom] = useState(`${curYear - 1}-01-01`);
  const [aTo, setATo] = useState(`${curYear - 1}-12-31`);
  const [bFrom, setBFrom] = useState(`${curYear}-01-01`);
  const [bTo, setBTo] = useState(`${curYear}-12-31`);

  const medRes = useMemo(
    () =>
      activeMedOpt
        ? compareMetricAroundMedEvent(data.labs ?? [], metricName, unit, activeMedOpt.date, activeMedOpt.label, windowDays)
        : null,
    [data.labs, metricName, unit, activeMedOpt, windowDays],
  );

  const visitRes = useMemo(
    () => (activeVisit ? compareSymptomsAroundVisit(data.symptoms ?? [], activeVisit, 30) : null),
    [data.symptoms, activeVisit],
  );

  const abnormalRes = useMemo(
    () => eventsDuringAbnormalPeriod(data, metricName, 14),
    [data, metricName],
  );

  const themeRes = useMemo(
    () => (selectedThemeId || themes[0]?.id ? themeLongTermSummary(data, selectedThemeId || themes[0].id) : null),
    [data, selectedThemeId, themes],
  );

  const periodRes = useMemo(
    () => compareCustomPeriods(data, metricName, unit, aFrom, aTo, bFrom, bTo),
    [data, metricName, unit, aFrom, aTo, bFrom, bTo],
  );

  const tabs: { id: TabId; label: string }[] = [
    { id: 'med', label: '用药前后指标对比' },
    { id: 'visit', label: '就诊前后症状变化' },
    { id: 'abnormal', label: '异常期间相关事件' },
    { id: 'theme', label: '主题长期变化' },
    { id: 'period', label: '自定义两时段对比' },
  ];

  return (
    <section className="card" style={{ marginTop: 16, padding: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 'var(--fs-h2)' }}>健康事件关联分析</h3>
          <p className="hint" style={{ margin: '2px 0 0', fontSize: 12 }}>{NON_CAUSAL_DISCLAIMER}</p>
        </div>
      </div>

      <div className="chip-tabs" style={{ marginBottom: 12 }}>
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            className={'chip' + (tab === t.id ? ' on' : '')}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'med' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {!activeMedOpt ? (
            <p className="hint">暂无带日期的用药或调整事件可供对比。</p>
          ) : (
            <>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <select value={activeMedOpt.key} onChange={(e) => setSelectedMedKey(e.target.value)} style={{ maxWidth: 320 }}>
                  {medEventOptions.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                </select>
                <label style={{ fontSize: 12 }}>
                  窗口天数 ±
                  <input type="number" min={7} max={365} value={windowDays} onChange={(e) => setWindowDays(Number(e.target.value) || 90)} style={{ width: 64, marginLeft: 4 }} />
                </label>
              </div>
              {medRes ? (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
                  <div className="card" style={{ padding: 12 }}>
                    <div className="hint" style={{ fontSize: 12 }}>调整前 {medRes.windowDays} 天内</div>
                    <div style={{ fontWeight: 700, fontSize: 18, marginTop: 4 }}>
                      {medRes.beforeAvg !== null ? `${medRes.beforeAvg} ${unit}` : '无记录'}
                    </div>
                    <div className="hint" style={{ fontSize: 12 }}>{medRes.beforeCount} 次检测{medRes.beforeLatest ? ` · 最近 ${medRes.beforeLatest.date} (${medRes.beforeLatest.value})` : ''}</div>
                  </div>
                  <div className="card" style={{ padding: 12 }}>
                    <div className="hint" style={{ fontSize: 12 }}>调整后 {medRes.windowDays} 天内</div>
                    <div style={{ fontWeight: 700, fontSize: 18, marginTop: 4 }}>
                      {medRes.afterAvg !== null ? `${medRes.afterAvg} ${unit}` : '无记录'}
                    </div>
                    <div className="hint" style={{ fontSize: 12 }}>{medRes.afterCount} 次检测{medRes.afterLatest ? ` · 最近 ${medRes.afterLatest.date} (${medRes.afterLatest.value})` : ''}</div>
                  </div>
                  <div className="card" style={{ padding: 12 }}>
                    <div className="hint" style={{ fontSize: 12 }}>均值变化（后 - 前）</div>
                    <div style={{ fontWeight: 700, fontSize: 18, marginTop: 4 }}>
                      {medRes.deltaAvg !== null ? `${medRes.deltaAvg >= 0 ? '+' : ''}${medRes.deltaAvg} ${unit}` : '不可比'}
                    </div>
                    <div className="hint" style={{ fontSize: 12 }}>仅统计同指标同单位数值</div>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {tab === 'visit' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {!activeVisit ? (
            <p className="hint">暂无就诊记录可供对比。</p>
          ) : (
            <>
              <select value={activeVisit.id} onChange={(e) => setSelectedVisitId(e.target.value)} style={{ maxWidth: 360 }}>
                {visits.map((v) => (
                  <option key={v.id} value={v.id}>{v.date} · {v.hospital || '门诊'} {v.department || ''} {v.diagnosis || ''}</option>
                ))}
              </select>
              {visitRes ? (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
                  <div className="card" style={{ padding: 12 }}>
                    <b>就诊前 30 天症状：{visitRes.beforeCount} 条</b>
                    <p className="hint" style={{ fontSize: 12 }}>平均程度：{visitRes.beforeAvgSeverity ?? '未记录'}</p>
                    {visitRes.beforeItems.slice(0, 5).map((s) => (
                      <div key={s.id} style={{ fontSize: 12 }}>{s.date} · {s.part} {s.severity != null ? `(${s.severity}/10)` : ''} {s.note}</div>
                    ))}
                  </div>
                  <div className="card" style={{ padding: 12 }}>
                    <b>就诊后 30 天症状：{visitRes.afterCount} 条</b>
                    <p className="hint" style={{ fontSize: 12 }}>平均程度：{visitRes.afterAvgSeverity ?? '未记录'}</p>
                    {visitRes.afterItems.slice(0, 5).map((s) => (
                      <div key={s.id} style={{ fontSize: 12 }}>{s.date} · {s.part} {s.severity != null ? `(${s.severity}/10)` : ''} {s.note}</div>
                    ))}
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {tab === 'abnormal' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="hint" style={{ fontSize: 12 }}>
            指标「{metricName}」共 {abnormalRes.abnormalCount} 次异常记录
            {abnormalRes.firstAbnormalDate ? `（${abnormalRes.firstAbnormalDate} 至 ${abnormalRes.lastAbnormalDate}）` : ''}
            ；以下列出异常日期前后 14 天内的相关事件：
          </div>
          {abnormalRes.relatedEvents.length === 0 ? (
            <p className="hint">该指标异常期间暂未找到相关就诊、用药调整或症状记录。</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {abnormalRes.relatedEvents.slice(0, 15).map((ev, i) => (
                <div key={i} className="row" style={{ padding: '6px 0' }}>
                  <div className="row-main">
                    <span className="row-title">{ev.date} · {ev.title}</span>
                    <span className="row-sub">{ev.detail}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {tab === 'theme' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {!themes.length ? (
            <p className="hint">尚未创建自定义健康主题，可在「健康主题」页创建并关联记录。</p>
          ) : (
            <>
              <select value={selectedThemeId || themes[0].id} onChange={(e) => setSelectedThemeId(e.target.value)} style={{ maxWidth: 280 }}>
                {themes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              {themeRes ? (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <span className="chip">关联就诊 {themeRes.visitCount}</span>
                  <span className="chip">关联报告 {themeRes.reportCount}</span>
                  <span className="chip">关联检验 {themeRes.labCount}（异常 {themeRes.abnormalCount}）</span>
                  <span className="chip">关联用药 {themeRes.medCount}</span>
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {tab === 'period' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', fontSize: 12 }}>
            <span>时段 A：</span>
            <input type="date" value={aFrom} onChange={(e) => setAFrom(e.target.value)} />
            <span>至</span>
            <input type="date" value={aTo} onChange={(e) => setATo(e.target.value)} />
            <span style={{ marginLeft: 8 }}>时段 B：</span>
            <input type="date" value={bFrom} onChange={(e) => setBFrom(e.target.value)} />
            <span>至</span>
            <input type="date" value={bTo} onChange={(e) => setBTo(e.target.value)} />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
            <div className="card" style={{ padding: 12 }}>
              <b>时段 A（{periodRes.periodA.from} ~ {periodRes.periodA.to}）</b>
              <p className="hint" style={{ fontSize: 12 }}>
                均值：{periodRes.periodA.metricAvg ?? '—'} {unit}（{periodRes.periodA.metricCount} 次，异常 {periodRes.periodA.abnormalCount} 次）<br />
                就诊 {periodRes.periodA.visitCount} 次 · 症状 {periodRes.periodA.symptomCount} 条
              </p>
            </div>
            <div className="card" style={{ padding: 12 }}>
              <b>时段 B（{periodRes.periodB.from} ~ {periodRes.periodB.to}）</b>
              <p className="hint" style={{ fontSize: 12 }}>
                均值：{periodRes.periodB.metricAvg ?? '—'} {unit}（{periodRes.periodB.metricCount} 次，异常 {periodRes.periodB.abnormalCount} 次）<br />
                就诊 {periodRes.periodB.visitCount} 次 · 症状 {periodRes.periodB.symptomCount} 条
              </p>
            </div>
            <div className="card" style={{ padding: 12 }}>
              <b>两时段均值差（B - A）</b>
              <div style={{ fontWeight: 700, fontSize: 18, marginTop: 4 }}>
                {periodRes.deltaAvg !== null ? `${periodRes.deltaAvg >= 0 ? '+' : ''}${periodRes.deltaAvg} ${unit}` : '不可比'}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
