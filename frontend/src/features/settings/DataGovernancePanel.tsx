// 数据质量治理工具箱：重复检验合并预览、缺失日期/医院集中补录（带修改前后对比）、异常单位集中修正。
import { useMemo, useState } from 'react';
import type { Snapshot } from '../../api/types';
import { api } from '../../api/client';
import { useStore } from '../../store/useStore';
import { useModal } from '../../components/Modal';
import { showWriteError } from '../../lib/writeFeedback';
import {
  applyReportMetaPatch,
  buildUnitFixPlan,
  findDuplicateLabGroups,
  findMissingReportFields,
  findUnlinkedReports,
} from './qualityFixer';

export function DataGovernancePanel({ data }: { data: Snapshot | null }) {
  const { reload } = useStore();
  const { confirm, toast } = useModal();
  const [busy, setBusy] = useState(false);
  const [patches, setPatches] = useState<Record<string, { date?: string; hospital?: string; title?: string }>>({});
  const [fromUnit, setFromUnit] = useState('');
  const [toUnit, setToUnit] = useState('');

  const reports = data?.reports ?? [];
  const visits = data?.visits ?? [];
  const labs = data?.labs ?? [];

  const missingReports = useMemo(() => findMissingReportFields(reports), [reports]);
  const unlinkedReports = useMemo(() => findUnlinkedReports(reports, visits), [reports, visits]);
  const duplicateGroups = useMemo(() => findDuplicateLabGroups(labs), [labs]);
  const metaPlan = useMemo(() => applyReportMetaPatch(reports, patches), [reports, patches]);
  const unitPlan = useMemo(
    () => (fromUnit.trim() && toUnit.trim() ? buildUnitFixPlan(labs, fromUnit.trim(), toUnit.trim()) : null),
    [labs, fromUnit, toUnit],
  );

  if (!data) return null;

  const mergeDuplicates = async () => {
    if (!duplicateGroups.length || busy) return;
    const removeIds = new Set(duplicateGroups.flatMap((g) => g.duplicates.map((d) => d.id)));
    const ok = await confirm({
      title: `合并清理 ${removeIds.size} 条重复检验？`,
      message: `将保留每组的首条记录，移除 ${removeIds.size} 条完全重复项。修改前会自动生成本机回退点，随时可恢复。`,
      confirmText: '确认清理',
      cancelText: '取消',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.putTable('labs', labs.filter((l) => !removeIds.has(l.id)), data.snapshotVersion);
      await reload();
      toast(`已清理 ${removeIds.size} 条重复检验`);
    } catch (e) {
      showWriteError(e);
    } finally {
      setBusy(false);
    }
  };

  const applyMissingPatches = async () => {
    if (!metaPlan.changes.length || busy) return;
    setBusy(true);
    try {
      await api.putTable('reports', metaPlan.next, data.snapshotVersion);
      await reload();
      setPatches({});
      toast(`已集中补录 ${metaPlan.changes.length} 处报告字段`);
    } catch (e) {
      showWriteError(e);
    } finally {
      setBusy(false);
    }
  };

  const applyUnitFix = async () => {
    if (!unitPlan || !unitPlan.changes.length || busy) return;
    setBusy(true);
    try {
      await api.putTable('labs', unitPlan.next, data.snapshotVersion);
      await reload();
      toast(`已修正 ${unitPlan.changes.length} 条检验单位（${fromUnit} → ${toUnit}）`);
      setFromUnit('');
      setToUnit('');
    } catch (e) {
      showWriteError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card" style={{ padding: 'var(--sp-3)', marginTop: 12 }}>
      <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>数据质量治理工具箱</h3>
      <p className="hint" style={{ margin: '0 0 10px' }}>
        所有批量治理修改均展示前后差异预览，并在写入前自动生成回退点，可在「恢复历史」中随时恢复。
      </p>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ padding: 10, borderRadius: 8, background: 'var(--bg-sunken)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <b>1. 重复检验记录合并预览（{duplicateGroups.length} 组）</b>
            {duplicateGroups.length > 0 && (
              <button type="button" className="btn btn-primary btn-mini" disabled={busy} onClick={() => void mergeDuplicates()}>
                合并清理重复项
              </button>
            )}
          </div>
          {duplicateGroups.length === 0 ? (
            <p className="hint" style={{ margin: '4px 0 0' }}>未发现完全重复的检验记录。</p>
          ) : (
            <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12 }}>
              {duplicateGroups.slice(0, 8).map((g) => <li key={g.key}>{g.summary}</li>)}
            </ul>
          )}
        </div>

        <div style={{ padding: 10, borderRadius: 8, background: 'var(--bg-sunken)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <b>2. 缺失日期 / 医院报告集中补录（{missingReports.length} 份）</b>
            {metaPlan.changes.length > 0 && (
              <button type="button" className="btn btn-primary btn-mini" disabled={busy} onClick={() => void applyMissingPatches()}>
                应用 {metaPlan.changes.length} 处修改
              </button>
            )}
          </div>
          {missingReports.length === 0 ? (
            <p className="hint" style={{ margin: '4px 0 0' }}>所有报告的日期、医院和标题均已完整。</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
              {missingReports.slice(0, 8).map(({ report, missing }) => (
                <div key={report.id} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', fontSize: 12.5 }}>
                  <span style={{ minWidth: 120 }}><b>{report.title || '未命名'}</b>（缺：{missing.join('/')}）</span>
                  {missing.includes('date') && (
                    <input type="date" value={patches[report.id]?.date ?? ''} onChange={(e) => setPatches((p) => ({ ...p, [report.id]: { ...p[report.id], date: e.target.value } }))} />
                  )}
                  {missing.includes('hospital') && (
                    <input placeholder="补录医院" value={patches[report.id]?.hospital ?? ''} onChange={(e) => setPatches((p) => ({ ...p, [report.id]: { ...p[report.id], hospital: e.target.value } }))} />
                  )}
                </div>
              ))}
            </div>
          )}
          {metaPlan.changes.length > 0 && (
            <p className="hint" style={{ margin: '6px 0 0' }}>
              修改前后对比：{metaPlan.changes.slice(0, 4).map((c) => `${c.label}.${c.field}: ${c.before || '空'} → ${c.after}`).join('；')}
            </p>
          )}
        </div>

        <div style={{ padding: 10, borderRadius: 8, background: 'var(--bg-sunken)' }}>
          <b>3. 异常单位集中修正（仅限等价拼写归一化）</b>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 6, alignItems: 'center' }}>
            <input placeholder="原单位（如 umol/L）" value={fromUnit} onChange={(e) => setFromUnit(e.target.value)} />
            <span>→</span>
            <input placeholder="目标单位（如 μmol/L）" value={toUnit} onChange={(e) => setToUnit(e.target.value)} />
            <button type="button" className="btn btn-primary btn-mini" disabled={busy || !unitPlan?.changes.length || Boolean(unitPlan?.blockedReason)} onClick={() => void applyUnitFix()}>
              修正 {unitPlan?.changes.length ?? 0} 条
            </button>
          </div>
          {unitPlan?.blockedReason && (
            <p className="hint" role="alert" style={{ margin: '6px 0 0', color: '#B4553F' }}>
              已阻止：{unitPlan.blockedReason}
            </p>
          )}
          {unitPlan && unitPlan.changes.length > 0 && (
            <p className="hint" style={{ margin: '6px 0 0' }}>
              预览：{unitPlan.changes.slice(0, 4).map((c) => `${c.label}: ${c.before} → ${c.after}`).join('；')}
            </p>
          )}
        </div>

        <div style={{ padding: 10, borderRadius: 8, background: 'var(--bg-sunken)' }}>
          <b>4. 未关联就诊的报告（{unlinkedReports.length} 份）</b>
          <p className="hint" style={{ margin: '4px 0 0' }}>
            {unlinkedReports.length === 0 ? '所有报告均已关联就诊。' : unlinkedReports.slice(0, 6).map((r) => `${r.date || '无日期'} ${r.title || '报告'}`).join('；')}
          </p>
        </div>
      </div>
    </section>
  );
}
