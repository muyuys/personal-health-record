// 用药事件标记：把 medEvents 的开始/停止/剂量变化日期标到当前指标时间轴上。
// 仅做时间位置标注，不说明用药与指标变化之间存在关联。
import {
  medEventTypeColor,
  medEventTypeLabel,
  normalizeMedEvents,
  placeMedEvents,
  resolveMarkerBounds,
} from './CompareModel';
import type { WindowMetricsRecord } from '../../lib/globals.d';

export function CompareMedEvents({
  data,
  from,
  to,
  records,
}: {
  data: unknown;
  from: string;
  to: string;
  records: readonly WindowMetricsRecord[];
}) {
  const root = (data && typeof data === 'object' ? data : {}) as any;
  const meds = Array.isArray(root.medications) ? root.medications : [];
  const events = normalizeMedEvents(root.organizer?.medEvents, meds);
  const bounds = resolveMarkerBounds(records, from, to);
  const placed = placeMedEvents(events, bounds);
  const list = bounds ? placed.markers.map((marker) => marker.event) : events;
  const outsideCount = bounds ? placed.outside.length : 0;

  return (
    <section aria-label="用药事件标记" style={{ marginTop: 14 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '4px 10px' }}>
        <h3 style={{ margin: 0, fontSize: 'var(--fs-h2)' }}>用药事件标记</h3>
        <span className="hint">
          {list.length ? `当前范围 ${list.length} 条` : '当前范围暂无事件'}
          {outsideCount ? ` · 范围外另有 ${outsideCount} 条` : ''}
        </span>
      </div>

      {list.length === 0 ? (
        <p className="hint" style={{ margin: '6px 0 0' }}>
          当前时间范围内没有用药开始、停止或剂量变化事件。
        </p>
      ) : (
        <>
          {bounds && (
            <div style={{ margin: '10px 18px 2px' }}>
              <div style={{ position: 'relative', height: 56 }} aria-label="用药事件时间轴">
                <div
                  style={{
                    position: 'absolute',
                    left: 0,
                    right: 0,
                    top: 28,
                    height: 2,
                    background: 'var(--line-soft, #E2DDD0)',
                  }}
                />
                {placed.markers.map(({ event, pct }, index) => {
                  const color = medEventTypeColor(event.type);
                  const top = index % 2 === 0 ? 6 : 30;
                  const tip = [
                    event.date,
                    medEventTypeLabel(event.type),
                    event.medName,
                    event.dose ? `剂量 ${event.dose}` : '',
                    event.note ? `备注：${event.note}` : '',
                  ].filter(Boolean).join(' · ');
                  return (
                    <span
                      key={`${event.id}-${index}`}
                      title={tip}
                      aria-label={tip}
                      style={{
                        position: 'absolute',
                        left: `${pct}%`,
                        top,
                        transform: 'translateX(-50%)',
                        display: 'inline-flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: 2,
                      }}
                    >
                      <span
                        style={{
                          minWidth: 18,
                          height: 16,
                          padding: '0 4px',
                          borderRadius: 8,
                          background: color,
                          color: '#fff',
                          fontSize: 10,
                          lineHeight: '16px',
                          textAlign: 'center',
                          fontWeight: 600,
                        }}
                      >
                        {index + 1}
                      </span>
                      <span style={{ width: 2, height: 8, background: color }} />
                    </span>
                  );
                })}
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'var(--ink-4)' }}>
                <span>{bounds.start}</span>
                <span>{bounds.end}</span>
              </div>
            </div>
          )}
          <ol style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {list.map((event, index) => (
              <li
                key={`${event.id}-${index}`}
                style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '2px 8px', fontSize: 12.5 }}
              >
                <span
                  style={{
                    width: 18,
                    height: 18,
                    borderRadius: 9,
                    background: medEventTypeColor(event.type),
                    color: '#fff',
                    fontSize: 10,
                    lineHeight: '18px',
                    textAlign: 'center',
                    flex: 'none',
                  }}
                >
                  {index + 1}
                </span>
                <span style={{ color: 'var(--ink-3)', whiteSpace: 'nowrap' }}>{event.date}</span>
                <span style={{ color: medEventTypeColor(event.type), fontWeight: 600 }}>
                  {medEventTypeLabel(event.type)}
                </span>
                <span>{event.medName}</span>
                {event.dose ? <span style={{ color: 'var(--ink-3)' }}>剂量 {event.dose}</span> : null}
                {event.note ? <span style={{ color: 'var(--ink-4)' }}>备注：{event.note}</span> : null}
              </li>
            ))}
          </ol>
        </>
      )}

      <p className="metric-chart-note hint" style={{ margin: '6px 0 0' }}>
        用药事件来自用药记录，仅标注开始、停止与剂量变化的日期位置；不判断与指标变化存在关联，也不外推医学结论。
      </p>
    </section>
  );
}
