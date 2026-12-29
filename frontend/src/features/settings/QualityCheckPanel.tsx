// 档案质量检查面板（Task 040 阶段 9）：设置 → 常规内手动触发。
// 只读当前成员本地快照；附件只核对同源 /files/ 路径；结果给出记录、来源与可核对位置；
// 对疑似重复/复测只做提示，不自动修改任何记录。
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Snapshot } from '../../api/types';
import { getActiveProfile } from '../../api/profile';
import { getWorkspace } from '../../api/runtime';
import {
  QUALITY_CATEGORIES,
  qualityCategoryLabel,
  runQualityCheck,
  type AttachmentCheckResult,
  type QualityCategory,
  type QualityCheckResult,
  type QualityFinding,
} from './QualityCheck';
import { DataGovernancePanel } from './DataGovernancePanel';

interface Props {
  data: Snapshot | null;
  memberLabel: string;
}

function formatTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function attachmentStateLabel(state: AttachmentCheckResult['state']): string {
  if (state === 'ok') return '通过';
  if (state === 'broken') return '失效/无效';
  if (state === 'unverified') return '未能确认';
  return '未检查';
}

function recordKindLabel(kind: QualityFinding['records'][number]['kind']): string {
  if (kind === 'visit') return '就诊';
  if (kind === 'report') return '报告';
  return '检验';
}

function FindingCard({ finding }: { finding: QualityFinding }) {
  const needsCheck = finding.severity === 'check';
  return (
    <article
      style={{
        border: '1px solid var(--line, #dfe4db)',
        borderRadius: 10,
        padding: '12px 14px',
        background: 'var(--bg-card, #fff)',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        minWidth: 0,
      }}
    >
      <header style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0 }}>
        <span className={'chip ' + (needsCheck ? 'warn' : 'mute')} style={{ flexShrink: 0 }}>
          {qualityCategoryLabel(finding.category)}
        </span>
        <b style={{ fontSize: 14, color: 'var(--ink-1, #202820)', overflowWrap: 'anywhere', minWidth: 0 }}>
          {finding.title}
        </b>
        <span className="hint" style={{ margin: 0 }}>{needsCheck ? '建议核对' : '提示'}</span>
      </header>
      <p style={{ margin: 0, fontSize: 13, lineHeight: 1.7, color: 'var(--ink-2, #394339)', overflowWrap: 'anywhere' }}>
        {finding.summary}
      </p>
      {finding.hint ? (
        <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.7, color: 'var(--ink-4, #687168)', overflowWrap: 'anywhere' }}>
          {finding.hint}
        </p>
      ) : null}
      <div style={{ minWidth: 0 }}>
        <p className="hint" style={{ margin: '0 0 4px' }}>具体记录（{finding.records.length}）</p>
        <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {finding.records.map((rec, index) => (
            <li
              key={`${rec.kind}:${rec.id}:${index}`}
              style={{
                fontSize: 12.5,
                lineHeight: 1.65,
                color: 'var(--ink-2, #394339)',
                overflowWrap: 'anywhere',
                wordBreak: 'break-word',
              }}
            >
              <b>{recordKindLabel(rec.kind)}：</b>{rec.title}
              {rec.detail ? <span style={{ color: 'var(--ink-4, #687168)' }}>（{rec.detail}）</span> : null}
              <span style={{ display: 'block', color: 'var(--ink-4, #687168)' }}>
                来源：{rec.source}
                {rec.location ? ` · 核对：${rec.location}` : ''}
                {rec.href ? (
                  <> · <a href={rec.href} className="link-btn" style={{ color: 'var(--pine-2, #2F6B57)', textDecoration: 'underline' }}>打开核对</a></>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <p className="hint" style={{ margin: 0, overflowWrap: 'anywhere' }}>
        数据来源：{finding.source}
        {finding.location ? ` · 可核对位置：${finding.location}` : ''}
        {finding.href ? (
          <> · <a href={finding.href} className="link-btn" style={{ color: 'var(--pine-2, #2F6B57)', textDecoration: 'underline' }}>前往核对</a></>
        ) : null}
      </p>
    </article>
  );
}

export function QualityCheckPanel({ data, memberLabel }: Props) {
  const [result, setResult] = useState<QualityCheckResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<'all' | QualityCategory>('all');
  const controllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      controllerRef.current?.abort();
    };
  }, []);

  const run = useCallback(async () => {
    if (!data) {
      setError('当前成员的档案尚未读取，暂时无法检查。');
      return;
    }
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setRunning(true);
    setError('');
    try {
      const workspace = getWorkspace();
      const env = {
        origin: typeof location !== 'undefined' ? location.origin : '',
        workspaceId: workspace?.id || '',
        profileId: getActiveProfile(),
      };
      const next = await runQualityCheck(data, env, {
        signal: controller.signal,
        memberLabel,
      });
      if (!mountedRef.current || controller.signal.aborted) return;
      setResult(next);
      setFilter('all');
    } catch (e) {
      if (!mountedRef.current || controller.signal.aborted) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mountedRef.current && controllerRef.current === controller) setRunning(false);
    }
  }, [data, memberLabel]);

  const findings = result?.findings || [];
  const counts = result?.counts;
  const attachments = result?.attachments || [];
  const visible = filter === 'all' ? findings : findings.filter((item) => item.category === filter);
  const stale = !!result && (result.snapshotVersion || '') !== (data?.snapshotVersion || '');
  const okCount = attachments.filter((item) => item.state === 'ok').length;
  const brokenCount = attachments.filter((item) => item.state === 'broken').length;
  const unverifiedCount = attachments.filter((item) => item.state === 'unverified').length;
  const skippedCount = attachments.filter((item) => item.state === 'skipped').length;

  return (
    <section
      className="settings-card"
      aria-label="档案质量检查"
      style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ minWidth: 0 }}>
          <h3 className="settings-section-title" style={{ margin: 0, fontSize: 15 }}>档案质量检查</h3>
          <p className="settings-help" style={{ margin: '4px 0 0' }}>
            当前成员「{memberLabel}」 · 手动触发 · 只读检查，不自动修改任何记录
          </p>
        </div>
        <button className="btn btn-primary" type="button" disabled={running || !data} onClick={() => void run()}>
          {running ? '检查中…' : result ? '重新检查' : '开始检查'}
        </button>
      </div>
      <p className="settings-help" style={{ margin: 0 }}>
        检查当前成员的疑似重复就诊、报告与检验，以及单位不一致、时间冲突、字段缺失和附件失效。只读取本机已加载的当前成员档案；
        附件仅核对同源 <code>/files/</code> 路径并带当前成员参数，不请求外部地址，不写入或修改任何记录。
      </p>
      {!data ? <p className="hint" role="status" style={{ margin: 0 }}>当前成员的档案尚未读取，暂时无法检查。</p> : null}
      {error ? <p className="notice notice--danger" role="alert" style={{ margin: 0 }}>{error}</p> : null}
      {!result && !running && data ? (
        <p className="hint" style={{ margin: 0 }}>
          尚未检查。点击「开始检查」后才会读取并核对；疑似重复或复测只作提示，需人工核对原始报告，不会自动合并、修改或删除。
        </p>
      ) : null}
      {running ? <p className="hint" role="status" style={{ margin: 0 }}>正在核对当前成员的记录与同源附件…</p> : null}
      {stale && result ? (
        <p className="notice" role="status" style={{ margin: 0 }}>档案已有更新，以下为上次检查结果，请点击「重新检查」。</p>
      ) : null}
      {result ? (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <span className="hint" style={{ margin: 0 }}>共 {findings.length} 项提示</span>
            {QUALITY_CATEGORIES.map((cat) => {
              const n = counts?.[cat.id] ?? 0;
              const on = filter === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setFilter(on ? 'all' : cat.id)}
                  style={{
                    border: '1px solid ' + (on ? 'var(--pine, #173f33)' : 'var(--line, #dfe4db)'),
                    background: on ? 'var(--pine, #173f33)' : 'var(--bg-card, #fff)',
                    color: on ? '#fff' : 'var(--ink-3, #394339)',
                    borderRadius: 999,
                    padding: '6px 10px',
                    fontSize: 12,
                    lineHeight: 1.4,
                    cursor: 'pointer',
                    minHeight: 32,
                    maxWidth: '100%',
                    whiteSpace: 'normal',
                    textAlign: 'left',
                  }}
                >
                  {cat.label} {n}
                </button>
              );
            })}
            {filter !== 'all' ? (
              <button type="button" className="btn-plain" style={{ fontSize: 12 }} onClick={() => setFilter('all')}>查看全部</button>
            ) : null}
          </div>
          <p className="hint" style={{ margin: 0 }}>
            附件核对：{attachments.length} 个附件（通过 {okCount}，失效/无效 {brokenCount}，未能确认 {unverifiedCount}，未检查 {skippedCount}）。
            {skippedCount ? ' 未检查项不是同源 /files/ 路径，未发起任何请求，也未判定为失效。' : ''}
          </p>
          {visible.length === 0 ? (
            <p className="hint" role="status" style={{ margin: 0 }}>
              {findings.length === 0
                ? '未发现可提示的问题。检查结果仅供整理参考，仍请以原始报告与医生解读为准。'
                : '该分类下没有提示项。'}
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
              {visible.map((finding) => <FindingCard key={finding.id} finding={finding} />)}
            </div>
          )}
          {attachments.length ? (
            <details style={{ minWidth: 0 }}>
              <summary className="hint" style={{ cursor: 'pointer', margin: 0 }}>附件核对明细（{attachments.length}）</summary>
              <ul style={{ margin: '8px 0 0', paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 6 }}>
                {attachments.map((item) => (
                  <li key={item.id} style={{ fontSize: 12.5, lineHeight: 1.6, overflowWrap: 'anywhere', minWidth: 0 }}>
                    <b>{attachmentStateLabel(item.state)}</b> · {item.reportLabel}
                    <span style={{ display: 'block', color: 'var(--ink-4, #687168)' }}>
                      附件：{item.displayRef} · 来源：{item.source} · {item.statusText}
                    </span>
                    {item.href ? (
                      <a href={item.href} className="link-btn" style={{ color: 'var(--pine-2, #2F6B57)', textDecoration: 'underline' }}>去报告核对</a>
                    ) : null}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          <p className="hint" style={{ margin: 0 }}>
            检查时间：{formatTime(result.checkedAt)}。本检查不会自动修改、合并或删除任何记录；疑似重复与复测请人工核对原始报告。
          </p>
        </>
      ) : null}
      <DataGovernancePanel data={data} />
    </section>
  );
}
