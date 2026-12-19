// 设置：带左侧子导航的设置 shell，复刻老版 js/app.features.js renderSettings。
// 分组：应用/常规、服务/模型连接、服务/MCP、应用信息/关于。一次只显示一个 section。
// 模型连接读写 /api/ai/config；MCP 读 /api/mcp/config；关于读 /assets/release.json。
import { useEffect, useState } from 'react';
import { useHead } from '../../components/head';
import { Icon } from '../../components/icons';
import { useCloudLlm, modelLabel as cloudModelLabel } from '../../lib/useCloudLlm';
import { getAiProvider, setAiProvider, type AiProvider } from '../../lib/aiMode';
import { runMode, cloudSdkAvailable, cloudUnavailableHint } from '../../config';
import { useStore } from '../../store/useStore';
import { useRoute } from '../../store/useRoute';
import { api } from '../../api/client';

interface ReleaseItem {
  version: string;
  date: string;
  title: string;
  changes: string[];
}
interface Release {
  version: string;
  releasedAt: string;
  history: ReleaseItem[];
}

type SectionId = 'general' | 'models' | 'mcp' | 'about';
function normalizeSection(raw?: string): SectionId | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (s === 'model' || s === 'models') return 'models';
  if (s === 'general' || s === 'mcp' || s === 'about') return s;
  return null;
}
interface NavItem {
  id: SectionId;
  label: string;
  group: string;
  icon: string;
  search: string;
}
const NAV: NavItem[] = [
  { id: 'general', label: '常规', group: '应用', icon: 'settings', search: '平台 地址 url 成员 管理 资料' },
  { id: 'models', label: '模型连接', group: '服务', icon: 'pulse', search: 'ai api key 密钥 模型 magpie 连接' },
  { id: 'mcp', label: 'MCP', group: '服务', icon: 'grid', search: 'mcp agent 连接 配置 客户端' },
  { id: 'about', label: '关于', group: '应用信息', icon: 'info', search: '版本 关于 记录 version' },
];

function AboutContents({ release }: { release: Release | null }) {
  if (!release) return <p role="status">版本信息暂时不可用，请刷新页面重试。</p>;
  return (
    <div className="about-page">
      <section className="about-product">
        <div>
          <h2>健康档案</h2>
          <p>整理个人与家庭的健康记录，保留每份报告与每一次变化。</p>
        </div>
        <dl>
          <dt>当前版本</dt>
          <dd>v{release.version}</dd>
          <dt>发布日期</dt>
          <dd>{release.releasedAt}</dd>
        </dl>
      </section>
      <section className="about-history">
        <h2>版本记录</h2>
        {release.history.map((item) => (
          <article key={item.version}>
            <header>
              <h3>v{item.version}</h3>
              <time>{item.date}</time>
            </header>
            <p>{item.title}</p>
            <ul>
              {item.changes.map((c, i) => (
                <li key={i}>{c}</li>
              ))}
            </ul>
          </article>
        ))}
      </section>
      <p className="about-note">健康信息用于记录与整理，不能替代医生诊断。档案保存在本机；AI 功能按设置连接模型服务。</p>
    </div>
  );
}

export function SettingsView({ go, initialSection }: { go: (to: string) => void; initialSection?: SectionId }) {
  const { data, reload } = useStore();
  const { setHead } = useHead();
  const { route } = useRoute();
  const querySection = normalizeSection(route.query.section);
  const [section, setSection] = useState<SectionId>(querySection || initialSection || 'general');
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (querySection) {
      setSection(querySection);
    } else if (initialSection) {
      setSection(initialSection);
    }
  }, [querySection, initialSection]);

  // ---- 模型连接 ----
  const cloud = useCloudLlm();
  const [provider, setProvider] = useState<AiProvider>(getAiProvider());
  const [conn, setConn] = useState<any>(null);
  const [mode, setMode] = useState<'magpie' | 'custom'>('magpie');
  const [endpoint, setEndpoint] = useState('');
  const [modelVal, setModelVal] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [connMsg, setConnMsg] = useState('');
  const [savingConn, setSavingConn] = useState(false);
  // ---- MCP ----
  const [mcp, setMcp] = useState<any>(null);
  const [mcpMsg, setMcpMsg] = useState('');
  // ---- 关于 ----
  const [release, setRelease] = useState<Release | null>(null);
  // ---- 数据备份 ----
  const [msg, setMsg] = useState('');
  // ---- 标准格式导出/导入（匿名，按档案码）----
  type StdArchive = { code: string; counts: Record<string, number> };
  type StdMapping = { sourceCode: string; targetCode: string; targetName?: string };
  const [stdFormat, setStdFormat] = useState<'sqlite' | 'csv'>('sqlite');
  const [stdArchives, setStdArchives] = useState<StdArchive[]>([]);
  const [stdBase64, setStdBase64] = useState('');
  const [stdMappings, setStdMappings] = useState<Record<string, { targetCode: string; targetName: string }>>({});
  const [stdMode, setStdMode] = useState<'merge' | 'replace'>('merge');
  const [stdMsg, setStdMsg] = useState('');
  const [stdBusy, setStdBusy] = useState(false);
  const [profiles, setProfiles] = useState<any[]>([]);

  useEffect(() => {
    setHead({ title: '设置', sub: '' });
    void (async () => {
      try {
        const c = await api.ai.config();
        setConn(c);
        setMode(c.mode === 'custom' ? 'custom' : 'magpie');
        setEndpoint(c.custom?.endpoint || '');
        setModelVal(c.custom?.model || '');
      } catch { /* ignore */ }
      try { setMcp(await api.ai.mcpConfig()); } catch { /* ignore */ }
      try { const p = await api.ai.profiles(); setProfiles(p.profiles || []); } catch { /* ignore */ }
      try {
        const r = await fetch('/assets/release.json', { cache: 'no-store' });
        setRelease(r.ok ? await r.json() : null);
      } catch { setRelease(null); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const doExport = () => { window.location.href = api.exportUrl(); };

  // 标准格式：匿名导出，按档案码导入
  const doExportStd = () => { window.location.href = api.exportStandardUrl(stdFormat); };
  const fileToBase64 = (f: File): Promise<string> => new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(f);
  });
  const onStdFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    setStdBusy(true); setStdMsg('正在读取导出包…');
    try {
      const fileBase64 = await fileToBase64(f);
      const r = await api.previewStandard({ fileBase64, format: stdFormat });
      setStdBase64(fileBase64);
      setStdArchives(r.archives || []);
      const initial: Record<string, { targetCode: string; targetName: string }> = {};
      (r.archives || []).forEach((a) => { initial[a.code] = { targetCode: '', targetName: '' }; });
      setStdMappings(initial);
      setStdMsg(`读取到 ${(r.archives || []).length} 份匿名档案，请为每份填写目标档案码。`);
    } catch (err: any) {
      setStdArchives([]);
      setStdMsg('读取失败：' + (err?.message || err));
    } finally { setStdBusy(false); e.target.value = ''; }
  };
  const doImportStd = async () => {
    if (!stdBase64) { setStdMsg('请先选择并读取导出包'); return; }
    const mappings: StdMapping[] = [];
    for (const a of stdArchives) {
      const m = stdMappings[a.code];
      const targetCode = (m?.targetCode || '').trim();
      if (!targetCode) { setStdMsg('请为每份档案填写目标档案码'); return; }
      const exists = profiles.some((p) => p.id === targetCode);
      if (!exists && !(m?.targetName || '').trim()) {
        setStdMsg(`档案码 ${targetCode} 尚不存在，请填写新档案称呼`); return;
      }
      mappings.push({ sourceCode: a.code, targetCode, targetName: m?.targetName || undefined });
    }
    setStdBusy(true); setStdMsg('正在导入…');
    try {
      const r = await api.importStandard({ fileBase64: stdBase64, format: stdFormat, mappings, mode: stdMode });
      const summary = (r.results || []).map((x: any) => `${x.targetName}（检验 ${x.counts?.labs ?? 0} 条）`).join('、');
      setStdMsg('导入成功：' + summary);
      await reload();
      setStdArchives([]); setStdMappings({}); setStdBase64('');
    } catch (err: any) {
      setStdMsg('导入失败：' + (err?.message || err));
    } finally { setStdBusy(false); }
  };

  const doImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    setMsg('正在导入…');
    try {
      const parsed = JSON.parse(await f.text());
      const r = await api.importBackup(parsed);
      setMsg(`导入成功：检验 ${r.labs} 条，报告 ${r.reports} 份。`);
      await reload();
    } catch (err: any) {
      setMsg('导入失败：' + (err?.message || err));
    } finally { e.target.value = ''; }
  };

  const saveConn = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConn(true); setConnMsg('正在保存连接…');
    try {
      const payload: any = { mode };
      if (mode === 'custom') payload.custom = { endpoint, model: modelVal, key: apiKey, clearKey };
      const saved = await api.ai.saveConfig(payload);
      setConn(saved);
      setApiKey('');
      setEndpoint(saved.custom?.endpoint || '');
      setModelVal(saved.custom?.model || '');
      setClearKey(false);
      setConnMsg('连接已保存，立即生效');
    } catch (err: any) {
      setConnMsg(err?.message || '保存失败');
    } finally { setSavingConn(false); }
  };

  const copyMcp = async () => {
    try { await navigator.clipboard.writeText(JSON.stringify(mcp, null, 2)); setMcpMsg('配置已复制'); }
    catch { setMcpMsg('未能复制，请选中上方配置手动复制'); }
  };

  const magpie = conn?.magpie;
  const platformURL = (typeof location !== 'undefined' ? location.origin : '') + '/';
  const q = search.trim().toLowerCase();
  const groups = Array.from(new Set(NAV.map((n) => n.group)));

  return (
    <div className={`settings-layout settings-mode${''}`}>
      <aside className="settings-sidebar">
        <h1>设置</h1>
        <label className="settings-search">
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜索设置" aria-label="搜索设置" />
        </label>
        <nav aria-label="设置分类">
          {groups.map((g) => {
            const items = NAV.filter((n) => n.group === g && (!q || (n.label + ' ' + n.search).toLowerCase().includes(q)));
            if (!items.length) return null;
            return (
              <div className="settings-nav-group" key={g}>
                <p>{g}</p>
                {items.map((n) => (
                  <a
                    key={n.id}
                    href={`#/settings?section=${n.id}`}
                    className={section === n.id ? 'is-active' : ''}
                    aria-current={section === n.id ? 'page' : undefined}
                    onClick={(e) => { e.preventDefault(); setSection(n.id); go(`settings?section=${n.id}`); }}
                  >
                    <Icon name={n.icon} />
                    <span>{n.label}</span>
                  </a>
                ))}
              </div>
            );
          })}
        </nav>
        {q && !NAV.some((n) => (n.label + ' ' + n.search).toLowerCase().includes(q)) ? (
          <p id="settingsSearchEmpty">没有匹配的设置</p>
        ) : null}
      </aside>

      <div className="settings-content">
        {section === 'general' && (
          <section className="settings-panel">
            <header className="settings-panel-head"><h2>常规</h2><p>应用访问与档案管理</p></header>
            <h3 className="settings-section-title">应用</h3>
            <div className="settings-card">
              <div className="setting-row setting-address">
                <div><b>平台地址</b><p>本机启动后访问的地址。</p></div>
                <a className="setting-value" href={platformURL}>{platformURL}</a>
              </div>
              <div className="setting-row">
                <div><b>成员管理</b><p>添加家庭成员或切换当前查看的档案。</p></div>
                <button className="settings-action" type="button" onClick={() => go('members')}>管理 <Icon name="chevron" /></button>
              </div>
              <div className="setting-row">
                <div><b>个人资料</b><p>查看与完善当前成员的基础信息。</p></div>
                <button className="settings-action" type="button" onClick={() => go('me')}>查看 <Icon name="chevron" /></button>
              </div>
            </div>
            <h3 className="settings-section-title">使用范围</h3>
            <div className="settings-card">
              <div className="setting-row">
                <div><b>模型与 MCP 连接</b><p>所有成员共用同一应用连接，数据按成员隔离存档。</p></div>
                <span className="setting-value">应用级设置</span>
              </div>
            </div>
            <h3 className="settings-section-title">数据备份</h3>
            <div className="settings-card">
              <div className="setting-row">
                <div><b>导出完整备份</b><p>JSON 含报告照片，可换机器用「导入数据」按当前档案恢复。</p></div>
                <button className="settings-action" type="button" onClick={doExport}><Icon name="download" />导出</button>
              </div>
              <div className="setting-row">
                <div><b>导入数据</b><p>从备份 JSON 恢复到当前档案。</p></div>
                <label className="settings-action"><Icon name="upload" />导入<input type="file" accept="application/json,.json" hidden onChange={(e) => void doImport(e)} /></label>
              </div>
            </div>
            {msg ? <p className="settings-help" role="status">{msg}</p> : null}

            <h3 className="settings-section-title">标准格式导出 / 导入</h3>
            <div className="settings-card">
              <div className="setting-row">
                <div><b>格式</b><p>ZIP 包，含全部档案；匿名，只有档案码，不含姓名。</p></div>
                <select value={stdFormat} onChange={(e) => setStdFormat(e.target.value as 'sqlite' | 'csv')}>
                  <option value="sqlite">SQLite（.db）</option>
                  <option value="csv">CSV（每张表一个文件）</option>
                </select>
              </div>
              <div className="setting-row">
                <div><b>导出全部档案</b><p>每个档案一份数据库或按档案码分组的 CSV。报告照片不在包内，需连图请用上面的 JSON 备份。</p></div>
                <button className="settings-action" type="button" onClick={doExportStd}><Icon name="download" />导出</button>
              </div>
              <div className="setting-row">
                <div><b>读取导出包</b><p>选包后列出每份档案码与记录数，不写库。</p></div>
                <label className="settings-action"><Icon name="upload" />选包<input type="file" accept=".zip,application/zip" hidden onChange={(e) => void onStdFile(e)} /></label>
              </div>
              {stdArchives.length > 0 && (
                <div style={{ padding: 'var(--sp-3) 0' }}>
                  <p className="settings-help" style={{ marginTop: 0 }}>为每份匿名档案指定目标档案码；填现有档案码则并入该档案，填新码须同时写称呼。</p>
                  {stdArchives.map((a) => (
                    <div className="setting-row" key={a.code} style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 8 }}>
                      <div>
                        <b>档案码 {a.code.slice(0, 12)}…</b>
                        <p>检验 {a.counts?.labs ?? 0} 条 · 报告 {a.counts?.reports ?? 0} 份 · 就诊 {a.counts?.visits ?? 0} 条</p>
                      </div>
                      <div className="field" style={{ display: 'inline-flex', marginRight: 8 }}>
                        <select
                          aria-label="目标档案码"
                          value={profiles.some((p) => p.id === stdMappings[a.code]?.targetCode) ? stdMappings[a.code]?.targetCode : '__new__'}
                          onChange={(e) => {
                            const v = e.target.value;
                            setStdMappings((prev) => ({ ...prev, [a.code]: { targetCode: v === '__new__' ? '' : v, targetName: prev[a.code]?.targetName || '' } }));
                          }}
                        >
                          <option value="__new__">＋ 新档案（填写档案码）</option>
                          {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}（码 {p.id.slice(0, 8)}…）</option>)}
                        </select>
                      </div>
                      <input
                        className="field"
                        aria-label="档案码"
                        placeholder="档案码（新档案可自填）"
                        style={{ width: 150 }}
                        value={stdMappings[a.code]?.targetCode || ''}
                        onChange={(e) => setStdMappings((prev) => ({ ...prev, [a.code]: { ...(prev[a.code] || { targetName: '' }), targetCode: e.target.value } }))}
                      />
                      {!profiles.some((p) => p.id === stdMappings[a.code]?.targetCode) && (
                        <input
                          className="field"
                          aria-label="新档案称呼"
                          placeholder="新档案称呼"
                          style={{ width: 120 }}
                          value={stdMappings[a.code]?.targetName || ''}
                          onChange={(e) => setStdMappings((prev) => ({ ...prev, [a.code]: { ...(prev[a.code] || { targetCode: '' }), targetName: e.target.value } }))}
                        />
                      )}
                    </div>
                  ))}
                  <div className="setting-row">
                    <div><b>导入方式</b><p>合并＝跳过已存在的重复记录；覆盖＝整表替换目标档案。</p></div>
                    <select value={stdMode} onChange={(e) => setStdMode(e.target.value as 'merge' | 'replace')}>
                      <option value="merge">合并（跳过重复）</option>
                      <option value="replace">覆盖（整表替换）</option>
                    </select>
                  </div>
                  <div className="form-actions" style={{ marginTop: 8 }}>
                    <button className="btn btn-secondary" type="button" disabled={stdBusy} onClick={() => void doImportStd()}>
                      <Icon name="upload" />{stdBusy ? '处理中…' : '按档案码导入'}
                    </button>
                  </div>
                </div>
              )}
              {stdMsg ? <p className="settings-help" role="status">{stdMsg}</p> : null}
            </div>
            <p className="settings-help">当前检验 {data?.labs.length ?? 0} 条，报告 {data?.reports.length ?? 0} 份。数据只有这一份：删掉 data/health.db 就真的没了。</p>
          </section>
        )}

        {section === 'models' && (
          <section className="settings-panel">
            <header className="settings-panel-head"><h2>模型连接</h2><p>选择用于 AI 对话与报告解析的服务</p></header>

            <h3 className="settings-section-title">AI 提供方</h3>
            <div className="settings-card">
              <label className="setting-row">
                <span><b>使用服务</b><small>云端免密钥需在 WorkBuddy 发布链接下登录使用；本机模式沿用 Magpie / 自定义 API。</small></span>
                <select value={provider} onChange={(e) => { const v = e.target.value as AiProvider; setAiProvider(v); setProvider(v); }}>
                  <option value="cloud" disabled={!cloudSdkAvailable}>
                    WorkBuddy 云服务（免密钥）{cloudSdkAvailable ? '' : ' · 仅发布链接可用'}
                  </option>
                  <option value="local">本机 Magpie / 自定义 API</option>
                </select>
              </label>
              {provider === 'cloud' ? (
                <div>
                  {!cloudSdkAvailable ? (
                    <div className="notice notice--info" style={{ margin: '0 0 12px' }}>
                      <Icon name="info" />
                      <p>{cloudUnavailableHint}</p>
                    </div>
                  ) : null}
                  <div className="setting-row">
                    <div><b>WorkBuddy 登录</b><p>云端模型调用需要登录；按发布域名校验，不消耗你自己的密钥。</p></div>
                    <span className="setting-value">{cloud.ready ? (cloud.signedIn ? '已登录' : '未登录') : '检查中…'}</span>
                  </div>
                  {!cloud.signedIn && cloud.ready && (
                    <div className="setting-row">
                      <button className="btn btn-secondary" type="button" disabled={!cloudSdkAvailable} onClick={() => void cloud.doSignIn()}>登录 WorkBuddy</button>
                    </div>
                  )}
                  <div className="setting-row setting-field">
                    <span><b>对话模型</b><small>来自当前账号可用模型，含多模态能力的可用于报告/病历/饮食识别。</small></span>
                    <select value={cloud.model} onChange={(e) => cloud.setModel(e.target.value)} disabled={!cloudSdkAvailable || !cloud.signedIn || !cloud.models.length}>
                      {!cloud.models.length && <option value="">{cloud.signedIn ? '暂无可用模型' : '请先登录'}</option>}
                      {cloud.models.map((m) => <option key={m.id} value={m.id}>{cloudModelLabel(m)}{m.supportsImages ? ' · 支持图片' : ''}</option>)}
                    </select>
                  </div>
                  <p className="settings-help" style={{ margin: '8px 16px 0' }}>
                    云端模式下，报告、病历、餐食图片与相关健康记录会发送至 WorkBuddy 云服务处理；本机模式则可配合本机代理使用。
                  </p>
                </div>
              ) : null}
            </div>
            <p className="settings-help" style={{ margin: '8px 16px 0' }}>
              当前运行配置：{runMode === 'cloud' ? 'cloud.ts（WorkBuddy 发布链接）' : 'local.ts（本机调试）'}。
            </p>

            <h3 className="settings-section-title">本机模型服务</h3>
            <form onSubmit={saveConn}>
              <div className="settings-card">
                <label className="setting-row">
                  <span><b>连接方式</b><small>默认使用 Magpie，也可接入自己的 API。</small></span>
                  <select name="mode" value={mode} onChange={(e) => setMode(e.target.value as any)}>
                    <option value="magpie">Magpie（默认）</option>
                    <option value="custom">自定义 API</option>
                  </select>
                </label>
                {mode === 'magpie' && (
                  <div>
                    <div className="setting-row setting-address">
                      <div><b>服务地址</b><p>通过本机 Magpie 转发请求。</p></div>
                      <span className="setting-value">{magpie?.endpoint || '—'}</span>
                    </div>
                    <div className="setting-row"><b>默认模型</b><span className="setting-value">{magpie?.model || '—'}</span></div>
                  </div>
                )}
                {mode === 'custom' && (
                  <div>
                    <label className="setting-row setting-field">
                      <span><b>API 地址</b><small>基础 URL 或完整的 /chat/completions 地址。</small></span>
                      <input type="url" maxLength={2048} value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="https://api.example.com/v1" autoComplete="off" />
                    </label>
                    <label className="setting-row setting-field">
                      <span><b>API 密钥</b><small>仅保存在本机，留空保留已保存的密钥。</small></span>
                      <input type="password" maxLength={8192} value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={conn?.custom?.keySet ? '已保存密钥，留空则保留' : '输入 API Key，本机接口可留空'} autoComplete="new-password" />
                    </label>
                    <label className="setting-row">
                      <span><b>清除密钥</b><small>保存时删除已保存的密钥。</small></span>
                      <input type="checkbox" checked={clearKey} onChange={(e) => setClearKey(e.target.checked)} />
                    </label>
                    <label className="setting-row setting-field">
                      <span><b>默认模型</b><small>须写支持图片输入的模型 ID。</small></span>
                      <input type="text" maxLength={200} value={modelVal} onChange={(e) => setModelVal(e.target.value)} placeholder="模型 ID" autoComplete="off" />
                    </label>
                  </div>
                )}
              </div>
              <p className="settings-help">采用 Chat Completions 格式，相关记录与报告图片会发送到所选服务；Magpie 会做转发与适配。</p>
              <div className="settings-form-footer">
                <p id="aiConnectionStatus" role="status">{connMsg}</p>
                <button className="btn btn-primary" type="submit" disabled={savingConn}>{savingConn ? '保存中…' : '保存连接'}</button>
              </div>
            </form>
          </section>
        )}

        {section === 'mcp' && (
          <section className="settings-panel">
            <header className="settings-panel-head"><h2>MCP</h2><p>让 agent 读取档案与管理记录</p></header>
            <h3 className="settings-section-title">连接配置</h3>
            <div className="settings-card">
              <div className="setting-row"><div><b>连接方式</b><p>先启动健康档案，再将近配置添加到 MCP 客户端。</p></div><span className="setting-value">stdio</span></div>
              <div className="setting-row"><div><b>数据范围</b><p>记录按当前指定的成员 ID，修改后刷新页面查看。</p></div><span className="setting-value">按成员隔离</span></div>
            </div>
            <h3 className="settings-section-title">客户端配置</h3>
            <div className="settings-card settings-code-card">
              <div className="setting-row"><b>MCP 服务器配置</b><button className="settings-action" type="button" onClick={() => void copyMcp()}>复制配置 <Icon name="download" /></button></div>
              <pre className="connection-code">{mcp ? JSON.stringify(mcp, null, 2) : '加载中…'}</pre>
            </div>
            {mcpMsg ? <p className="settings-help" role="status">{mcpMsg}</p> : null}
            <p className="settings-help">凭证由本机桥接程序自动读取，密钥不会显示在配置中。</p>
          </section>
        )}

        {section === 'about' && (
          <section className="settings-panel">
            <header className="settings-panel-head"><h2>关于</h2><p>健康档案的版本信息与更新记录。</p></header>
            <AboutContents release={release} />
          </section>
        )}
      </div>
    </div>
  );
}
