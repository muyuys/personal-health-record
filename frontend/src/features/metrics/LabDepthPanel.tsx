// 检验指标深度分析卡：本次 vs 上次/首次/历史均值、连续异常追踪、恢复记录、不同医院参考范围、就诊与用药事件叠加。
import { useMemo } from 'react';
import type { Lab, Medication, Report, Visit } from '../../api/types';
import { readMedEvents } from '../meds/medEvents';
import { analyzeLabSeries, collectOverlayEvents, type DeltaSummary } from './labAnalytics';

function fmtDelta(d: DeltaSummary | null): string {
  if (!d) return '—';
  const sign = d.delta > 0 ? '+' : '';
  const arrow = d.direction === 'up' ? '↑' : d.direction === 'down' ? '↓' : '→';
  return `${sign}${Number(d.delta.toPrecision(6))} ${arrow}`;
}

export function LabDepthPanel({
  metricName,
  labs,
  reports,
  visits,
  medications,
  organizer,
}: {
  metricName: string;
  labs: Lab[];
  reports: Report[];
  visits: Visit[];
  medications: Medication[];
  organizer?: Record<string, unknown>;
}) {
  const seriesList = useMemo(
    () => analyzeLabSeries(labs, reports, metricName),
    [labs, reports, metricName],
  );
  const medEvents = useMemo(() => readMedEvents({ organizer }), [organizer]);

  if (!seriesList.length) return null;

  return (
    <section className="card" style={{ padding: 'var(--sp-3)', marginTop: 12 }}>
      <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>指标深度分析（{metricName}）</h3>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {seriesList.map((s) => {
          const overlays = collectOverlayEvents(visits, medications, medEvents, s.first.date, s.latest.date);
          return (
            <div key={`${s.unit}__${s.specimen}`} style={{ padding: 10, borderRadius: 8, background: 'var(--bg-sunken)' }}>
              <p style={{ margin: '0 0 8px', fontSize: 12.5, color: 'var(--ink-3)' }}>
                单位：<b>{s.unit || '—'}</b> · 样本：{s.specimen || '未标明'} · 共 {s.count} 次有效记录（{s.first.date} ～ {s.latest.date}）
              </p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8 }}>
                <div style={{ padding: 8, borderRadius: 6, background: 'var(--bg-card)' }}>
                  <div className="hint" style={{ margin: 0 }}>本次 vs 上次</div>
                  <div style={{ fontWeight: 600, fontSize: 13.5, marginTop: 2 }}>{fmtDelta(s.vsPrevious)}</div>
                  <div className="hint" style={{ margin: 0 }}>{s.previous ? `上次 ${s.previous.value} (${s.previous.date})` : '仅 1 次'}</div>
                </div>
                <div style={{ padding: 8, borderRadius: 6, background: 'var(--bg-card)' }}>
                  <div className="hint" style={{ margin: 0 }}>本次 vs 首次</div>
                  <div style={{ fontWeight: 600, fontSize: 13.5, marginTop: 2 }}>{fmtDelta(s.vsFirst)}</div>
                  <div className="hint" style={{ margin: 0 }}>首次 {s.first.value} ({s.first.date})</div>
                </div>
                <div style={{ padding: 8, borderRadius: 6, background: 'var(--bg-card)' }}>
                  <div className="hint" style={{ margin: 0 }}>本次 vs 历史均值</div>
                  <div style={{ fontWeight: 600, fontSize: 13.5, marginTop: 2 }}>{fmtDelta(s.vsAverage)}</div>
                  <div className="hint" style={{ margin: 0 }}>均值 {Number(s.average.toPrecision(6))}</div>
                </div>
                <div style={{ padding: 8, borderRadius: 6, background: 'var(--bg-card)' }}>
                  <div className="hint" style={{ margin: 0 }}>连续异常</div>
                  <div style={{ fontWeight: 600, fontSize: 13.5, marginTop: 2, color: s.consecutiveAbnormal.count > 0 ? '#B4553F' : undefined }}>
                    {s.consecutiveAbnormal.count > 0 ? `${s.consecutiveAbnormal.count} 次` : '当前正常'}
                  </div>
                  <div className="hint" style={{ margin: 0 }}>
                    {s.consecutiveAbnormal.count > 0 ? `自 ${s.consecutiveAbnormal.sinceDate}（${s.consecutiveAbnormal.durationDays} 天）` : '无连续异常'}
                  </div>
                </div>
              </div>

              {s.recoveryEvents.length > 0 && (
                <p className="hint" style={{ margin: '8px 0 0' }}>
                  恢复参考范围记录：{s.recoveryEvents.map((r) => `${r.fromDate} 异常 → ${r.recoveredDate} 恢复（${r.value} ${s.unit}）`).join('；')}
                </p>
              )}

              {s.referenceRanges.length > 0 && (
                <p className="hint" style={{ margin: '6px 0 0' }}>
                  参考范围变化：{s.referenceRanges.map((r) => `${r.hospital || '未标医院'} ${r.low ?? '—'}–${r.high ?? '—'}（${r.firstDate}${r.lastDate !== r.firstDate ? `~${r.lastDate}` : ''}）`).join('；')}
                </p>
              )}

              {overlays.length > 0 && (
                <details style={{ marginTop: 8 }}>
                  <summary className="hint" style={{ cursor: 'pointer', margin: 0 }}>
                    区间内叠加事件（就诊与用药调整 {overlays.length} 条）
                  </summary>
                  <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12 }}>
                    {overlays.slice(0, 12).map((ev, i) => (
                      <li key={i}>
                        <b>{ev.date}</b> [{ev.kind === 'visit' ? '就诊' : '用药'}] {ev.title}{ev.detail ? `：${ev.detail}` : ''}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
