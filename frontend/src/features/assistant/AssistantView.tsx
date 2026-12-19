// AI 健康问答：结合当前档案已保存的记录提问，回答可核对来源。
// 复用旧后端的 /api/ai/* 端点；回答用全局 MD 渲染（public/assets/markdown.js）。
import { useEffect, useMemo, useRef, useState } from 'react';
import { useHead } from '../../components/head';
import { Icon } from '../../components/icons';
import { api } from '../../api/client';
import { getActiveProfile, switchProfile } from '../../api/profile';
import { useCloudLlm, modelLabel as cloudModelLabel } from '../../lib/useCloudLlm';
import { getAiProvider } from '../../lib/aiMode';
import { chat as cloudChat, explainError } from '../../lib/cloudLlm';
import { AiCloudGate } from '../../components/AiCloudGate';

declare global {
  interface Window { MD?: { render: (s: string) => string; escape: (s: string) => string } }
}

const esc = (s: string) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as Record<string, string>)[c]);
const pad = (n: number) => String(n).padStart(2, '0');
const clock = (at?: number) => { const d = new Date(Number(at) || Date.now()); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const shortModel = (id: string) => String(id || '选择模型').split('/').pop()!.replace(/^glm-/i, 'GLM ').replace(/^gpt-/i, 'GPT ').replace(/^deepseek-/i, 'DeepSeek ').replace(/-flash$/i, ' Flash');
const AI_SOURCE_KINDS: Record<string, string> = { labs: '检验', reports: '报告', visits: '就诊', medications: '用药', allergies: '过敏', familyHistory: '家族史', surgeries: '手术', vitals: '体征', symptoms: '症状', weights: '体重', sleepLogs: '睡眠', dietDays: '饮食', todoItems: '待办', profile: '个人资料', document: '文档' };
const SUGGESTIONS = ['这个档案里有哪些数据？', '最近有哪些检验结果需要核对？', '帮我整理下次复诊需要带的资料。'];

function mdRender(s: string): string {
  if (window.MD?.render) return window.MD.render(s || '');
  return `<p>${esc(s || '')}</p>`;
}

interface Msg { id?: string; question: string; answer: string; sources?: any[]; model?: string; createdAt?: number }
interface SlashItem { type: 'cmd' | 'ref'; name?: string; ref?: any; title: string; hint: string; searchText: string }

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
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const cloud = useCloudLlm();
  const provider = getAiProvider();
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

  // 云端模式：模型 id 来自 useCloudLlm（它负责挑选默认模型）。
  useEffect(() => {
    if (provider === 'cloud' && cloud.model) setModel(cloud.model);
  }, [provider, cloud.model]);

  const configured = provider === 'cloud' ? (cloud.signedIn && !!cloud.model) : !!status?.configured;
  // 云端模型来自 SDK；本机模式沿用后端目录。下拉框统一按 {id,name,sub} 处理。
  const displayModels = useMemo(() => (provider === 'cloud'
    ? cloud.models.map((m) => ({ id: m.id, name: cloudModelLabel(m), sub: m.id }))
    : models.map((m: any) => ({ id: m.id, name: shortModel(m.id), sub: m.id }))),
    [provider, cloud.models, models]);
  const modelName = displayModels.find((m) => m.id === model)?.name || '选择模型';
  const activeName = (members.find((m) => m.id === activeId)?.name) || (activeId === 'default' ? '我的档案' : '成员档案');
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
      setNotice(`已清空 ${r.removed || 0} 条问答记录`);
    } catch (e: any) { setNotice(e?.message || '清空失败'); }
    finally { setBusy(false); }
  };

  const submit = async () => {
    const q = question.trim();
    if (!q || busy) return;
    if (isCommand(q)) { setQuestion(''); await doReset(); return; }
    if (!configured) { setNotice('请先在连接设置中配置模型'); return; }
    setBusy(true); setNotice('');
    const refsPayload = picked.map((p) => ({ kind: p.kind, id: p.id }));
    setQuestion(''); setShowSlash(false);
    try {
      let result: any;
      if (provider === 'cloud') {
        // 上下文/来源/图片由后端准备（含成员隔离），模型调用在浏览器 SDK，回答再回传落库。
        const prepared = await api.ai.context({ question: q, refs: refsPayload });
        const { text } = await cloudChat(model, prepared.messages as any);
        result = await api.ai.finishChat({ question: q, answer: text, model, refs: refsPayload });
      } else {
        result = await api.ai.chat({ question: q, model, refs: refsPayload });
      }
      setMessages((prev) => [...prev, result]);
      setPicked([]);
      setNotice('回答已保存');
    } catch (e: any) {
      const info = provider === 'cloud' ? explainError(e) : { message: e?.message || '提问失败', needLogin: false };
      setNotice(info.message);
      if (info.needLogin) void cloud.refresh();
      setQuestion(q);
    } finally { setBusy(false); }
  };

  const onInput = (v: string) => {
    setQuestion(v);
    setShowSlash(/(?:^|[\s\n])\/([^\s\n]*)$/.test(v));
  };
  const addRef = (r: any) => {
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
  const removeRef = (i: number) => setPicked((prev) => prev.filter((_, j) => j !== i));

  const filteredModels = useMemo(() => {
    const kw = modelQuery.trim().toLowerCase();
    if (!kw) return displayModels;
    return displayModels.filter((m) => {
      return m.id.toLowerCase().includes(kw) || m.name.toLowerCase().includes(kw);
    });
  }, [displayModels, modelQuery]);

  const refreshModels = async () => {
    if (refreshingModels) return;
    setRefreshingModels(true);
    try {
      if (provider === 'cloud') {
        await cloud.refresh();
        setNotice(cloud.signedIn ? '已刷新云端模型列表' : '请先登录 WorkBuddy 后再刷新模型');
      } else {
        const cat = await api.ai.models(true);
        const list = cat?.models || [];
        setModels(list);
        if (list.length && !list.some((m: any) => m.id === model)) {
          setModel(list[0].id);
        }
        setNotice(cat?.error ? cat.error : `已刷新模型列表（共 ${list.length} 个）`);
      }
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
    setShowSlash(false);
    if (!configured) {
      setNotice('已填入推荐问题，请先完成模型配置后再提问');
    }
    inputRef.current?.focus();
  };

  return (
    <div className="ai-page">
      <div className="ai-layout" style={{ display: 'block' }}>
        <section className="ai-conversation" aria-label="健康问答" style={{ maxWidth: 760, marginLeft: 'auto', marginRight: 'auto' }}>
          <div id="aiMessages" ref={listRef} style={{ paddingBottom: 56 }}>
            {provider === 'cloud' && (
              <div style={{ marginBottom: 16 }}>
                <AiCloudGate ready={cloud.ready} signedIn={cloud.signedIn} hasModel={!!cloud.model}
                  onSignIn={() => void cloud.doSignIn()} />
              </div>
            )}
            {provider === 'cloud' && !cloud.signedIn && (
              <div className="notice notice--info" style={{ marginBottom: 16 }}>
                <Icon name="info" />
                <p>云端免密钥模型在 WorkBuddy 发布链接下使用；本机调试可到「设置 → 模型连接」切回本机 Magpie / 自定义 API。</p>
              </div>
            )}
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
            ) : messages.map((m, i) => (
              <article className="ai-message" key={m.id || i}>
                <div className="ai-turn-user"><p className="ai-bubble">{m.question}</p></div>
                <div className="ai-turn-ai">
                  {m.model ? <p className="ai-turn-meta">{shortModel(m.model)}</p> : null}
                  <div className="ai-answer" dangerouslySetInnerHTML={{ __html: mdRender(m.answer) }} />
                  {m.sources && m.sources.length ? (
                    <details className="ai-evidence"><summary><span>检索来源 · {m.sources.length} 条</span></summary>
                      <ol className="ai-source-list">{m.sources.map((s: any, j: number) => (
                        <li className="ai-source" key={j}>
                          <div className="ai-source-head"><span className="ai-source-title">{esc([s.date, s.label].filter(Boolean).join(' · ') || '未标注日期')}</span><span className="ai-source-kind">{esc(AI_SOURCE_KINDS[s.kind] || s.kind || '记录')}</span></div>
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
            ))}
            {busy ? <article className="ai-message is-pending"><div className="ai-turn-ai"><p className="ai-typing" role="status"><span>正在检索记录并整理…</span></p></div></article> : null}
          </div>
        </section>
      </div>

      <div className="ai-composer" style={{ width: '100%', maxWidth: 760, marginLeft: 'auto', marginRight: 'auto' }}>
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
                    aria-label={`选择对话模型，当前 ${modelName}`}
                    title={model || '选择对话模型'}
                    onClick={() => { setArchiveOpen(false); setModelOpen((v) => !v); }}
                  >
                    <span>{modelName}</span>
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
                          {filteredModels.length > 0 ? filteredModels.map((m) => {
                            const active = m.id === model;
                            return (
                              <li key={m.id}>
                                <button
                                  type="button"
                                  className="ai-archive-member"
                                  role="option"
                                  aria-selected={active}
                                  onClick={() => { setModel(m.id); if (provider === 'cloud') cloud.setModel(m.id); setModelOpen(false); }}
                                >
                                  <span className="ai-archive-member-text" style={{ minWidth: 0 }}>
                                    <b style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.name}</b>
                                    <small style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.sub}</small>
                                  </span>
                                  {active && <span className="ai-archive-check" aria-hidden="true"><Icon name="check" /></span>}
                                </button>
                              </li>
                            );
                          }) : (
                            <li>
                              <p className="hint" style={{ margin: '8px 6px', fontSize: 12.5 }}>
                                {displayModels.length ? `没有匹配「${modelQuery}」的模型` : '暂无可用模型，可点「刷新」重新拉取'}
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
              <span>{notice || (provider === 'cloud' ? (cloud.ready ? '请先登录 WorkBuddy 后再提问' : '正在检查登录状态…') : '请先在连接设置中配置模型')}</span>
              {!configured && provider !== 'cloud' && (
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
