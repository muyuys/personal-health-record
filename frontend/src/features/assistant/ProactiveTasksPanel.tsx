// AI 主动整理任务入口（6 大快捷任务）+ 本机年度健康报告生成器（无需调用模型即可汇总，支持复制与打印）。
import { useMemo, useState } from 'react';
import { useStore } from '../../store/useStore';
import { useModal } from '../../components/Modal';
import { AI_QUICK_TASKS, buildQuickTaskPrompt, type AiQuickTaskId, type QuickTaskPayload } from './aiQuickTasks';
import { availableReportYears, buildAnnualHealthReport, formatAnnualReportMarkdown } from './annualReportModel';

export function ProactiveTasksPanel({
  onSelectTask,
}: {
  onSelectTask: (payload: QuickTaskPayload) => void;
}) {
  const { data } = useStore();
  const { toast } = useModal();
  const [annualOpen, setAnnualOpen] = useState(false);

  const years = useMemo(() => (data ? availableReportYears(data) : []), [data]);
  const [selectedYear, setSelectedYear] = useState('');
  const activeYear = selectedYear || years[0] || String(new Date().getFullYear());

  const annualReport = useMemo(
    () => (data && annualOpen ? buildAnnualHealthReport(data, activeYear) : null),
    [data, annualOpen, activeYear],
  );

  if (!data) return null;

  const triggerTask = (id: AiQuickTaskId) => {
    if (id === 'annual_report') {
      setAnnualOpen(true);
    }
    const payload = buildQuickTaskPrompt(id, data, { year: activeYear });
    onSelectTask(payload);
  };

  const copyMarkdown = async () => {
    if (!annualReport) return;
    const md = formatAnnualReportMarkdown(annualReport);
    try {
      await navigator.clipboard.writeText(md);
      toast(`已复制 ${annualReport.year} 年度健康报告（Markdown）`);
    } catch {
      toast('复制失败，请手动选中复制');
    }
  };

  return (
    <section className="card" style={{ padding: 'var(--sp-3)', marginBottom: 12 }}>
      <div className="card-head" style={{ margin: '0 0 8px' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 15 }}>主动整理任务入口</h2>
          <p className="hint" style={{ margin: '2px 0 0' }}>点击填入对应提问与真实档案引用，不会自动发送或擅自修改档案。</p>
        </div>
        <button type="button" className="btn btn-secondary btn-mini" onClick={() => setAnnualOpen((v) => !v)}>
          {annualOpen ? '收起年度报告' : '年度健康报告'}
        </button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 8 }}>
        {AI_QUICK_TASKS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => triggerTask(t.id)}
            style={{
              textAlign: 'left',
              padding: '8px 10px',
              borderRadius: 8,
              border: '1px solid var(--line-soft)',
              background: 'var(--bg-sunken)',
              cursor: 'pointer',
            }}
          >
            <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--ink-1)' }}>{t.title}</div>
            <div className="hint" style={{ margin: '2px 0 0', fontSize: 11.5 }}>{t.desc}</div>
          </button>
        ))}
      </div>

      {annualOpen && annualReport && (
        <div style={{ marginTop: 12, padding: 12, borderRadius: 8, background: 'var(--bg-sunken)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <b>{annualReport.year} 年度健康报告</b>
              {years.length > 0 && (
                <select value={activeYear} onChange={(e) => setSelectedYear(e.target.value)}>
                  {years.map((y) => <option key={y} value={y}>{y} 年</option>)}
                </select>
              )}
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="btn btn-primary btn-mini" onClick={() => void copyMarkdown()}>复制 Markdown</button>
              <button type="button" className="btn btn-secondary btn-mini" onClick={() => window.print()}>打印</button>
            </div>
          </div>

          <p style={{ margin: '0 0 8px', fontSize: 13 }}>
            全年就诊 <b>{annualReport.visitCount}</b> 次 · 报告 <b>{annualReport.reportCount}</b> 份 · 检验 <b>{annualReport.labCount}</b> 项 · 异常指标 <b>{annualReport.abnormalLabs.length}</b> 项 · 缺原件报告 <b>{annualReport.missingOriginalReports.length}</b> 份
          </p>

          {annualReport.abnormalLabs.length > 0 && (
            <div style={{ marginBottom: 8 }}>
              <b style={{ fontSize: 12.5 }}>异常检验摘录（保留原始单位）：</b>
              <ul style={{ margin: '4px 0 0', paddingLeft: 18, fontSize: 12 }}>
                {annualReport.abnormalLabs.slice(0, 10).map((l, idx) => (
                  <li key={idx}>
                    {l.date} {l.name}：{l.valueText} {l.unit} {l.flag ? `(${l.flag})` : ''}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {annualReport.medications.length > 0 && (
            <div>
              <b style={{ fontSize: 12.5 }}>相关用药记录（{annualReport.medications.length}）：</b>
              <p className="hint" style={{ margin: '4px 0 0' }}>
                {annualReport.medications.map((m) => `${m.name}（${m.status}${m.period ? ` · ${m.period}` : ''}）`).join('；')}
              </p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
