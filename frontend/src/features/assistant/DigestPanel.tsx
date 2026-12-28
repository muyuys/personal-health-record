// 阶段9：本地健康变化摘要面板（由助手页嵌入）。
// 只读当前档案快照：按选定年月生成月度/季度摘要，可复制用于就诊准备；AI 整理必须由用户明确确认后才会调用。
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/icons';
import { useStore } from '../../store/useStore';
import {
  AI_REF_LIMIT,
  buildAiPrompt,
  buildDigest,
  collectAiRefs,
  digestCounts,
  formatDigestSource,
  formatDigestText,
  makeDigestPeriod,
  resolveAiAvailability,
  type DigestEntry,
  type DigestMode,
  type DigestPeriod,
  type DigestResult,
  type MedDigestEntry,
} from './DigestCore';

const pad = (n: number) => String(n).padStart(2, '0');

async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 剪贴板 API 不可用时走下面的兼容方式
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function DigestBlock({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section style={{ marginTop: 14 }}>
      <h4 style={{ margin: '0 0 6px', fontSize: 13, color: 'var(--ink-2)' }}>
        {title}
        <span style={{ fontWeight: 400, color: 'var(--ink-4)', marginLeft: 6, fontSize: 12 }}>{count} 条</span>
      </h4>
      {children}
    </section>
  );
}

function EntryItem({ entry }: { entry: DigestEntry }) {
  return (
    <li style={{ marginBottom: 8 }}>
      <div style={{ fontSize: 13, color: 'var(--ink-2)', lineHeight: 1.6 }}>
        <b>{entry.dateLabel}</b> · {entry.title}
        {entry.uncertain ? (
          <span className="chip chip-sm" style={{ marginLeft: 6 }}>日期或信息不确定</span>
        ) : null}
      </div>
      <div style={{ fontSize: 12.5, color: 'var(--ink-3)', lineHeight: 1.6 }}>{entry.detail}</div>
      <div style={{ fontSize: 11.5, color: 'var(--ink-4)', lineHeight: 1.5 }}>来源：{formatDigestSource(entry.source)}</div>
    </li>
  );
}

const emptyNoteStyle = { margin: 0, fontSize: 12, color: 'var(--ink-4)' };

export function DigestPanel() {
  const { data, loading, error } = useStore();
  const uid = useId();
  const bodyId = `digest-body-${uid}`;
  const consentId = `digest-consent-${uid}`;

  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<DigestMode>('month');
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [month, setMonth] = useState(() => new Date().getMonth() + 1);

  const [copied, setCopied] = useState<'digest' | 'ai' | null>(null);
  const [copyError, setCopyError] = useState('');
  const copyTimer = useRef<number | undefined>(undefined);

  const [aiOpen, setAiOpen] = useState(false);
  const [aiStatus, setAiStatus] = useState<'idle' | 'loading' | 'ready' | 'unavailable'>('idle');
  const [aiMessage, setAiMessage] = useState('');
  const [aiModel, setAiModel] = useState('');
  const [aiConsent, setAiConsent] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState('');
  const [aiResult, setAiResult] = useState<{
    answer: string;
    model: string;
    sources: { date: string; label: string }[];
  } | null>(null);

  const period = useMemo<DigestPeriod | null>(() => {
    try {
      return makeDigestPeriod(year, month, mode);
    } catch {
      return null;
    }
  }, [year, month, mode]);

  const digest = useMemo<DigestResult | null>(() => {
    if (!period || !data) return null;
    return buildDigest(data, period);
  }, [data, period]);

  const counts = useMemo(() => (digest ? digestCounts(digest) : null), [digest]);
  const periodKey = period ? `${period.start}|${period.end}|${period.mode}` : '';

  // 期间切换后，不沿用上一期间的 AI 结果或确认状态
  useEffect(() => {
    setAiOpen(false);
    setAiConsent(false);
    setAiStatus('idle');
    setAiMessage('');
    setAiModel('');
    setAiError('');
    setAiResult(null);
    setAiBusy(false);
    setCopyError('');
  }, [periodKey]);

  useEffect(() => () => {
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
  }, []);

  const flashCopied = (key: 'digest' | 'ai') => {
    setCopied(key);
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(null), 1800);
  };

  const copyDigest = async () => {
    if (!digest) return;
    const ok = await writeClipboard(formatDigestText(digest));
    if (ok) {
      setCopyError('');
      flashCopied('digest');
    } else {
      setCopyError('复制失败，请手动选中摘要文字复制。');
    }
  };

  const copyAiAnswer = async () => {
    if (!aiResult?.answer) return;
    const ok = await writeClipboard(aiResult.answer);
    if (ok) flashCopied('ai');
    else setAiError('复制失败，请手动选中 AI 整理文字复制。');
  };

  const monthValue = `${year}-${pad(month)}`;
  const changeMonth = (value: string) => {
    const m = /^(\d{4})-(\d{2})$/.exec(value);
    if (!m) return;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    if (y >= 1900 && y <= 2200 && mo >= 1 && mo <= 12) {
      setYear(y);
      setMonth(mo);
    }
  };

  // 只检查当前档案的模型配置/可用性；不会发送摘要或调用聊天接口
  const openAiConfirm = async () => {
    if (!digest || aiBusy) return;
    setAiOpen(true);
    setAiConsent(false);
    setAiError('');
    setAiStatus('loading');
    setAiMessage('正在检查当前档案的 AI 模型是否可用…');
    setAiModel('');
    try {
      const status = await api.ai.status();
      let catalog: unknown = null;
      if (status && status.configured && !String(status.model || '').trim()) {
        try {
          catalog = await api.ai.models();
        } catch {
          // 模型列表读取失败时由 resolveAiAvailability 给出不可用提示
        }
      }
      const availability = resolveAiAvailability(status, catalog);
      setAiStatus(availability.available ? 'ready' : 'unavailable');
      setAiMessage(availability.message);
      setAiModel(availability.model);
    } catch (e) {
      setAiStatus('unavailable');
      setAiModel('');
      setAiMessage(e instanceof Error && e.message ? e.message : '读取 AI 模型状态失败，暂时无法使用 AI 整理。');
    }
  };

  // 唯一会外发档案上下文的入口：必须已有勾选确认且模型可用
  const confirmAiSend = async () => {
    if (!digest || !aiConsent || aiStatus !== 'ready' || aiBusy || !aiModel) return;
    setAiBusy(true);
    setAiError('');
    try {
      const refs = collectAiRefs(digest);
      const res = await api.ai.chat({
        question: buildAiPrompt(digest),
        model: aiModel,
        refs,
      });
      const answer = typeof res?.answer === 'string' ? res.answer : '';
      const sources = (Array.isArray(res?.sources) ? res.sources : []).map((s: unknown) => {
        const item = (s && typeof s === 'object' ? s : {}) as { date?: unknown; label?: unknown };
        return {
          date: typeof item.date === 'string' ? item.date : '',
          label: typeof item.label === 'string' ? item.label : '',
        };
      });
      setAiResult({
        answer,
        model: typeof res?.model === 'string' && res.model ? res.model : aiModel,
        sources,
      });
      setAiConsent(false);
      if (!answer.trim()) setAiError('AI 未返回整理内容，请稍后重试或直接复制本地摘要。');
    } catch (e) {
      setAiError(e instanceof Error && e.message ? e.message : 'AI 整理失败，请稍后重试。');
    } finally {
      setAiBusy(false);
    }
  };

  const renderMeds = (items: MedDigestEntry[]) => (
    <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
      {items.map((e) => <EntryItem key={e.id} entry={e} />)}
    </ul>
  );

  return (
    <section className="fold" aria-label="健康变化摘要" style={{ marginBottom: 12 }}>
      <button
        type="button"
        className="fold-head"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="fold-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Icon name="sparkle" />健康变化摘要 · 复诊准备
        </span>
        <span className="fold-note">本地生成 · 月度/季度 · 可复制 · 可选 AI 整理（需确认）</span>
        <span className="fold-caret"><Icon name="chevron" /></span>
      </button>

      <div className="fold-body" id={bodyId} hidden={!open}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end', paddingTop: 10 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--ink-4)' }}>
            选定年月
            <input
              type="month"
              aria-label="选定年月"
              value={monthValue}
              min="1900-01"
              max="2200-12"
              disabled={aiBusy}
              onChange={(e) => changeMonth(e.target.value)}
              style={{ padding: '6px 8px', border: '1px solid var(--line)', borderRadius: 'var(--r-sm, 6px)', background: 'var(--bg-card)', color: 'var(--ink-2)', fontSize: 13 }}
            />
          </label>
          <div className="segmented" role="group" aria-label="汇总周期">
            <button
              type="button"
              className={mode === 'month' ? 'on' : ''}
              aria-pressed={mode === 'month'}
              disabled={aiBusy}
              onClick={() => setMode('month')}
            >
              月度
            </button>
            <button
              type="button"
              className={mode === 'quarter' ? 'on' : ''}
              aria-pressed={mode === 'quarter'}
              disabled={aiBusy}
              onClick={() => setMode('quarter')}
            >
              季度
            </button>
          </div>
          {period ? (
            <span className="hint" style={{ fontSize: 12, paddingBottom: 6 }}>
              期间：{period.start} 至 {period.end}（{period.label} · {period.modeLabel}）
              {mode === 'quarter' ? '；季度按所选年月所在季度汇总' : ''}
            </span>
          ) : null}
        </div>

        {loading && !data ? <p className="hint" role="status" style={{ marginTop: 10 }}>正在读取当前档案…</p> : null}
        {error && !data ? <div className="notice notice--danger" role="alert" style={{ marginTop: 10 }}>读取档案失败：{error}</div> : null}
        {!data && !loading && !error ? <p className="hint" style={{ marginTop: 10 }}>当前没有可用的档案快照。</p> : null}

        {digest && period && counts ? (
          <>
            <div style={{ marginTop: 12, padding: '10px 12px', borderRadius: 'var(--r-sm, 8px)', background: 'var(--bg-sunken, #f4f6f1)', border: '1px solid var(--line)' }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink-2)' }}>
                {period.label} · 本地健康变化摘要
              </div>
              <div style={{ fontSize: 12, color: 'var(--ink-4)', marginTop: 2 }}>
                时间范围：{period.start} 至 {period.end}（{period.modeLabel}）
              </div>
              <div style={{ fontSize: 12, color: 'var(--ink-3)', marginTop: 4, lineHeight: 1.6 }}>
                仅汇总已记录内容，不做医学判断；空白/未记录不等于正常或无异常。每条均标注日期、记录类型与记录 ID，可回查原始记录。
              </div>
              <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12, color: 'var(--ink-4)', lineHeight: 1.6 }}>
                {digest.notes.map((note, i) => <li key={i}>{note}</li>)}
              </ul>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginTop: 10 }}>
              <button type="button" className="btn btn-primary" disabled={!digest} onClick={() => void copyDigest()}>
                {copied === 'digest' ? '已复制摘要' : '复制摘要'}
              </button>
              {copyError ? <span role="alert" style={{ fontSize: 12, color: 'var(--st-danger, #B4553F)' }}>{copyError}</span> : null}
            </div>

            <DigestBlock title="一、复诊问题清单" count={digest.questions.length}>
              {digest.questions.length ? (
                <ol style={{ margin: 0, paddingLeft: 20, fontSize: 12.5, color: 'var(--ink-2)', lineHeight: 1.65 }}>
                  {digest.questions.map((q) => (
                    <li key={q.id} style={{ marginBottom: 6 }}>
                      {q.text}
                      <div style={{ fontSize: 11.5, color: 'var(--ink-4)', lineHeight: 1.5 }}>依据：{formatDigestSource(q.source)}</div>
                    </li>
                  ))}
                </ol>
              ) : (
                <p style={emptyNoteStyle}>本期未生成可核对来源的问题；空白不代表没有需要向医生咨询的情况。</p>
              )}
            </DigestBlock>

            <DigestBlock title="二、近期症状" count={digest.symptoms.length}>
              {digest.symptoms.length ? (
                <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                  {digest.symptoms.map((e) => <EntryItem key={e.id} entry={e} />)}
                </ul>
              ) : (
                <p style={emptyNoteStyle}>本期未记录症状；未记录不等于没有症状。</p>
              )}
            </DigestBlock>

            <DigestBlock title="三、就诊记录" count={digest.visits.length}>
              {digest.visits.length ? (
                <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                  {digest.visits.map((e) => <EntryItem key={e.id} entry={e} />)}
                </ul>
              ) : (
                <p style={emptyNoteStyle}>本期未记录就诊。</p>
              )}
            </DigestBlock>

            <DigestBlock title="四、检验变化" count={counts.labItems}>
              {digest.labs.length ? (
                digest.labs.map((group) => (
                  <div key={group.key} style={{ marginBottom: 10 }}>
                    <div style={{ fontSize: 13, color: 'var(--ink-2)', fontWeight: 600 }}>
                      {group.name}{group.unit ? `（${group.unit}）` : ''}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--ink-3)', lineHeight: 1.6, margin: '2px 0 4px' }}>
                      {group.changeNote}
                    </div>
                    <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                      {group.entries.map((e) => (
                        <li key={e.id} style={{ marginBottom: 6 }}>
                          <div style={{ fontSize: 12.5, color: 'var(--ink-2)', lineHeight: 1.6 }}>
                            <b>{e.dateLabel}</b> · {e.detail}
                            {e.abnormal ? (
                              <span className="chip chip-sm" style={{ marginLeft: 6 }}>报告有异常/超出范围提示</span>
                            ) : e.needsCheck ? (
                              <span className="chip chip-sm" style={{ marginLeft: 6 }}>需核对</span>
                            ) : null}
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--ink-4)', lineHeight: 1.5 }}>来源：{formatDigestSource(e.source)}</div>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))
              ) : (
                <p style={emptyNoteStyle}>本期未记录检验结果；未记录不等于没有异常。</p>
              )}
            </DigestBlock>

            <DigestBlock title="五、用药变化" count={digest.medications.length}>
              {digest.medications.length ? renderMeds(digest.medications) : (
                <p style={emptyNoteStyle}>本期未记录用药变化；未记录不等于没有用药。</p>
              )}
            </DigestBlock>

            <DigestBlock title="六、复诊提醒 / 待办" count={digest.todos.length}>
              {digest.todos.length ? (
                <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                  {digest.todos.map((e) => <EntryItem key={e.id} entry={e} />)}
                </ul>
              ) : (
                <p style={emptyNoteStyle}>本期未列相关未完成待办。</p>
              )}
            </DigestBlock>

            <div style={{ marginTop: 16, padding: '10px 12px', border: '1px solid var(--line)', borderRadius: 'var(--r-md, 10px)', background: 'var(--bg-card)' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, justifyContent: 'space-between' }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink-2)' }}>可选：调用已有 AI 问答进一步整理</div>
                {!aiOpen ? (
                  <button type="button" className="btn btn-ghost" disabled={!digest || aiBusy} onClick={() => void openAiConfirm()}>
                    <Icon name="sparkle" />用 AI 问答进一步整理（需确认）
                  </button>
                ) : null}
              </div>
              <p className="hint" style={{ margin: '6px 0 0', fontSize: 12 }}>
                不会自动外发任何档案内容；只有你在下方明确勾选并确认后，才会调用当前档案已配置且可用的 AI 模型。
              </p>

              {aiOpen ? (
                <div style={{ marginTop: 10 }}>
                  {aiStatus === 'loading' ? (
                    <p className="hint" role="status" style={{ margin: 0, fontSize: 12.5 }}>{aiMessage || '正在检查模型是否可用…'}</p>
                  ) : null}
                  {aiStatus === 'unavailable' ? (
                    <div className="notice notice--warn" role="alert" style={{ marginTop: 4 }}>
                      {aiMessage || '当前没有可用的 AI 模型，无法调用 AI 整理。'}
                      <div style={{ marginTop: 4 }}>
                        <button type="button" className="btn-plain" onClick={() => void openAiConfirm()}>重新检查</button>
                        {' '}
                        <button type="button" className="btn-plain" onClick={() => { setAiOpen(false); setAiConsent(false); }}>收起</button>
                      </div>
                    </div>
                  ) : null}
                  {aiStatus === 'ready' ? (
                    <div style={{ padding: '10px 12px', border: '1px solid var(--line)', borderRadius: 'var(--r-sm, 8px)', background: 'var(--bg-sunken, #f4f6f1)' }}>
                      <div role="note" style={{ fontSize: 12.5, color: 'var(--ink-2)', lineHeight: 1.65 }}>
                        <b>发送前请确认：</b>点击下方确认按钮后，会把当前档案所选期间（{period.start} 至 {period.end}）的本地摘要（复诊问题 {counts.questions} 条、症状 {counts.symptoms} 条、就诊 {counts.visits} 条、检验 {counts.labGroups} 组/{counts.labItems} 条、用药 {counts.medications} 条、待办 {counts.todos} 条，含日期、来源与记录 ID）以及最多 {AI_REF_LIMIT} 条相关记录引用发送给模型「{aiModel}」整理。相关档案上下文会发送到该模型服务，请确认后再继续。
                      </div>
                      <label htmlFor={consentId} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, marginTop: 8, fontSize: 12.5, color: 'var(--ink-2)', cursor: aiBusy ? 'default' : 'pointer' }}>
                        <input
                          id={consentId}
                          type="checkbox"
                          checked={aiConsent}
                          disabled={aiBusy}
                          onChange={(e) => setAiConsent(e.target.checked)}
                          style={{ marginTop: 3 }}
                        />
                        <span>我已知晓并同意将上述本期摘要及相关档案上下文发送给该 AI 模型整理</span>
                      </label>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10, alignItems: 'center' }}>
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={!aiConsent || aiBusy}
                          onClick={() => void confirmAiSend()}
                        >
                          {aiBusy ? '正在发送并整理…' : '确认发送并整理'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          disabled={aiBusy}
                          onClick={() => { setAiOpen(false); setAiConsent(false); setAiError(''); }}
                        >
                          取消
                        </button>
                        <span className="hint" style={{ fontSize: 12 }}>模型：{aiModel}</span>
                      </div>
                    </div>
                  ) : null}
                  {aiError ? <div className="notice notice--danger" role="alert" style={{ marginTop: 8 }}>{aiError}</div> : null}
                </div>
              ) : null}

              {aiResult ? (
                <div style={{ marginTop: 12 }} aria-label="AI 整理结果">
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink-2)' }}>
                      AI 整理结果
                      <span style={{ fontWeight: 400, color: 'var(--ink-4)', fontSize: 12, marginLeft: 6 }}>模型：{aiResult.model}</span>
                    </div>
                    {aiResult.answer ? (
                      <button type="button" className="btn btn-ghost" onClick={() => void copyAiAnswer()}>
                        {copied === 'ai' ? '已复制' : '复制 AI 整理'}
                      </button>
                    ) : null}
                  </div>
                  <div style={{ marginTop: 6, padding: '10px 12px', border: '1px solid var(--line)', borderRadius: 'var(--r-sm, 8px)', background: 'var(--bg-card)', whiteSpace: 'pre-wrap', fontSize: 13, color: 'var(--ink-2)', lineHeight: 1.7 }}>
                    {aiResult.answer || 'AI 未返回整理内容。'}
                  </div>
                  {aiResult.sources.length ? (
                    <details style={{ marginTop: 6 }}>
                      <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--ink-4)' }}>
                        AI 引用来源 · {aiResult.sources.length} 条
                      </summary>
                      <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12, color: 'var(--ink-4)', lineHeight: 1.6 }}>
                        {aiResult.sources.map((s, i) => (
                          <li key={i}>{[s.date, s.label].filter(Boolean).join(' · ') || '未标注来源'}</li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                  <p className="hint" style={{ margin: '6px 0 0', fontSize: 12 }}>
                    AI 结果仅作整理参考，可能不准确，不构成医学判断；请与上方本地摘要、原始报告和医生意见核对。
                  </p>
                </div>
              ) : null}
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}
