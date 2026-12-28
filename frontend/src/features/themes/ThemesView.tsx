// 健康主题：保留旧前端 ARCHIVE.issues 的静态主题，并支持当前成员自定义主题的增删改查。
// 自定义主题保存在 data.organizer?.themes 数组，通过 api.putOrganizer 只提交 themes 顶层键；
// 关联一律保存真实记录 ID，失效引用会在主题内标出并可移除，不影响任何原始档案。
import { useEffect, useMemo, useRef, useState } from 'react';
import { useHead } from '../../components/head';
import { Icon } from '../../components/icons';
import { useModal } from '../../components/Modal';
import { useStore } from '../../store/useStore';
import { showWriteError } from '../../lib/writeFeedback';
import { api } from '../../api/client';
import { getActiveProfile } from '../../api/profile';
import { ARCHIVE } from '../../lib/archive';
import type { TodoItem } from '../../api/types';
import {
  THEME_LINK_KINDS,
  buildThemeRecordIndex,
  cloneThemeLinks,
  emptyThemeLinks,
  makeCustomTheme,
  readCustomThemes,
  removeTheme,
  resolveThemeLinks,
  themeSearchHaystack,
  themeTimeline,
  unlinkThemeRecord,
  upsertTheme,
  type CustomTheme,
  type ThemeData,
  type ThemeLinkKind,
  type ThemeLinks,
} from './themesModel';
import './ThemesView.css';

const uid = () => 'todo' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

interface AIssueEvidence { type: string; text: string }
interface AIssueFile { name: string; href: string; meta: string }
interface AIssueTimeline { date: string; text: string }
interface AIssue {
  id: string; name: string; status: string; lastDate: string; lastLabel: string;
  card?: string; head: string; evidence: AIssueEvidence[]; need: string; userNote?: string;
  files: AIssueFile[]; timeline: AIssueTimeline[];
}
interface StatusMeta { label: string; tone: string }

const ISSUES: AIssue[] = (ARCHIVE.issues ?? []) as unknown as AIssue[];
const STATUSES: Record<string, StatusMeta> = {
  active: { label: '记录中', tone: 'green' },
  followup: { label: '待随访', tone: 'amber' },
  monitor: { label: '监测中', tone: 'green' },
  history: { label: '历史记录', tone: 'mute' },
  pending: { label: '待补充', tone: 'amber' },
  stub: { label: '仅目录', tone: 'mute' },
  ...((ARCHIVE.statuses ?? {}) as unknown as Record<string, StatusMeta>),
};

const EVIDENCE_TAG: Record<string, string> = {
  '医院报告': 'report',
  '本人描述': 'self',
  '建议计划': 'plan',
  '辅助分析': 'analysis',
};
function tagClass(t: string) { return EVIDENCE_TAG[t] || 'analysis'; }
function statusChip(status: string) {
  const s = STATUSES[status] || { label: status, tone: 'mute' };
  return <span className={`chip chip-sm tone-${s.tone}`}>{s.label}</span>;
}

const FOLLOW: Record<string, string> = { visit: '复诊', exam: '定期检查', lab: '复查化验', other: '其他' };

interface ThemeView {
  id: string;
  name: string;
  listName: string;
  source: 'static' | 'custom';
  status: string;
  head: string;
  lastDate: string;
  lastLabel: string;
  search: string;
  staticIssue?: AIssue;
  custom?: CustomTheme;
}

interface ThemeEditorDraft {
  id: string;
  name: string;
  summary: string;
  status: string;
  note: string;
  advice: string;
  nextPlan: string;
  links: ThemeLinks;
  createdAt: number;
}

interface SnapshotWriteResult { ok: boolean; snapshotVersion?: string }
type OrganizerClient = {
  putOrganizer: (patch: Record<string, unknown>, version: string | undefined) => Promise<SnapshotWriteResult>;
};

async function putOrganizer(patch: Record<string, unknown>, version: string | undefined): Promise<SnapshotWriteResult> {
  // 其他组实现的契约：api.putOrganizer(patch, version) 仅替换 patch 中的顶层键。
  const client = api as unknown as OrganizerClient;
  return client.putOrganizer(patch, version);
}

function formatStamp(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return '未记录';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '未记录';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function draftFromCustom(theme: CustomTheme): ThemeEditorDraft {
  return {
    id: theme.id,
    name: theme.name,
    summary: theme.summary,
    status: theme.status || 'active',
    note: theme.note,
    advice: theme.advice,
    nextPlan: theme.nextPlan,
    links: cloneThemeLinks(theme.links),
    createdAt: theme.createdAt,
  };
}

export function ThemesView({ go, initialId }: { go: (to: string) => void; initialId?: string }) {
  const { data, reload } = useStore();
  const { setHead } = useHead();
  const { confirm, toast } = useModal();
  const todos = data?.todoItems ?? [];
  const issueStatus = (data?.issueStatus ?? {}) as Record<string, { status?: string; note?: string }>;
  const done = (data?.done ?? {}) as Record<string, boolean>;
  const [filter, setFilter] = useState('');
  const [search, setSearch] = useState('');
  const [sel, setSel] = useState(initialId || '');
  const [newTodo, setNewTodo] = useState('');
  const [editingStatus, setEditingStatus] = useState(false);
  const [statusDraft, setStatusDraft] = useState({ status: 'monitor', note: '' });
  const [editor, setEditor] = useState<ThemeEditorDraft | null>(null);
  const [editorError, setEditorError] = useState('');
  const [linkQuery, setLinkQuery] = useState('');
  const [savingTheme, setSavingTheme] = useState(false);
  const [deletingTheme, setDeletingTheme] = useState('');
  const [removingLink, setRemovingLink] = useState('');

  const recordIndex = useMemo(
    () => buildThemeRecordIndex(data as unknown as ThemeData | null),
    [data],
  );
  const customThemes = useMemo(
    () => readCustomThemes(data as unknown as ThemeData | null),
    [data],
  );

  // 成员切换后丢弃旧成员的主题编辑草稿与选择，避免把草稿写进另一位成员的档案。
  const profileRef = useRef(getActiveProfile());
  useEffect(() => {
    const pid = getActiveProfile();
    if (pid === profileRef.current) return;
    profileRef.current = pid;
    setEditor(null);
    setEditorError('');
    setLinkQuery('');
    setEditingStatus(false);
    setSel(initialId || '');
    setFilter('');
    setSearch('');
  }, [data, initialId]);

  const effectiveStatus = (i: AIssue) => {
    const st = issueStatus[i.id]?.status;
    return st && STATUSES[st] ? st : i.status;
  };

  const allThemes = (() => {
    const staticItems: ThemeView[] = ISSUES.map((issue) => {
      const status = effectiveStatus(issue);
      const searchText = [
        issue.id, issue.name, issue.head, issue.need, issue.userNote || '', issueStatus[issue.id]?.note || '',
        ...issue.evidence.flatMap((e) => [e.type, e.text]),
        ...issue.files.flatMap((f) => [f.name, f.meta]),
        ...issue.timeline.flatMap((t) => [t.date, t.text]),
      ].join(' ').toLowerCase();
      return {
        id: issue.id,
        name: issue.name,
        listName: issue.name,
        source: 'static',
        status,
        head: issue.head,
        lastDate: issue.lastDate,
        lastLabel: issue.lastLabel,
        search: searchText,
        staticIssue: issue,
      };
    });
    const customItems: ThemeView[] = customThemes
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt)
      .map((theme) => {
        const timeline = themeTimeline(theme, recordIndex);
        const latest = timeline.find((item) => !!item.record?.date);
        const head = theme.summary || theme.advice || theme.nextPlan || theme.note || '自定义健康主题';
        return {
          id: theme.id,
          name: theme.name,
          listName: theme.name,
          source: 'custom',
          status: theme.status || 'active',
          head,
          lastDate: latest?.record?.date || '未记录',
          lastLabel: latest ? latest.kindLabel : '自定义主题',
          search: themeSearchHaystack(theme, recordIndex),
          custom: theme,
        };
      });
    const combined = [...staticItems, ...customItems];
    const nameTotals = new Map<string, number>();
    for (const theme of combined) {
      const key = theme.name.trim().toLowerCase();
      nameTotals.set(key, (nameTotals.get(key) || 0) + 1);
    }
    const nameSeen = new Map<string, number>();
    return combined.map((theme) => {
      const key = theme.name.trim().toLowerCase();
      const total = nameTotals.get(key) || 1;
      const index = (nameSeen.get(key) || 0) + 1;
      nameSeen.set(key, index);
      return { ...theme, listName: total > 1 ? `${theme.name}（第 ${index}/${total} 个）` : theme.name };
    });
  })();

  const counts: Record<string, number> = { '': allThemes.length };
  allThemes.forEach((theme) => { counts[theme.status] = (counts[theme.status] || 0) + 1; });
  const filters: [string, string, number][] = [
    ['', '全部', counts[''] || 0],
    ['active', '记录中', counts.active || 0],
    ['followup', (STATUSES.followup?.label) || '待随访', counts.followup || 0],
    ['monitor', '监测中', counts.monitor || 0],
    ['history', '历史记录', counts.history || 0],
    ['pending', '待补充', counts.pending || 0],
    ['stub', '仅目录', counts.stub || 0],
  ];
  const visibleFilters = filters.filter(([, , n]) => n > 0);
  const query = search.trim().toLowerCase();
  const list = allThemes.filter((theme) =>
    (!filter || theme.status === filter) && (!query || theme.search.includes(query)));
  const cur = allThemes.find((theme) => theme.id === sel) || list[0];
  const staticCur = cur?.staticIssue;
  const customCur = cur?.custom;

  const beginCreate = () => {
    setEditingStatus(false);
    setEditorError('');
    setLinkQuery('');
    setEditor({
      id: '', name: '', summary: '', status: 'active', note: '', advice: '', nextPlan: '',
      links: emptyThemeLinks(), createdAt: 0,
    });
  };
  const beginCreateRef = useRef(beginCreate);
  beginCreateRef.current = beginCreate;

  useEffect(() => {
    setHead({
      eyebrow: '',
      title: '健康主题',
      sub: `${allThemes.length} 个主题　·　医院报告、本人描述与辅助分析分开标注`,
      actions: (
        <>
          <button className="btn btn-primary" type="button" onClick={() => beginCreateRef.current()}><Icon name="plus" />新建主题</button>
          <a className="btn btn-ghost" href="#/labs">检验指标 →</a>
        </>
      ),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allThemes.length]);

  const beginEdit = (i: AIssue) => { setStatusDraft({ status: effectiveStatus(i), note: issueStatus[i.id]?.note || '' }); setEditingStatus(true); };
  const openEditTheme = (theme: CustomTheme) => {
    setEditingStatus(false);
    setEditorError('');
    setLinkQuery('');
    setEditor(draftFromCustom(theme));
  };
  const cancelEditor = () => {
    if (savingTheme) return;
    setEditor(null);
    setEditorError('');
    setLinkQuery('');
  };

  const saveStatus = async () => {
    if (!staticCur) return;
    const next = { ...issueStatus, [staticCur.id]: { status: statusDraft.status, note: statusDraft.note, updatedAt: Date.now() } };
    try {
      await api.putIssueStatus(next, data?.snapshotVersion);
      await reload();
      setEditingStatus(false);
    } catch (error) {
      showWriteError(error);
    }
  };

  const patchEditor = (patch: Partial<ThemeEditorDraft>) => {
    setEditor((prev) => (prev ? { ...prev, ...patch } : prev));
    if (patch.name !== undefined) setEditorError('');
  };
  const toggleLink = (kind: ThemeLinkKind, id: string, checked: boolean) => {
    setEditor((prev) => {
      if (!prev) return prev;
      const current = prev.links[kind];
      const links = cloneThemeLinks(prev.links);
      links[kind] = checked ? (current.includes(id) ? current : [...current, id]) : current.filter((item) => item !== id);
      return { ...prev, links };
    });
  };

  const saveTheme = async () => {
    if (!editor || savingTheme) return;
    const name = editor.name.trim();
    if (!name) {
      setEditorError('请填写主题标题。');
      return;
    }
    setEditorError('');
    const now = Date.now();
    const nextTheme = makeCustomTheme(
      {
        name,
        summary: editor.summary,
        status: editor.status,
        note: editor.note,
        advice: editor.advice,
        nextPlan: editor.nextPlan,
        links: editor.links,
      },
      editor.id ? { id: editor.id, createdAt: editor.createdAt } : undefined,
      now,
    );
    const nextThemes = upsertTheme(customThemes, nextTheme);
    setSavingTheme(true);
    try {
      await putOrganizer({ themes: nextThemes }, data?.snapshotVersion);
      await reload();
      const wasNew = !editor.id;
      setEditor(null);
      setEditorError('');
      setLinkQuery('');
      setEditingStatus(false);
      if (wasNew) {
        setFilter('');
        setSearch('');
      }
      setSel(nextTheme.id);
      toast(wasNew ? '已新建主题' : '已保存主题');
    } catch (error) {
      // 保存失败时保留当前编辑草稿，用户可核对后重试。
      showWriteError(error);
      setEditorError(error instanceof Error ? error.message : '保存失败，请重试。');
    } finally {
      setSavingTheme(false);
    }
  };

  const deleteTheme = async (theme: CustomTheme) => {
    if (deletingTheme) return;
    const ok = await confirm({
      title: '删除这个自定义主题？',
      message: `将删除主题「${theme.name}」。这只解除主题与就诊、报告、检验指标、生命体征、用药和待办之间的链接，不会删除任何原始档案记录。`,
      confirmText: '删除主题（不删档）',
      cancelText: '取消',
      danger: true,
    });
    if (!ok) return;
    const nextThemes = removeTheme(customThemes, theme.id);
    setDeletingTheme(theme.id);
    try {
      await putOrganizer({ themes: nextThemes }, data?.snapshotVersion);
      await reload();
      setSel((current) => (current === theme.id ? '' : current));
      setEditor((current) => (current && current.id === theme.id ? null : current));
      setEditingStatus(false);
      toast('已删除主题，只解除链接，原始记录未删除');
    } catch (error) {
      showWriteError(error);
    } finally {
      setDeletingTheme('');
    }
  };

  const removeLink = async (theme: CustomTheme, kind: ThemeLinkKind, refId: string) => {
    const key = kind + ':' + refId;
    if (removingLink) return;
    setRemovingLink(key);
    const nextThemes = unlinkThemeRecord(customThemes, theme.id, kind, refId);
    try {
      await putOrganizer({ themes: nextThemes }, data?.snapshotVersion);
      await reload();
      setEditor((current) => {
        if (!current || current.id !== theme.id) return current;
        const links = cloneThemeLinks(current.links);
        links[kind] = links[kind].filter((id) => id !== refId);
        return { ...current, links };
      });
    } catch (error) {
      showWriteError(error);
    } finally {
      setRemovingLink('');
    }
  };

  const addTodo = async () => {
    if (!newTodo.trim()) return;
    const next: TodoItem[] = [...todos, { id: uid(), text: newTodo.trim(), groupName: '我新增的待办', meta: '', flag: '', createdAt: Date.now(), dueDate: '', followType: 'other' } as unknown as TodoItem];
    try {
      await api.putTable('todos', next, data?.snapshotVersion);
      await reload();
      setNewTodo('');
    } catch (error) {
      showWriteError(error);
    }
  };
  const toggleTodo = async (id: string) => {
    try {
      await api.putState({ weights: data?.weights, done: { ...done, [id]: !done[id] } }, data?.snapshotVersion);
      await reload();
    } catch (error) {
      showWriteError(error);
    }
  };
  const delTodo = async (id: string) => {
    try {
      await api.putTable('todos', todos.filter((t) => t.id !== id), data?.snapshotVersion);
      await reload();
    } catch (error) {
      showWriteError(error);
    }
  };

  const openCount = todos.filter((t) => !done[t.id]).length;

  const resolvedCur = customCur ? resolveThemeLinks(customCur, recordIndex) : null;
  const timelineCur = customCur ? themeTimeline(customCur, recordIndex) : [];
  const adviceCur = resolvedCur
    ? resolvedCur.visits
        .filter((link) => !link.missing && link.record?.advice)
        .map((link) => {
          const doctor = link.record?.lines.find((line) => line.label === '医生')?.value || '';
          const source = [link.record?.date, doctor ? `医生 ${doctor}` : '', link.record?.title].filter(Boolean).join(' · ');
          return { key: link.id, source, text: link.record?.advice || '' };
        })
    : [];
  const nextTodosCur = resolvedCur
    ? resolvedCur.todos.filter((link) => !link.missing && link.record)
    : [];

  return (
    <div className="stack">
      {editor && (
        <section className="card theme-editor">
          <div className="theme-editor-head">
            <div>
              <h2>{editor.id ? '编辑主题' : '新建主题'}</h2>
              <p className="hint">主题只保存在当前成员档案里；关联按真实记录 ID 建立，不会改动原始记录。</p>
            </div>
            <button className="btn-plain" type="button" onClick={cancelEditor} disabled={savingTheme}>取消</button>
          </div>

          <div className="form-grid theme-editor-form">
            <label className="field wide"><span>主题标题 *</span>
              <input
                value={editor.name}
                maxLength={80}
                autoFocus
                placeholder="例如：血压管理"
                onChange={(e) => patchEditor({ name: e.target.value })}
              />
            </label>
            <label className="field"><span>状态</span>
              <select value={editor.status} onChange={(e) => patchEditor({ status: e.target.value })}>
                {Object.entries(STATUSES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </select>
            </label>
            <label className="field wide"><span>简要说明</span>
              <textarea
                value={editor.summary}
                placeholder="这个主题关注什么？"
                onChange={(e) => patchEditor({ summary: e.target.value })}
              />
            </label>
            <label className="field"><span>医生建议</span>
              <textarea
                value={editor.advice}
                placeholder="选填，例如：继续监测血压，低盐饮食"
                onChange={(e) => patchEditor({ advice: e.target.value })}
              />
            </label>
            <label className="field"><span>下次安排</span>
              <textarea
                value={editor.nextPlan}
                placeholder="选填，例如：三个月后复查"
                onChange={(e) => patchEditor({ nextPlan: e.target.value })}
              />
            </label>
            <label className="field wide"><span>我的备注</span>
              <textarea
                value={editor.note}
                placeholder="选填，记录自己的观察或问题"
                onChange={(e) => patchEditor({ note: e.target.value })}
              />
            </label>
          </div>

          <div className="theme-link-tools">
            <div className="theme-picker-heading">
              <h3>关联记录（可多选）</h3>
              <span className="hint">
                已选 {THEME_LINK_KINDS.reduce((sum, item) => sum + editor.links[item.key].length, 0)} 条
              </span>
            </div>
            <p className="hint">可关联就诊、报告、检验指标、生命体征、用药和待办；重复标题会带序号或日期以便区分。</p>
            <input
              className="theme-link-search"
              type="search"
              value={linkQuery}
              placeholder="筛选可关联记录…"
              aria-label="筛选可关联记录"
              onChange={(e) => setLinkQuery(e.target.value)}
            />
            <div className="theme-picker-grid">
              {THEME_LINK_KINDS.map(({ key, label }) => {
                const selectedIds = editor.links[key];
                const selectedSet = new Set(selectedIds);
                const options = recordIndex.byKind[key];
                const validIds = new Set(options.map((option) => option.id));
                const staleIds = selectedIds.filter((id) => !validIds.has(id));
                const needle = linkQuery.trim().toLowerCase();
                const visibleOptions = needle
                  ? options.filter((option) =>
                      option.searchText.includes(needle)
                      || option.label.toLowerCase().includes(needle)
                      || option.id.toLowerCase().includes(needle))
                  : options;
                return (
                  <fieldset key={key} className="theme-picker-group">
                    <legend>{label}<small>已选 {selectedIds.length}</small></legend>
                    {staleIds.length > 0 && (
                      <div className="theme-stale-block">
                        <p className="hint">失效引用（原记录已不在当前成员档案中）</p>
                        {staleIds.map((id) => (
                          <label key={id} className="theme-check-item is-stale">
                            <input
                              type="checkbox"
                              checked
                              onChange={() => toggleLink(key, id, false)}
                            />
                            <span><b>已失效：{id}</b><small>取消勾选即可从主题中移除这条引用</small></span>
                          </label>
                        ))}
                      </div>
                    )}
                    {visibleOptions.length === 0 ? (
                      <p className="hint theme-picker-empty">{options.length === 0 ? '当前档案暂无可关联记录' : '没有匹配的记录'}</p>
                    ) : (
                      <div className="theme-check-list">
                        {visibleOptions.map((option) => (
                          <label key={option.id} className="theme-check-item">
                            <input
                              type="checkbox"
                              checked={selectedSet.has(option.id)}
                              onChange={(e) => toggleLink(key, option.id, e.target.checked)}
                            />
                            <span><b>{option.label}</b><small>{option.summary}</small></span>
                          </label>
                        ))}
                      </div>
                    )}
                  </fieldset>
                );
              })}
            </div>
          </div>

          {editorError && <p className="notice notice--danger" role="alert">{editorError}</p>}
          <div className="form-actions">
            <button className="btn btn-primary" type="button" disabled={savingTheme} onClick={() => void saveTheme()}>
              {savingTheme ? '保存中…' : '保存主题'}
            </button>
            <button className="btn btn-secondary" type="button" disabled={savingTheme} onClick={cancelEditor}>取消</button>
            <span className="hint">保存成功后自动刷新；失败时会保留当前草稿。</span>
          </div>
        </section>
      )}

      {visibleFilters.length > 0 && (
        <div className="filter-row">
          {visibleFilters.map(([k, label, n]) => (
            <button key={k} className={`filter-chip ${filter === k ? 'on' : ''}`} type="button" onClick={() => setFilter(k)}>{label} {n}</button>
          ))}
        </div>
      )}

      {allThemes.length === 0 ? (
        <section className="card empty">
          <h2>暂无健康主题</h2>
          <p className="hint">当前档案还没有可展示的主题。可以新建一个自定义主题，或先维护就医记录、添加就诊与复诊待办。</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
            <button className="btn btn-primary" type="button" onClick={beginCreate}><Icon name="plus" />新建主题</button>
            <button className="btn btn-secondary" type="button" onClick={() => go('records')}>就医记录</button>
            <button className="btn btn-secondary" type="button" onClick={() => go('new-visit')}>添加就诊</button>
            <button className="btn btn-ghost" type="button" onClick={() => go('todos')}>复诊待办</button>
          </div>
        </section>
      ) : (
      <div className="issues-layout">
        <section className="card issue-list">
          <div className="theme-search-row">
            <input
              type="search"
              value={search}
              placeholder="搜索主题、备注或关联记录…"
              aria-label="搜索主题"
              onChange={(e) => setSearch(e.target.value)}
            />
            {search ? <button className="btn-plain" type="button" onClick={() => setSearch('')}>清空</button> : null}
          </div>
          <div className="list-head">
            <span>{filter ? (STATUSES[filter]?.label || '主题') : '全部主题'}{query ? ' · 搜索' : ''}</span>
            <small>{query ? `${list.length}/${allThemes.length}` : '按最近记录排序'}</small>
          </div>
          {list.length === 0 ? <div className="empty" style={{ margin: 10 }}>{query ? '没有匹配的主题' : '该筛选下暂无主题'}</div> : list.map((t) => (
            <button key={t.id} className={`issue-item ${t.id === cur?.id ? 'on' : ''}`} type="button" onClick={() => {
              setSel(t.id);
              setEditingStatus(false);
              if (editor && editor.id !== t.id) { setEditor(null); setEditorError(''); setLinkQuery(''); }
            }}>
              <span className={`dot ${(STATUSES[t.status]?.tone) || 'mute'}`}></span>
              <span className="nm">{t.listName}{t.source === 'custom' ? <span className="chip chip-sm" style={{ marginLeft: 6 }}>自定义</span> : null}</span>
              <span className="mt">{t.lastDate === '未记录' ? '未记录' : (t.lastDate || '').slice(5)} · {t.lastLabel}</span>
            </button>
          ))}
        </section>

        {cur && staticCur ? (
          <section className="card issue-detail">
            <div className="detail-head">
              <div>
                <h2>{cur.listName} {statusChip(cur.status)}</h2>
                <p className="meta">{staticCur.head}</p>
              </div>
              <button className="detail-edit chip ghost" type="button" onClick={() => beginEdit(staticCur)}>编辑状态 / 备注</button>
            </div>

            {editingStatus && (
              <div className="card" style={{ marginTop: 'var(--sp-3)', background: 'var(--bg-sunken)', padding: 'var(--sp-3)' }}>
                <div className="form-grid">
                  <label className="field"><span>状态</span>
                    <select value={statusDraft.status} onChange={(e) => setStatusDraft((d) => ({ ...d, status: e.target.value }))}>
                      {Object.entries(STATUSES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                    </select>
                  </label>
                  <label className="field"><span>我的备注</span><input value={statusDraft.note} onChange={(e) => setStatusDraft((d) => ({ ...d, note: e.target.value }))} /></label>
                </div>
                <div className="form-actions"><button className="btn btn-primary" type="button" onClick={() => void saveStatus()}>保存</button><button className="btn btn-secondary" type="button" onClick={() => setEditingStatus(false)}>取消</button></div>
              </div>
            )}

            <div className="divider" />
            <div>
              <p className="block-label">证据与不确定性</p>
              {staticCur.evidence.map((e, idx) => (
                <div className="evidence" key={idx}>
                  <span className={`tag ${tagClass(e.type)}`}>{e.type}</span>
                  <p>{e.text}</p>
                </div>
              ))}
            </div>
            <div className="need-box"><b>仍需补充</b><p>{staticCur.need}</p></div>
            {(issueStatus[staticCur.id]?.note || staticCur.userNote) ? (
              <div className="need-box" style={{ background: '#F1ECE0' }}><b>我的备注</b><p>{issueStatus[staticCur.id]?.note || staticCur.userNote}</p></div>
            ) : null}
            {staticCur.files.length ? (
              <div>
                <p className="block-label">关联资料</p>
                {staticCur.files.map((f, idx) => (
                  <a className="file-row" key={idx} href={f.href}><Icon name="file" /><span>{f.name}</span><span className="fm">{f.meta}</span></a>
                ))}
              </div>
            ) : null}
            {staticCur.timeline.length ? (
              <div>
                <p className="block-label">近期检查</p>
                {staticCur.timeline.map((t, idx) => (
                  <div className="tl-row" key={idx}><time>{t.date}</time><p>{t.text}</p></div>
                ))}
              </div>
            ) : null}
            <div className="detail-actions">
              <button className="btn btn-primary" type="button" onClick={() => go('daily')}>记录一次</button>
              <button className="btn btn-ghost" type="button" onClick={() => void saveStatus()}>标记为已复诊</button>
              <span className="hint" style={{ alignSelf: 'center' }}>勾选只同步待办清单，不改变病历文件</span>
            </div>
          </section>
        ) : cur && customCur ? (
          <section className="card issue-detail">
            <div className="detail-head">
              <div>
                <h2>{cur.listName} {statusChip(cur.status)} <span className="chip chip-sm">自定义</span></h2>
                <p className="meta">{customCur.summary || '自定义健康主题'}</p>
                <p className="theme-detail-meta">编号 {customCur.id}　·　创建于 {formatStamp(customCur.createdAt)}　·　最近更新 {formatStamp(customCur.updatedAt)}</p>
              </div>
              <div className="theme-detail-actions">
                <button className="btn btn-secondary" type="button" onClick={() => openEditTheme(customCur)}>编辑主题</button>
                <button className="btn btn-danger-ghost" type="button" disabled={deletingTheme === customCur.id} onClick={() => void deleteTheme(customCur)}>
                  {deletingTheme === customCur.id ? '删除中…' : '删除主题'}
                </button>
              </div>
            </div>

            {customCur.note ? (
              <div className="need-box" style={{ background: '#F1ECE0' }}><b>我的备注</b><p style={{ whiteSpace: 'pre-wrap' }}>{customCur.note}</p></div>
            ) : null}

            <div>
              <div className="need-box theme-info-box">
                <b>医生建议</b>
                {customCur.advice ? <p style={{ whiteSpace: 'pre-wrap' }}>{customCur.advice}</p> : null}
                {adviceCur.map((item) => (
                  <div className="theme-advice-item" key={item.key}>
                    <p className="theme-advice-src">{item.source || '关联就诊'}</p>
                    <p style={{ whiteSpace: 'pre-wrap' }}>{item.text}</p>
                  </div>
                ))}
                {!customCur.advice && adviceCur.length === 0 ? <p>还没有记录医生建议，可在编辑主题时填写，或关联有医嘱的就诊记录。</p> : null}
              </div>
            </div>

            <div>
              <div className="need-box theme-info-box">
                <b>下次安排</b>
                {customCur.nextPlan ? <p style={{ whiteSpace: 'pre-wrap' }}>{customCur.nextPlan}</p> : null}
                {nextTodosCur.map((link) => (
                  <div className="theme-next-item" key={link.id}>
                    <p className="theme-next-title">
                      <span className="chip chip-sm">{link.record?.dueDate ? `到期 ${link.record.dueDate}` : '未定日期'}</span>
                      {' '}{link.record?.title}
                    </p>
                    <p className="hint">{link.record?.summary}</p>
                  </div>
                ))}
                {!customCur.nextPlan && nextTodosCur.length === 0 ? <p>还没有下次复诊或检查安排，可填写下次安排，或关联相关待办。</p> : null}
              </div>
            </div>

            <div>
              <p className="block-label">时间线与记录内容</p>
              {timelineCur.length === 0 ? (
                <p className="hint">还没有关联记录。点击「编辑主题」可多选关联就诊、报告、检验指标、生命体征、用药和待办。</p>
              ) : (
                <div className="theme-timeline">
                  {timelineCur.map((link) => {
                    const record = link.record;
                    const busyKey = link.kind + ':' + link.id;
                    return (
                      <article className={`theme-timeline-item ${link.missing ? 'is-missing' : ''}`} key={busyKey}>
                        <div className="theme-timeline-head">
                          <time>{record?.date || '未记录日期'}</time>
                          <span className="chip chip-sm">{link.kindLabel}</span>
                          <strong>{record ? record.title : '失效引用'}</strong>
                          {link.missing ? <span className="chip chip-sm tone-warn">引用已失效</span> : null}
                          <button
                            className="btn-plain"
                            type="button"
                            disabled={removingLink === busyKey}
                            onClick={() => void removeLink(customCur, link.kind, link.id)}
                          >
                            {removingLink === busyKey ? '处理中…' : '解除引用'}
                          </button>
                        </div>
                        {record ? (
                          <>
                            {record.summary ? <p className="hint" style={{ marginTop: 4 }}>{record.summary}</p> : null}
                            {record.lines.length ? (
                              <dl className="theme-record-lines">
                                {record.lines.map((line, idx) => (
                                  <div key={line.label + idx}>
                                    <dt>{line.label}</dt>
                                    <dd>{line.value}</dd>
                                  </div>
                                ))}
                              </dl>
                            ) : <p className="hint">该记录没有更多文字内容。</p>}
                          </>
                        ) : (
                          <p className="hint" style={{ marginTop: 6 }}>这条关联指向的记录已不存在（ID：{link.id}）。它不影响其他档案，可从主题中解除这条失效引用。</p>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="detail-actions">
              <button className="btn btn-secondary" type="button" onClick={() => openEditTheme(customCur)}>编辑主题与关联</button>
              <button className="btn btn-ghost" type="button" onClick={() => go('daily')}>记录一次</button>
              <span className="hint" style={{ alignSelf: 'center' }}>删除或解除引用只影响主题链接，不删除原始记录</span>
            </div>
          </section>
        ) : <section className="card empty"><p className="hint">请选择一个主题</p></section>}
      </div>
      )}

      {/* 待办清单 */}
      <section className="card">
        <div className="card-head"><h2>待办与提醒</h2><span className="link">{todos.length} 项 · 未完成 {openCount} 项</span></div>
        <p className="hint" style={{ marginTop: 0 }}>勾选只保存在本机，不会写入就医记录；未勾选不代表已预约。</p>
        <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
          <input value={newTodo} onChange={(e) => setNewTodo(e.target.value)} placeholder="添加提醒（预约、检查、取药…）" style={{ flex: 1, minWidth: 0 }} onKeyDown={(e) => { if (e.key === 'Enter') void addTodo(); }} />
          <button className="btn btn-primary" type="button" onClick={() => void addTodo()}><Icon name="plus" />添加</button>
        </div>
        {todos.length === 0 ? <p className="hint">还没有待办。把要跟进的事记下来。</p> : todos.map((t) => (
          <div className="task" key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderBottom: '1px solid var(--line-soft)', opacity: done[t.id] ? 0.55 : 1 }}>
            <button className={`check ${done[t.id] ? 'on' : ''}`} type="button" aria-label={done[t.id] ? '取消完成' : '标记完成'} onClick={() => void toggleTodo(t.id)} style={{ width: 20, height: 20, borderRadius: '50%', border: `1.5px solid ${done[t.id] ? 'var(--pine-600)' : 'var(--line-strong)'}`, background: done[t.id] ? 'var(--pine-600)' : 'transparent', flex: '0 0 auto' }}></button>
            <div style={{ flex: 1 }}>
              <p className="task-text" style={{ margin: 0, textDecoration: done[t.id] ? 'line-through' : 'none' }}>{t.text} {t.followType ? <span className="chip chip-sm">{FOLLOW[t.followType] || t.followType}</span> : null}</p>
              {t.meta || t.dueDate ? <p className="task-meta" style={{ margin: 0, color: 'var(--ink-4)', fontSize: 12 }}>{[t.meta, t.dueDate ? `到期 ${t.dueDate}` : ''].filter(Boolean).join('　·　')}</p> : null}
            </div>
            <button className="btn-plain" type="button" style={{ color: '#B4553F' }} onClick={() => void delTodo(t.id)}>删除</button>
          </div>
        ))}
      </section>
    </div>
  );
}
