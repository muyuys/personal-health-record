// AI 健康问答：结合当前档案已保存的记录提问，回答可核对来源。
// 回答与来源均按安全文本渲染；引用编号只认后端返回的真实 sources[].ref。
import { useEffect, useMemo, useRef, useState } from 'react';
import { useHead } from '../../components/head';
import { Icon } from '../../components/icons';
import { api } from '../../api/client';
import { getActiveProfile, switchProfile } from '../../api/profile';
import { getWorkspace } from '../../api/runtime';
import { DigestPanel } from './DigestPanel';
import { ProactiveTasksPanel } from './ProactiveTasksPanel';
import { getPrivacyState } from '../common/privacyMode';
import type { QuickTaskPayload } from './aiQuickTasks';
import {
  AI_SOURCE_KINDS,
  AnswerWithSources,
  SourceCard,
  SourceDetail,
  countUnverifiedCitations,
  verifiedSources,
  type AiSource,
} from './SourceTrace';

const pad = (n: number) => String(n).padStart(2, '0');
const clock = (at?: number) => { const d = new Date(Number(at) || Date.now()); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const shortModel = (id: string) => String(id || '选择模型').split('/').pop()!.replace(/^glm-/i, 'GLM ').replace(/^gpt-/i, 'GPT ').replace(/^deepseek-/i, 'DeepSeek ').replace(/-flash$/i, ' Flash');
const SUGGESTIONS = ['这个档案里有哪些数据？', '最近有哪些检验结果需要核对？', '帮我整理下次复诊需要带的资料。'];

function consentStorageKey(profileId: string): string {
  let workspaceId = '';
  try { workspaceId = getWorkspace()?.id || ''; } catch { /* ignore */ }
  return `health-ai-context-consent-v1:${encodeURIComponent(workspaceId)}:${encodeURIComponent(profileId)}`;
}

function readConsent(key: string): boolean {
  try { return localStorage.getItem(key) === '1'; } catch { return false; }
}

function saveConsent(key: string): void {
  try { localStorage.setItem(key, '1'); } catch { /* ignore */ }
}

interface Msg { id?: string; question: string; answer: string; sources?: any[]; model?: string; createdAt?: number }
interface SlashItem { type: 'cmd' | 'ref'; name?: string; ref?: any; title: string; hint: string; searchText: string }
interface PickedRef { kind: string; id: string; label: string; date: string }
interface PendingSend { question: string; model: string; refs: PickedRef[] }

export function AssistantView({ go }: { go: (to: string) => void }) {
  const { setHead } = useHead();
  const [status, setStatus] = useState<any>(null);
  const [models, setModels] = useState<any[]>([]);
  const [model, setModel] = useState('');
  const [refs, setRefs] = useState<any[]>([]);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [picked, setPicked] = useState<{ kind: string; id: string; label: string; date: string }[]>([]);
  const [showSlash, setShowSlash] = useState(false);
  const [slashIdx, setSlashIdx] = useState(0);
  const [members, setMembers] = useState<any[]>([]);
  const [activeId] = useState(getActiveProfile());
  const [contextConsented, setContextConsented] = useState(() => readConsent(consentStorageKey(getActiveProfile())));
  const [pendingSend, setPendingSend] = useState<PendingSend | null>(null);
  const [activeSource, setActiveSource] = useState<{ msgKey: string; ref: string } | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const slashListRef = useRef<HTMLDivElement>(null);
  const modelSearchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setHead({ title: 'AI 健康问答', sub: '结合已保存的健康记录整理信息，回答可核对来源' });
    void (async () => {
      try {
        const [st, hist, cat, rf] = await Promise.all([
          api.ai.status(), api.ai.history(), api.ai.models(),
          api.ai.refs().catch(() => ({ refs: [] })),
        ]);
        setStatus(st);
        setModels(cat?.models || []);
        setModel((cat?.models || []).some((m: any) => m.id === st.model) ? st.model : (cat?.models?.[0]?.id || st.model));
        setRefs(rf.refs || []);
        setMessages(hist.messages || []);
        api.ai.profiles().then((p) => setMembers(p.profiles || [])).catch(() => {});
      } catch (e: any) { setNotice(e?.message || '读取问答失败'); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages, busy]);

  const configured = !!status?.configured;
  const activeName = (members.find((m) => m.id === activeId)?.name) || (activeId === 'default' ? '我的档案' : '成员档案');
  const consentKey = useMemo(() => consentStorageKey(activeId), [activeId]);
  const isCommand = (t: string) => /^\/\s*(reset|clear|清空)\s*$/i.test(t.trim());

  const slashMatch = /(?:^|[\s\n])\/([^\s\n]*)$/.exec(question);
  const slashTerm = slashMatch ? slashMatch[1].trim().toLowerCase() : '';

  const slashItems = useMemo<SlashItem[]>(() => {
    const items: SlashItem[] = [
      { type: 'cmd', name: 'reset', title: '/reset', hint: '清空问答记录', searchText: 'reset clear /reset 清空问答记录' },
    ];
    refs.forEach((r) => {
      const kindLabel = AI_SOURCE_KINDS[r.kind] || r.kind || '记录';
      const title = [r.date, r.label].filter(Boolean).join(' · ') || '未命名记录';
      const hint = [kindLabel, r.meta].filter(Boolean).join(' · ');
      const searchText = [r.label, r.date, r.kind, kindLabel, r.meta, r.summary, r.excerpt, title, hint]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      items.push({ type: 'ref', ref: r, title, hint, searchText });
    });
    return items.filter((i) => !slashTerm || i.searchText.includes(slashTerm));
  }, [refs, slashTerm]);

  useEffect(() => {
    setSlashIdx(0);
  }, [slashTerm, showSlash]);

  const activeSlashIdx = slashItems.length > 0 ? Math.min(slashIdx, slashItems.length - 1) : 0;

  useEffect(() => {
    if (!showSlash || !slashListRef.current) return;
    const activeEl = slashListRef.current.querySelector<HTMLElement>('.ai-slash-item.is-active');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeSlashIdx, showSlash]);

  const doReset = async () => {
    setBusy(true);
    try {
      const r = await api.ai.reset();
      setMessages([]);
      setPicked([]);
      setActiveSource(null);
      setPendingSend(null);
      setNotice(`已清空 ${r.removed || 0} 条问答记录`);
    } catch (e: any) { setNotice(e?.message || '清空失败'); }
    finally { setBusy(false); }
  };

  const sendChat = async (q: string, sendModel: string, refs: PickedRef[]) => {
    if (getActiveProfile() !== activeId) {
      setNotice('当前档案已切换，请刷新页面后重新提问');
      setQuestion(q);
      return;
    }
    const refsPayload = refs.map((r) => ({ kind: r.kind, id: r.id }));
    if (getPrivacyState().aiPreviewBeforeSend) {
      const refSummary = refsPayload.length
        ? refsPayload.map((r) => `${r.kind}:${r.id}`).join(', ')
        : '无附加引用记录';
      const previewText = `即将发送给模型（${sendModel}）的内容：\n\n【提问】\n${q}\n\n【引用记录】\n${refSummary}\n\n确认发送吗？`;
      if (typeof window !== 'undefined' && !window.confirm(previewText)) {
        setNotice('已取消发送');
        return;
      }
    }
    setBusy(true); setNotice('');
    setQuestion(''); setShowSlash(false);
    try {
      const result = await api.ai.chat({ question: q, model: sendModel, refs: refsPayload });
      setMessages((prev) => [...prev, result]);
      setPicked([]);
      setNotice('回答已保存');
    } catch (e: any) {
      setNotice(e?.message || '提问失败');
      setQuestion(q);
    } finally { setBusy(false); }
  };

  const submit = async () => {
    const q = question.trim();
    if (!q || busy) return;
    if (isCommand(q)) { setQuestion(''); setPendingSend(null); await doReset(); return; }
    if (!configured) { setNotice('请先在连接设置中配置模型'); return; }
    const refsSnapshot = picked.map((p) => ({ ...p }));
    if (!contextConsented) {
      setShowSlash(false);
      setPendingSend({ question: q, model, refs: refsSnapshot });
      setNotice('');
      return;
    }
    await sendChat(q, model, refsSnapshot);
  };

  const confirmConsent = async () => {
    if (busy || !pendingSend || !pendingSend.question.trim()) return;
    setContextConsented(true);
    saveConsent(consentKey);
    const pending = pendingSend;
    setPendingSend(null);
    await sendChat(pending.question, pending.model, pending.refs);
  };

  const cancelConsent = () => {
    setPendingSend(null);
    inputRef.current?.focus();
  };

  const toggleSource = (msgKey: string, source: AiSource) => {
    setActiveSource((cur) => (cur && cur.msgKey === msgKey && cur.ref === source.ref ? null : { msgKey, ref: source.ref }));
  };

  const onInput = (v: string) => {
    setQuestion(v);
    if (pendingSend) setPendingSend(null);
    setShowSlash(/(?:^|[\s\n])\/([^\s\n]*)$/.test(v));
  };
  const addRef = (r: any) => {
    if (pendingSend) setPendingSend(null);
    if (!picked.some((p) => p.kind === r.kind && p.id === r.id)) setPicked((prev) => [...prev, { kind: r.kind, id: r.id, label: r.label, date: r.date }]);
    // 移除触发用的 /xxx
    setQuestion((q) => q.replace(/(^|[\s\n])\/[^\s\n]*$/, '$1'));
    setShowSlash(false);
  };
  const selectSlashItem = (it: SlashItem) => {
    if (it.type === 'cmd') {
      setQuestion('/reset');
      setShowSlash(false);
    } else if (it.ref) {
      addRef(it.ref);
    }
    inputRef.current?.focus();
  };
  const onQuestionKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (showSlash) {
      if (e.key === 'Escape') {
        e.preventDefault();
        setShowSlash(false);
        return;
      }
      if (slashItems.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setSlashIdx((idx) => (idx + 1) % slashItems.length);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setSlashIdx((idx) => (idx - 1 + slashItems.length) % slashItems.length);
          return;
        }
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          const chosen = slashItems[activeSlashIdx];
          if (chosen) selectSlashItem(chosen);
          return;
        }
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && isCommand(question)) {
      e.preventDefault();
      void submit();
    }
  };
  const removeRef = (i: number) => {
    if (pendingSend) setPendingSend(null);
    setPicked((prev) => prev.filter((_, j) => j !== i));
  };

  const filteredModels = useMemo(() => {
    const kw = modelQuery.trim().toLowerCase();
    if (!kw) return models;
    return models.filter((m: any) => {
      const id = String(m.id || '').toLowerCase();
      const name = String(m.name || '').toLowerCase();
      const label = shortModel(m.id || '').toLowerCase();
      return id.includes(kw) || name.includes(kw) || label.includes(kw);
    });
  }, [models, modelQuery]);

  const refreshModels = async () => {
    if (refreshingModels) return;
    setRefreshingModels(true);
    try {
      const cat = await api.ai.models(true);
      const list = cat?.models || [];
      setModels(list);
      if (list.length && !list.some((m: any) => m.id === model)) {
        setModel(list[0].id);
      }
      setNotice(cat?.error ? cat.error : `已刷新模型列表（共 ${list.length} 个）`);
    } catch (e: any) {
      setNotice(e?.message || '刷新模型列表失败');
    } finally {
      setRefreshingModels(false);
    }
  };

  const copyAnswer = async (text: string, key: string) => {
    const content = text || '';
    if (!content) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(content);
      } else {
        const ta = document.createElement('textarea');
        ta.value = content;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur));
      }, 1800);
    } catch {
      setNotice('复制失败，请手动选中复制');
    }
  };

  useEffect(() => {
    if (modelOpen) {
      setTimeout(() => modelSearchRef.current?.focus(), 0);
    } else {
      setModelQuery('');
    }
  }, [modelOpen]);

  const onPickSuggestion = (s: string) => {
    setQuestion(s);
    if (pendingSend) setPendingSend(null);
    setShowSlash(false);
    if (!configured) {
      setNotice('已填入推荐问题，请先完成模型配置后再提问');
    }
    inputRef.current?.focus();
  };

  const onSelectQuickTask = (payload: QuickTaskPayload) => {
    setQuestion(payload.question);
    if (pendingSend) setPendingSend(null);
    setShowSlash(false);
    if (payload.refs.length) {
      setPicked(payload.refs.slice(0, 8).map((r) => ({ kind: r.kind, id: r.id, label: r.id, date: '' })));
    }
    setNotice(payload.note || '已填入任务提问与关联档案引用，确认后可点击发送。');
    inputRef.current?.focus();
  };

  const disclosureModel = pendingSend ? pendingSend.model : model;
  const disclosureRefs = pendingSend ? pendingSend.refs : picked;
  const endpointLabel = status?.endpoint ? String(status.endpoint) : '';
  const dataNotice = status?.dataNotice ? String(status.dataNotice) : '';
  const refsSummary = disclosureRefs.length
    ? disclosureRefs.map((r) => `${AI_SOURCE_KINDS[r.kind] || r.kind || '记录'} ${[r.date, r.label].filter(Boolean).join(' · ')}`).join('、')
    : '无（仅按问题检索当前档案）';
  const pendingQuestionText = pendingSend && pendingSend.question.length > 160
    ? `${pendingSend.question.slice(0, 160)}…`
    : (pendingSend?.question || '');

  return (
    <div className="ai-page">
      <div className="ai-layout" style={{ display: 'block' }}>
        <div style={{ maxWidth: 760, marginLeft: 'auto', marginRight: 'auto' }}>
          <ProactiveTasksPanel onSelectTask={onSelectQuickTask} />
          <DigestPanel />
        </div>
        <section className="ai-conversation" aria-label="健康问答" style={{ maxWidth: 760, marginLeft: 'auto', marginRight: 'auto' }}>
          <div id="aiMessages" ref={listRef} style={{ paddingBottom: 56 }}>
            {messages.length === 0 && !busy ? (
              <div className="ai-empty">
                <h2>从一条健康记录开始</h2>
                <p>问题里带上日期、指标或报告名称，回答会更准。</p>
                <div className="ai-suggest">{SUGGESTIONS.map((s) => <button key={s} className="ai-suggest-item" type="button" onClick={() => onPickSuggestion(s)}>{s}</button>)}</div>
                {!configured && status !== null && (
                  <div
                    role="note"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 8,
                      marginTop: 12,
                      padding: '8px 12px',
                      borderRadius: 'var(--r-sm, 8px)',
                      background: 'var(--bg-sunken, #f4f6f1)',
                      border: '1px solid var(--line, #dfe4db)',
                      fontSize: 13,
                      color: 'var(--ink-2, #384b3c)',
                    }}
                  >
                    <span>当前尚未配置 AI 模型，配置后即可基于档案记录提问。</span>
                    <button
                      type="button"
                      className="link-btn"
                      style={{ fontWeight: 600, color: 'var(--pine-600, #173f33)' }}
                      onClick={() => go('settings?section=model')}
                    >
                      去配置模型 →
                    </button>
                  </div>
                )}
                <p className="ai-empty-hint">输入 <code>/</code> 可以挑选指令，或引用某份报告、就诊记录；对话变长后用 <code>/reset</code> 清空问答记录。</p>
              </div>
            ) : messages.map((m, i) => {
              const msgKey = String(m.id || i);
              const verified = verifiedSources(m.sources);
              const activeForMsg = activeSource?.msgKey === msgKey
                ? verified.find((s) => s.ref === activeSource.ref) || null
                : null;
              const unverifiedCount = countUnverifiedCitations(m.answer, verified);
              return (
                <article className="ai-message" key={m.id || i}>
                  <div className="ai-turn-user"><p className="ai-bubble">{m.question}</p></div>
                  <div className="ai-turn-ai">
                    {m.model ? <p className="ai-turn-meta">{shortModel(m.model)}</p> : null}
                    <div className="ai-answer">
                      <AnswerWithSources
                        answer={m.answer || ''}
                        sources={verified}
                        activeRef={activeForMsg?.ref}
                        onOpenSource={(source) => toggleSource(msgKey, source)}
                      />
                    </div>
                    {unverifiedCount > 0 ? (
                      <p role="note" style={{ margin: '8px 0 0', fontSize: 12, lineHeight: 1.6, color: 'var(--st-danger, #B4553F)' }}>
                        回答中有 {unverifiedCount} 处引用未在本次检索来源中核实，已标为「未验证」，不能作为依据。
                      </p>
                    ) : null}
                    {activeForMsg ? <SourceDetail source={activeForMsg} onClose={() => setActiveSource(null)} /> : null}
                    {verified.length ? (
                      <details className="ai-evidence"><summary><Icon name="chevron" /><span>检索来源 · {verified.length} 条</span></summary>
                        <ol className="ai-source-list">{verified.map((s) => (
                          <li className="ai-source" key={s.ref}>
                            <SourceCard source={s} active={activeForMsg?.ref === s.ref} onOpen={(source) => toggleSource(msgKey, source)} />
                          </li>
                        ))}</ol>
                      </details>
                    ) : <p className="ai-evidence-empty">本次未检索到可引用的记录。</p>}
                    <div className="ai-turn-foot" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ fontSize: 12, color: 'var(--ink-5)' }}>{clock(m.createdAt)}</span>
                      {m.answer ? (
                        <button
                          type="button"
                          className="btn-plain"
                          style={{ fontSize: 12, color: copiedKey === String(m.id || i) ? 'var(--pine-600)' : 'var(--ink-4)' }}
                          onClick={() => void copyAnswer(m.answer, String(m.id || i))}
                        >
                          {copiedKey === String(m.id || i) ? '已复制' : '复制回答'}
                        </button>
                      ) : null}
                    </div>
                  </div>
                </article>
              );
            })}
            {busy ? <article className="ai-message is-pending"><div className="ai-turn-ai"><p className="ai-typing" role="status"><span>正在检索记录并整理…</span></p></div></article> : null}
          </div>
        </section>
      </div>

      <div className="ai-composer" style={{ width: '100%', maxWidth: 760, marginLeft: 'auto', marginRight: 'auto' }}>
        <div
          className="ai-context-note"
          role="note"
          aria-label="发送到模型的数据提示"
          style={{
            marginBottom: 8,
            padding: '8px 10px',
            borderRadius: 'var(--r-sm, 8px)',
            background: 'var(--bg-sunken, #f4f6f1)',
            border: '1px solid var(--line, #dfe4db)',
            fontSize: 12,
            lineHeight: 1.7,
            color: 'var(--ink-3, #4d5c50)',
          }}
        >
          <p style={{ margin: 0 }}>
            <b>发送前提示：</b>只在你点击「提问」后，才会把提问文字、你在「{activeName}」中点名引用的记录，以及该档案中与问题相关的已保存记录（检验数值、报告、就诊、用药、过敏等）和命中来源中最多 6 份报告的原件图片发送给当前选择的模型（{shortModel(disclosureModel)}{endpointLabel ? ` · ${endpointLabel}` : ''}）作为上下文；当前成员档案的称呼与关系也会用于标明归属。不会发送其他成员的档案。
          </p>
          {dataNotice ? <p style={{ margin: '4px 0 0' }}>{dataNotice}</p> : null}
          <p style={{ margin: '4px 0 0' }}>
            本次点名引用：{refsSummary}。{contextConsented ? '已同意向当前模型发送上下文（仅对当前成员档案有效）。' : '首次发送前需要你明确同意。'}
          </p>
        </div>
        {pendingSend ? (
          <div
            className="ai-consent-panel"
            role="alertdialog"
            aria-labelledby="aiConsentTitle"
            aria-describedby="aiConsentDesc"
            style={{
              marginBottom: 8,
              padding: '10px 12px',
              borderRadius: 'var(--r-sm, 8px)',
              background: 'var(--bg-card, #fff)',
              border: '1px solid var(--line-strong, #c9d0c6)',
              fontSize: 13,
              lineHeight: 1.75,
              color: 'var(--ink-2, #384b3c)',
            }}
          >
            <h3 id="aiConsentTitle" style={{ margin: '0 0 6px', fontSize: 14 }}>首次发送前请确认</h3>
            <div id="aiConsentDesc">
              <p style={{ margin: '0 0 4px' }}>
                点击「同意并发送」后，以下数据会作为上下文发送给当前配置的模型（{shortModel(pendingSend.model)}{endpointLabel ? ` · ${endpointLabel}` : ''}）：
              </p>
              <ul style={{ margin: '0 0 6px', paddingLeft: 20 }}>
                <li>你的提问：{pendingQuestionText}</li>
                <li>当前成员档案「{activeName}」的称呼与关系，以及档案中与问题相关的已保存记录（检验数值、报告、就诊、用药、过敏等）</li>
                <li>本次点名引用的记录：{refsSummary}</li>
                <li>命中来源中最多 6 份报告的原件图片</li>
              </ul>
              <p style={{ margin: '0 0 8px', color: 'var(--ink-4, #6b7a6e)' }}>
                接收方为你配置的模型接口{endpointLabel ? `（${endpointLabel}）` : ''}，接口或其转发服务可能继续处理这些内容。不会发送其他成员的档案；该同意仅对当前成员档案生效。
              </p>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-secondary btn-mini" onClick={cancelConsent}>取消</button>
              <button type="button" className="btn btn-primary btn-mini" disabled={busy} onClick={() => void confirmConsent()}>同意并发送</button>
            </div>
          </div>
        ) : null}
        <form id="aiForm" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <label className="ai-compose-label" htmlFor="aiQuestion">向当前档案提问</label>
          {picked.length > 0 && (
            <div id="aiRefs" className="ai-refs">
              {picked.map((p, i) => (
                <span className="ai-ref-chip" key={i}><span className="ai-ref-kind">{AI_SOURCE_KINDS[p.kind] || '记录'}</span><span className="ai-ref-text">{[p.date, p.label].filter(Boolean).join(' · ')}</span><button className="ai-ref-remove" type="button" aria-label="移除引用" onClick={() => removeRef(i)}><Icon name="close" /></button></span>
              ))}
            </div>
          )}
          <textarea ref={inputRef} id="aiQuestion" value={question} onChange={(e) => onInput(e.target.value)} rows={3} maxLength={4000} placeholder="例如：整理最近的检查记录，并注明来源（输入 / 选择指令或引用记录）" onKeyDown={onQuestionKeyDown} />
          {showSlash && (
            <div ref={slashListRef} className="ai-slash" role="listbox" aria-label="快捷指令与可引用记录">
              {slashItems.length > 0 ? slashItems.map((it, i) => (
                <button
                  key={it.type === 'cmd' ? `cmd-${it.name}` : `ref-${it.ref?.kind}-${it.ref?.id}-${i}`}
                  className={`ai-slash-item${i === activeSlashIdx ? ' is-active' : ''}`}
                  role="option"
                  aria-selected={i === activeSlashIdx}
                  type="button"
                  onMouseEnter={() => setSlashIdx(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => selectSlashItem(it)}
                >
                  <span className="ai-slash-title">{it.title}</span><span className="ai-slash-hint">{it.hint}</span>
                </button>
              )) : (
                <p className="ai-slash-empty">没有匹配「{slashTerm}」的指令或记录</p>
              )}
            </div>
          )}
          <div className="ai-send">
            <div className="ai-send-left">
              <div className="ai-compose-tools">
                <div className="ai-archive" style={{ position: 'relative' }}>
                  <button
                    type="button"
                    className="ai-archive-trigger"
                    aria-haspopup="menu"
                    aria-expanded={archiveOpen}
                    aria-label={`切换健康档案，当前 ${activeName}`}
                    title="切换健康档案"
                    onClick={() => setArchiveOpen((v) => !v)}
                  >
                    <span className="ai-archive-avatar" aria-hidden="true">{Array.from(String(activeName))[0] || '档'}</span>
                    <span className="ai-archive-name">{activeName}</span>
                    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.5" /></svg>
                  </button>
                  {archiveOpen && (
                    <>
                      <div style={{ position: 'fixed', inset: 0, zIndex: 55 }} onClick={() => setArchiveOpen(false)} />
                      <div className="ai-archive-menu" role="menu" aria-label="切换健康档案" style={{ position: 'absolute', left: 0, bottom: 'calc(100% + 8px)', minWidth: 220, zIndex: 60 }}>
                        <p className="ai-archive-hint">每个档案各自独立：提问只读这一个档案的记录。</p>
                        <ul className="ai-archive-list" aria-label="健康档案">
                          {members.map((m) => (
                            <li key={m.id}>
                              <button
                                type="button"
                                className="ai-archive-member"
                                onClick={() => { if (m.id !== activeId) switchProfile(m.id); else setArchiveOpen(false); }}
                                aria-current={m.id === activeId ? 'true' : undefined}
                              >
                                <span className="ai-archive-avatar" aria-hidden="true">{Array.from(String(m.name || '档'))[0]}</span>
                                <span className="ai-archive-member-text"><b>{m.name}</b><small>{m.relation || '关系未填写'}{m.id === activeId ? ' · 当前' : ''}</small></span>
                                {m.id === activeId && <span className="ai-archive-check" aria-hidden="true"><Icon name="check" /></span>}
                              </button>
                            </li>
                          ))}
                        </ul>
                        <div style={{ display: 'flex', gap: 4, paddingTop: 6, borderTop: '1px solid var(--line-soft)', marginTop: 6 }}>
                          <a className="ai-archive-action" href="#/members" onClick={() => setArchiveOpen(false)}><Icon name="user" />管理成员</a>
                        </div>
                      </div>
                    </>
                  )}
                </div>
                <div className="ai-model-picker" style={{ position: 'relative' }}>
                  <button
                    type="button"
                    className="ai-model-trigger"
                    disabled={!configured || busy}
                    aria-haspopup="listbox"
                    aria-expanded={modelOpen}
                    aria-label={`选择对话模型，当前 ${shortModel(model)}`}
                    title={model || '选择对话模型'}
                    onClick={() => { setArchiveOpen(false); setModelOpen((v) => !v); }}
                  >
                    <span>{shortModel(model)}</span>
                    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.5" /></svg>
                  </button>
                  {modelOpen && (
                    <>
                      <div style={{ position: 'fixed', inset: 0, zIndex: 55 }} onClick={() => setModelOpen(false)} />
                      <div
                        className="ai-archive-menu"
                        role="dialog"
                        aria-label="选择对话模型"
                        style={{ position: 'absolute', left: 0, bottom: 'calc(100% + 8px)', width: 290, maxWidth: '85vw', zIndex: 60 }}
                        onKeyDown={(e) => { if (e.key === 'Escape') setModelOpen(false); }}
                      >
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 8 }}>
                          <input
                            ref={modelSearchRef}
                            type="search"
                            value={modelQuery}
                            onChange={(e) => setModelQuery(e.target.value)}
                            placeholder="搜索模型名称或 ID"
                            style={{ flex: 1, minWidth: 0, padding: '6px 8px', fontSize: 12.5, border: '1px solid var(--line)', borderRadius: 'var(--r-sm)' }}
                          />
                          <button
                            type="button"
                            className="btn btn-secondary btn-mini"
                            disabled={refreshingModels}
                            onClick={() => void refreshModels()}
                          >
                            {refreshingModels ? '刷新中…' : '刷新'}
                          </button>
                        </div>
                        <ul
                          className="ai-archive-list"
                          role="listbox"
                          aria-label="可用模型"
                          style={{ maxHeight: 240, overflowY: 'auto' }}
                        >
                          {filteredModels.length > 0 ? filteredModels.map((m: any) => {
                            const active = m.id === model;
                            return (
                              <li key={m.id}>
                                <button
                                  type="button"
                                  className="ai-archive-member"
                                  role="option"
                                  aria-selected={active}
                                  onClick={() => { setModel(m.id); setModelOpen(false); }}
                                >
                                  <span className="ai-archive-member-text" style={{ minWidth: 0 }}>
                                    <b style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{shortModel(m.id)}</b>
                                    <small style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.id}</small>
                                  </span>
                                  {active && <span className="ai-archive-check" aria-hidden="true"><Icon name="check" /></span>}
                                </button>
                              </li>
                            );
                          }) : (
                            <li>
                              <p className="hint" style={{ margin: '8px 6px', fontSize: 12.5 }}>
                                {models.length ? `没有匹配「${modelQuery}」的模型` : '暂无可用模型，可点「刷新」重新拉取'}
                              </p>
                            </li>
                          )}
                        </ul>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>
            <button className="btn btn-primary" type="submit" disabled={busy || (!configured && !isCommand(question))}>{busy ? '正在整理…' : isCommand(question) ? '执行' : '提问'}</button>
          </div>
          {(notice || !configured) && (
            <div className="ai-compose-status" role="status" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <span>{notice || '请先在连接设置中配置模型'}</span>
              {!configured && (
                <button
                  type="button"
                  className="link-btn"
                  style={{ fontWeight: 600, color: 'var(--pine-600, #173f33)' }}
                  onClick={() => go('settings?section=model')}
                >
                  去配置模型 →
                </button>
              )}
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
