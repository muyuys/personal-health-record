// 设置：带左侧子导航的设置 shell，复刻老版 js/app.features.js renderSettings。
// 分组：应用/常规、服务/模型连接、服务/MCP、应用信息/关于。一次只显示一个 section。
// 模型连接读写 /api/ai/config；MCP 读 /api/mcp/config；关于读 /assets/release.json。
import { useEffect, useState } from 'react';
import { useHead } from '../../components/head';
import { Icon } from '../../components/icons';
import { publishArchiveProfiles, useArchiveIdentity } from '../../components/ArchiveIdentity';
import { useModal } from '../../components/Modal';
import { useStore } from '../../store/useStore';
import { useRoute } from '../../store/useRoute';
import {
  api,
  type MemberProfile,
  type StandardArchivePreview,
  type StandardExportFormat,
  type StandardImportMapping,
  type StandardMemberPreview,
} from '../../api/client';
import { getCapabilities } from '../../api/runtime';
import { getActiveProfile } from '../../api/profile';
import { QualityCheckPanel } from './QualityCheckPanel';
import { RecoveryHistory } from './RecoveryHistory';
import { BackupCenterPanel } from './BackupCenterPanel';
import { PrivacyCenterPanel } from '../common/PrivacyCenterPanel';
import { MaintenanceCenterPanel } from './MaintenanceCenterPanel';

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
      <p className="about-note">健康信息用于记录与整理，不能替代医生诊断。档案保存在当前连接的数据空间。AI 功能按设置连接模型服务。</p>
    </div>
  );
}

export function SettingsView({ go, initialSection }: { go: (to: string) => void; initialSection?: SectionId }) {
  const { modelSettings, backup, localFileAccess } = getCapabilities();
  const { data, reload } = useStore();
  const { setHead } = useHead();
  const { route } = useRoute();
  const { confirm } = useModal();
  const archiveIdentity = useArchiveIdentity();
  const memberLabel = archiveIdentity.label;
  const querySection = normalizeSection(route.query.section);
  const [section, setSection] = useState<SectionId>(querySection || initialSection || 'general');
  const [search, setSearch] = useState('');
  // ---- 档案质量检查（设置 → 常规，手动触发）----
  const [qualityOpen, setQualityOpen] = useState(false);
  const wantQuality = route.query.quality === '1' && (!querySection || querySection === 'general');

  useEffect(() => {
    if (querySection) {
      setSection(querySection);
    } else if (initialSection) {
      setSection(initialSection);
    }
  }, [querySection, initialSection]);

  useEffect(() => {
    if (wantQuality) setQualityOpen(true);
  }, [wantQuality]);

  // ---- 模型连接 ----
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
  // ---- 标准格式导出/导入（SQLite / CSV 的 ZIP，含全部成员）----
  const [stdFormat, setStdFormat] = useState<StandardExportFormat>('sqlite');
  const [stdArchives, setStdArchives] = useState<StandardArchivePreview[]>([]);
  const [stdMembers, setStdMembers] = useState<StandardMemberPreview[]>([]);
  const [stdBase64, setStdBase64] = useState('');
  const [stdMappings, setStdMappings] = useState<Record<string, { targetCode: string; targetName: string }>>({});
  const [stdMode, setStdMode] = useState<'merge' | 'replace'>('merge');
  const [stdMsg, setStdMsg] = useState('');
  const [stdBusy, setStdBusy] = useState(false);
  const [profiles, setProfiles] = useState<MemberProfile[]>([]);

  const memberDisplayName = (p: MemberProfile) => (typeof p.name === 'string' && p.name.trim()) || '未命名成员';
  const existingMemberNames = Array.from(
    new Set(profiles.map((p) => (typeof p.name === 'string' ? p.name.trim() : '')).filter(Boolean)),
  );

  const refreshProfiles = async () => {
    try {
      const p = await api.ai.profiles();
      const list = p.profiles || [];
      setProfiles(list);
      publishArchiveProfiles(list, getActiveProfile());
      return list;
    } catch {
      return null;
    }
  };

  useEffect(() => {
    setHead({ title: '设置', sub: '' });
    void (async () => {
      if (modelSettings) try {
        const c = await api.ai.config();
        setConn(c);
        setMode(c.mode === 'custom' ? 'custom' : 'magpie');
        setEndpoint(c.custom?.endpoint || '');
        setModelVal(c.custom?.model || '');
      } catch { /* ignore */ }
      if (localFileAccess) try { setMcp(await api.ai.mcpConfig()); } catch { /* ignore */ }
      if (backup) await refreshProfiles();
      try {
        const r = await fetch('/assets/release.json', { cache: 'no-store' });
        setRelease(r.ok ? await r.json() : null);
      } catch { setRelease(null); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const doExport = async () => {
    const ok = await confirm({
      title: '导出当前档案备份？',
      message: [
        `范围：仅当前成员「${memberLabel}」的档案，不含其他成员。`,
        '格式：单个 JSON 备份文件。',
        '附件：包含当前成员的报告图片与 PDF 原件，随 JSON 一起导出。',
      ].join('\n'),
      archiveText: `当前档案：${memberLabel}`,
      confirmText: '确认导出',
      cancelText: '取消',
    });
    if (!ok) return;
    window.location.href = api.exportUrl();
  };

  // 标准格式：ZIP 含全部成员，正文可能含姓名、身份资料，标准 ZIP 不含附件（报告图片、PDF 等）；导出前确认范围、格式与附件边界。
  const doExportStd = async () => {
    const formatName = stdFormat === 'sqlite'
      ? 'SQLite 数据库 ZIP（每个成员一份 .db）'
      : 'CSV ZIP（按成员分组，每张表一个文件）';
    const ok = await confirm({
      title: '导出全部成员（标准格式）？',
      message: [
        '范围：全部成员的档案，不是仅当前成员。',
        '正文可能包含姓名、身份资料与健康记录等个人信息，请妥善保管导出文件。',
        `格式：${formatName}。`,
        '附件：标准 ZIP 不含附件（不含报告图片、PDF 等原件）；需要附件请改用 JSON 当前档案备份。',
      ].join('\n'),
      archiveText: `导出范围：全部成员${existingMemberNames.length ? `（${existingMemberNames.join('、')}）` : ''}`,
      confirmText: '确认导出',
      cancelText: '取消',
    });
    if (!ok) return;
    window.location.href = api.exportStandardUrl(stdFormat);
  };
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
      setStdMembers(r.members || []);
      const initial: Record<string, { targetCode: string; targetName: string }> = {};
      (r.archives || []).forEach((a) => { initial[a.code] = { targetCode: '', targetName: '' }; });
      setStdMappings(initial);
      setStdMsg(`读取到 ${(r.archives || []).length} 份来源档案，请为每份指定目标成员（并入现有成员或新建成员）。`);
    } catch (err: any) {
      setStdArchives([]);
      setStdMembers([]);
      setStdMsg('读取失败：' + (err?.message || err));
    } finally { setStdBusy(false); e.target.value = ''; }
  };
  const doImportStd = async () => {
    if (!stdBase64) { setStdMsg('请先选择并读取导出包'); return; }
    const mappings: StandardImportMapping[] = [];
    const targets: {
      index: number; targetName: string; existing: boolean;
      attachments: { reports: number; dietDays: number; total: number };
    }[] = [];
    const targetVersions: Record<string, string> = {};
    const usedTargets = new Map<string, number>();
    for (let i = 0; i < stdArchives.length; i++) {
      const a = stdArchives[i];
      const m = stdMappings[a.code];
      const targetCode = (m?.targetCode || '').trim();
      if (!targetCode) { setStdMsg(`请为来源档案 ${i + 1} 指定目标成员`); return; }
      const key = targetCode.toLowerCase();
      if (usedTargets.has(key)) {
        setStdMsg(`来源档案 ${i + 1} 与来源档案 ${usedTargets.get(key)} 指向同一目标成员，请为每份来源档案指定不同的目标成员`);
        return;
      }
      usedTargets.set(key, i + 1);
      const existing = profiles.find((p) => p.id === targetCode);
      const previewMember = stdMembers.find((x) => x.code === targetCode);
      const newName = (m?.targetName || '').trim();
      const isExisting = !!(existing || previewMember);
      if (!isExisting && !newName) { setStdMsg(`来源档案 ${i + 1} 的目标不是现有成员，请填写新成员称呼`); return; }
      if (isExisting) {
        if (!previewMember || !previewMember.snapshotVersion) {
          setStdMsg('目标成员在预览后新增或预览版本不可用，请重新读取导出包后再导入');
          return;
        }
        targetVersions[targetCode] = previewMember.snapshotVersion;
      }
      const attachments = previewMember?.attachments || { reports: 0, dietDays: 0, total: 0 };
      targets.push({
        index: i + 1,
        targetName: existing ? memberDisplayName(existing) : (previewMember?.name || newName),
        existing: isExisting,
        attachments,
      });
      mappings.push({ sourceCode: a.code, targetCode, targetName: isExisting ? undefined : newName });
    }
    const targetNames = Array.from(new Set(targets.map((t) => t.targetName)));
    const modeLabel = stdMode === 'merge' ? '合并（跳过已存在的重复记录）' : '覆盖（整表替换目标成员数据）';
    const existingReplaceTargets = stdMode === 'replace' ? targets.filter((t) => t.existing) : [];
    const attachmentTotal = existingReplaceTargets.reduce((sum, t) => sum + (t.attachments.total || 0), 0);
    const reportAttachments = existingReplaceTargets.reduce((sum, t) => sum + (t.attachments.reports || 0), 0);
    const dietAttachments = existingReplaceTargets.reduce((sum, t) => sum + (t.attachments.dietDays || 0), 0);
    const lossWarning = stdMode === 'replace'
      ? (attachmentTotal > 0
        ? `附件损失提醒：标准包不含任何附件，覆盖将清空上述现有成员的附件关联（共 ${attachmentTotal} 个：报告图片/PDF ${reportAttachments} 个、饮食照片 ${dietAttachments} 张）。覆盖后这些附件将无法从档案中打开，请先用「导出当前档案备份（JSON）」保留原件。`
        : '附件损失提醒：标准包不含任何附件，覆盖会清空现有成员当前的附件关联（这些成员当前没有附件）。')
      : '标准包不含附件；合并只追加缺失记录，不会删除目标成员已有的附件关联。';
    const ok = await confirm({
      title: `确认导入 ${stdArchives.length} 份来源档案？`,
      message: [
        `导入方式：${modeLabel}。`,
        '导入目标：',
        ...targets.map((t) => `· 来源档案 ${t.index} → ${t.targetName}（${t.existing ? `现有成员，当前附件 ${t.attachments.total} 个` : '新成员'}）`),
        lossWarning,
        stdMode === 'replace'
          ? '覆盖会整表替换目标成员的现有数据，并先为每个现有目标生成写前历史；若任一目标已变化或历史保存失败，将停止覆盖。'
          : '合并会跳过目标成员已有的重复记录。',
      ].join('\n'),
      archiveText: `导入目标：${targetNames.join('、')}`,
      confirmText: '确认导入',
      cancelText: '取消',
      danger: stdMode === 'replace',
    });
    if (!ok) { setStdMsg('已取消导入，未写入任何数据。'); return; }
    setStdBusy(true); setStdMsg('正在导入…');
    try {
      const r = await api.importStandard({
        fileBase64: stdBase64, format: stdFormat, mappings, mode: stdMode, targetVersions,
      });
      const summary = (r.results || [])
        .map((x) => `${x.targetName || '目标成员'}（检验 ${x.counts?.labs ?? 0} 条）`)
        .join('、');
      setStdMsg('导入成功：' + summary);
      await refreshProfiles();
      await reload();
      setStdArchives([]); setStdMembers([]); setStdMappings({}); setStdBase64('');
    } catch (err: any) {
      setStdMsg('导入失败：' + (err?.message || err));
    } finally { setStdBusy(false); }
  };

  const doImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const input = e.target;
    try {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(await f.text());
      } catch {
        setMsg('导入失败：所选文件不是有效的 JSON 备份。');
        return;
      }
      const ok = await confirm({
        title: '导入 JSON 备份？',
        message: `将用所选备份恢复当前成员「${memberLabel}」的档案数据和报告图片与 PDF 附件。若这份备份属于其他成员，请先切换成员再导入。`,
        archiveText: `导入目标：${memberLabel}（当前档案）`,
        confirmText: '确认导入',
        cancelText: '取消',
      });
      if (!ok) { setMsg('已取消导入，未写入任何数据。'); return; }
      setMsg('正在导入…');
      const r = await api.importBackup(parsed, data?.snapshotVersion);
      setMsg(`已导入到「${memberLabel}」的档案：检验 ${r.labs} 条，报告 ${r.reports} 份。`);
      await reload();
    } catch (err: any) {
      setMsg('导入失败：' + (err?.message || err));
    } finally { input.value = ''; }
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
  const mappedExistingTargets = (() => {
    const seen = new Set<string>();
    const list: { index: number; name: string; info?: StandardMemberPreview }[] = [];
    stdArchives.forEach((a, idx) => {
      const code = (stdMappings[a.code]?.targetCode || '').trim();
      if (!code || seen.has(code.toLowerCase())) return;
      const profile = profiles.find((p) => p.id === code);
      const info = stdMembers.find((m) => m.code === code);
      if (!profile && !info) return;
      seen.add(code.toLowerCase());
      list.push({ index: idx + 1, name: profile ? memberDisplayName(profile) : (info?.name || code), info });
    });
    return list;
  })();
  const mappedAttachmentTotal = mappedExistingTargets.reduce(
    (sum, t) => sum + (t.info?.attachmentCount ?? t.info?.attachments?.total ?? 0), 0,
  );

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
              <div className="setting-row">
                <div>
                  <b>档案质量检查</b>
                  <p>本地检查当前成员（{memberLabel}）的疑似重复就诊、报告与检验，以及单位不一致、时间冲突、字段缺失和附件失效；手动触发，只读不改动记录。</p>
                </div>
                <button
                  className="settings-action"
                  type="button"
                  aria-expanded={qualityOpen}
                  aria-controls={qualityOpen ? 'qualityCheckPanel' : undefined}
                  onClick={() => setQualityOpen((v) => !v)}
                >
                  {qualityOpen ? '收起检查' : '打开检查'} <Icon name="chevron" />
                </button>
              </div>
            </div>
            {qualityOpen ? (
              <div id="qualityCheckPanel" style={{ marginTop: 16, minWidth: 0 }}>
                <QualityCheckPanel data={data} memberLabel={memberLabel} />
              </div>
            ) : null}
            <h3 className="settings-section-title">使用范围</h3>
            <div className="settings-card">
              <div className="setting-row">
                <div><b>模型与 MCP 连接</b><p>所有成员共用同一应用连接，数据按成员隔离存档。</p></div>
                <span className="setting-value">应用级设置</span>
              </div>
            </div>
            {backup ? <>
            <h3 className="settings-section-title">数据备份</h3>
            <div className="settings-card">
              <div className="setting-row">
                <div><b>导出当前档案备份（JSON）</b><p>仅含当前成员（{memberLabel}）的档案和报告图片与 PDF 附件，不含其他成员；可换机器用「导入数据」恢复到当前档案。导出前会确认范围、格式和附件。</p></div>
                <button className="settings-action" type="button" onClick={() => void doExport()}><Icon name="download" />导出</button>
              </div>
              <div className="setting-row">
                <div><b>导入数据（JSON）</b><p>把 JSON 备份恢复到当前档案（{memberLabel}）；导入前会确认目标成员。</p></div>
                <label className="settings-action"><Icon name="upload" />导入<input type="file" accept="application/json,.json" hidden onChange={(e) => void doImport(e)} /></label>
              </div>
            </div>
            {msg ? <p className="settings-help" role="status">{msg}</p> : null}

            <h3 className="settings-section-title">隐私保护模式</h3>
            <PrivacyCenterPanel />

            <h3 className="settings-section-title">全量备份中心（所有成员 + 资料箱 + 原始附件）</h3>
            <BackupCenterPanel />

            <h3 className="settings-section-title">数据维护中心</h3>
            <MaintenanceCenterPanel />

            <h3 className="settings-section-title">写前历史</h3>
            <RecoveryHistory memberLabel={memberLabel} snapshotVersion={data?.snapshotVersion} />

            <h3 className="settings-section-title">标准格式导出 / 导入（全部成员）</h3>
            <div className="settings-card">
              <div className="setting-row">
                <div><b>格式</b><p>ZIP 包含所有成员的档案数据；正文中可能含姓名、身份资料等个人信息；标准 ZIP 不含附件，不包含报告图片、PDF 等原件。</p></div>
                <select value={stdFormat} onChange={(e) => setStdFormat(e.target.value as StandardExportFormat)}>
                  <option value="sqlite">SQLite（每个成员一份 .db，打包 ZIP）</option>
                  <option value="csv">CSV（按成员分组，每张表一个文件，打包 ZIP）</option>
                </select>
              </div>
              <div className="setting-row">
                <div>
                  <b>导出全部成员（标准格式）</b>
                  <p>
                    {stdFormat === 'sqlite'
                      ? '每位成员一份 SQLite 数据库，打包为 ZIP。'
                      : '按成员分组，每张表一个 CSV 文件，打包为 ZIP。'}
                    不含报告图片与 PDF 附件（标准 ZIP 不含附件）；需要附件请用上面的 JSON 当前档案备份。导出前会确认范围、格式与附件边界。
                  </p>
                </div>
                <button className="settings-action" type="button" onClick={() => void doExportStd()}><Icon name="download" />导出</button>
              </div>
              <div className="setting-row">
                <div><b>读取导出包</b><p>选包后列出每份来源档案的记录数、现有成员当前版本与附件数，不写库；随后为每份来源档案指定目标成员。标准 ZIP 不含附件。</p></div>
                <label className="settings-action"><Icon name="upload" />选包<input type="file" accept=".zip,application/zip" hidden onChange={(e) => void onStdFile(e)} /></label>
              </div>
              {stdArchives.length > 0 && (
                <div style={{ padding: 'var(--sp-3) 0' }}>
                  <p className="settings-help" style={{ marginTop: 0 }}>为每份来源档案指定目标成员：选现有成员则并入该成员，选新成员须填写新成员标识与称呼。</p>
                  {stdArchives.map((a, idx) => {
                    const mapping = stdMappings[a.code];
                    const targetCode = mapping?.targetCode || '';
                    const targetExists = profiles.some((p) => p.id === targetCode);
                    return (
                      <div className="setting-row" key={a.code} style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 8 }}>
                        <div>
                          <b>来源档案 {idx + 1}</b>
                          <p>检验 {a.counts?.labs ?? 0} 条 · 报告 {a.counts?.reports ?? 0} 份 · 就诊 {a.counts?.visits ?? 0} 条</p>
                        </div>
                        <div className="field" style={{ display: 'inline-flex', marginRight: 8 }}>
                          <select
                            aria-label={`来源档案 ${idx + 1} 的目标成员`}
                            value={targetExists ? targetCode : '__new__'}
                            onChange={(e) => {
                              const v = e.target.value;
                              setStdMappings((prev) => ({ ...prev, [a.code]: { targetCode: v === '__new__' ? '' : v, targetName: prev[a.code]?.targetName || '' } }));
                            }}
                          >
                            <option value="__new__">＋ 新成员（填写新成员标识与称呼）</option>
                            {profiles.map((p) => <option key={p.id} value={p.id}>{memberDisplayName(p)}</option>)}
                          </select>
                        </div>
                        {!targetExists && (
                          <>
                            <input
                              className="field"
                              aria-label="新成员标识"
                              placeholder="新成员标识（可自填）"
                              style={{ width: 150, maxWidth: '100%' }}
                              value={targetCode}
                              onChange={(e) => setStdMappings((prev) => ({ ...prev, [a.code]: { ...(prev[a.code] || { targetName: '' }), targetCode: e.target.value } }))}
                            />
                            <input
                              className="field"
                              aria-label="新成员称呼"
                              placeholder="新成员称呼"
                              style={{ width: 120, maxWidth: '100%' }}
                              value={mapping?.targetName || ''}
                              onChange={(e) => setStdMappings((prev) => ({ ...prev, [a.code]: { ...(prev[a.code] || { targetCode: '' }), targetName: e.target.value } }))}
                            />
                          </>
                        )}
                      </div>
                    );
                  })}
                  <div className="setting-row">
                    <div><b>导入方式</b><p>合并＝跳过已存在的重复记录；覆盖＝整表替换目标成员的数据，并先为各现有目标生成写前历史。</p></div>
                    <select value={stdMode} onChange={(e) => setStdMode(e.target.value as 'merge' | 'replace')}>
                      <option value="merge">合并（跳过重复）</option>
                      <option value="replace">覆盖（整表替换）</option>
                    </select>
                  </div>
                  {stdMode === 'replace' && mappedExistingTargets.length > 0 && (
                    <p className="settings-help" role="alert" style={{ margin: '8px 0 0' }}>
                      附件损失提醒：标准包不含附件，覆盖将清空现有目标成员的附件关联（共 {mappedAttachmentTotal} 个）：
                      {mappedExistingTargets.map((t) => `${t.name}（${t.info ? `当前附件 ${t.info.attachmentCount} 个：报告图片/PDF ${t.info.attachments?.reports ?? 0}、饮食照片 ${t.info.attachments?.dietDays ?? 0}` : '缺少预览版本，请重新读包'}）`).join('、')}。
                      原有报告图片、PDF 与饮食照片将无法从档案中打开，请先用 JSON 备份保留原件。
                    </p>
                  )}
                  <div className="form-actions" style={{ marginTop: 8 }}>
                    <button className="btn btn-secondary" type="button" disabled={stdBusy} onClick={() => void doImportStd()}>
                      <Icon name="upload" />{stdBusy ? '处理中…' : '按对应关系导入'}
                    </button>
                  </div>
                </div>
              )}
            </div>
            {stdMsg ? <p className="settings-help" role="status">{stdMsg}</p> : null}
            </> : <p className="settings-help">当前部署未启用备份与恢复。</p>}
            <p className="settings-help">当前成员「{memberLabel}」：检验 {data?.labs.length ?? 0} 条，报告 {data?.reports.length ?? 0} 份。</p>
          </section>
        )}

        {section === 'models' && (
          <section className="settings-panel">
            <header className="settings-panel-head"><h2>模型连接</h2><p>选择用于 AI 对话与报告解析的服务</p></header>

            {modelSettings ? <>
            <h3 className="settings-section-title">模型服务</h3>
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
            </> : <p className="settings-help">当前部署由服务端管理模型连接。</p>}
          </section>
        )}

        {section === 'mcp' && (
          <section className="settings-panel">
            <header className="settings-panel-head"><h2>MCP</h2><p>让 agent 读取档案与管理记录</p></header>
            {localFileAccess ? <>
            <h3 className="settings-section-title">连接配置</h3>
            <div className="settings-card">
              <div className="setting-row"><div><b>连接方式</b><p>先启动健康档案，再将近配置添加到 MCP 客户端。</p></div><span className="setting-value">stdio</span></div>
              <div className="setting-row"><div><b>数据范围</b><p>记录按当前指定的成员 ID，修改后刷新页面查看。</p></div><span className="setting-value">按成员隔离</span></div>
            </div>
            <h3 className="settings-section-title">客户端配置</h3>
            <div className="settings-card settings-code-card">
              <div className="setting-row"><b>MCP 服务器配置</b><button className="settings-action" type="button" disabled={!mcp} onClick={() => void copyMcp()}>复制配置 <Icon name="download" /></button></div>
              <pre className="connection-code">{mcp ? JSON.stringify(mcp, null, 2) : '暂无法读取连接配置'}</pre>
            </div>
            {mcpMsg ? <p className="settings-help" role="status">{mcpMsg}</p> : null}
            <p className="settings-help">凭证由本机桥接程序自动读取。</p>
            </> : <p className="settings-help">当前部署未启用本机 MCP 连接。</p>}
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
