// 待办与提醒：复刻旧前端 js/app.views.health.js renderTodos。
// 静态 ARCHIVE.todos 分组卡（勾选只保存在本机 done 表，不写就医记录）
// + 「我新增的待办」可增/改/删（数据库 todoItems，走 api.putTable('todos')），
// 支持「标记为重点（flag）」与就诊锁定分组栏（groupName）。
import { useEffect, useMemo, useState } from 'react';
import { useHead } from '../../components/head';
import { Icon } from '../../components/icons';
import { useStore } from '../../store/useStore';
import { showWriteError } from '../../lib/writeFeedback';
import { api } from '../../api/client';
import { ARCHIVE } from '../../lib/archive';
import { followTypeLabel, daysFromToday, openTodos, allTodos } from '../../lib/todos';
import type { TodoItem } from '../../api/types';
import { FOLLOW_TYPES, collectTodoGroups, isTodoFlagged } from './TodoModal';
import { FollowUpSection } from './FollowUpSection';

const uid = () => 'todo' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

function followChip(t: string) {
  return <span className="chip chip-sm">{followTypeLabel(t)}</span>;
}

function flagChip() {
  return (
    <span
      className="chip chip-sm"
      style={{ color: 'var(--st-danger, #B4553F)', borderColor: 'rgba(180,85,63,0.35)', background: 'rgba(180,85,63,0.08)' }}
    >
      重点
    </span>
  );
}

function readPresetGroupFromHash(): string {
  try {
    const hash = window.location.hash || '';
    const qi = hash.indexOf('?');
    if (qi < 0) return '';
    return new URLSearchParams(hash.slice(qi + 1)).get('group')?.trim() || '';
  } catch {
    return '';
  }
}

export function TodosView({ go }: { go: (to: string) => void }) {
  const { data, reload } = useStore();
  const { setHead } = useHead();
  const [tab, setTab] = useState<'plans' | 'calendar' | 'todos'>(() => {
    try {
      const hash = window.location.hash || '';
      const qi = hash.indexOf('?');
      const t = qi >= 0 ? new URLSearchParams(hash.slice(qi + 1)).get('tab') : '';
      if (t === 'calendar' || t === 'todos' || t === 'plans') return t;
    } catch {
      // ignore
    }
    return 'plans';
  });
  const done = (data?.done ?? {}) as Record<string, boolean>;
  const todoItems = data?.todoItems ?? [];
  const total = data ? allTodos(data).length : 0;
  const open = data ? openTodos(data).length : 0;

  const [editing, setEditing] = useState<TodoItem | null>(null);
  const [lockedGroup, setLockedGroup] = useState(false);
  const [draft, setDraft] = useState<{
    text: string;
    groupName: string;
    meta: string;
    dueDate: string;
    followType: string;
    flag: boolean;
  }>({
    text: '',
    groupName: '我新增的待办',
    meta: '',
    dueDate: '',
    followType: 'visit',
    flag: false,
  });
  const [adding, setAdding] = useState(false);

  const groupOptions = useMemo(
    () => collectTodoGroups(todoItems, draft.groupName),
    [todoItems, draft.groupName],
  );

  // 支持从外部以 #/todos?group=就诊%20YYYY-MM-DD 深链进入并自动预填锁定分组
  useEffect(() => {
    const preset = readPresetGroupFromHash();
    if (preset) {
      setEditing(null);
      setLockedGroup(true);
      setDraft({ text: '', groupName: preset, meta: '', dueDate: '', followType: 'visit', flag: false });
      setAdding(true);
    }
  }, []);

  useEffect(() => {
    setHead({
      eyebrow: '当前档案 · 我的档案',
      title: '待办与提醒',
      sub: '有日期按到期排，没日期不算逾期；未勾选不代表已预约',
      actions: (
        <button className="btn btn-primary" type="button" onClick={() => beginAdd()}><Icon name="plus" />添加提醒</button>
      ),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggle = async (id: string) => {
    try {
      await api.putState({ weights: data?.weights, done: { ...done, [id]: !done[id] } }, data?.snapshotVersion);
      await reload();
    } catch (error) {
      showWriteError(error);
    }
  };

  const beginAdd = (presetGroup?: string) => {
    setEditing(null);
    const lock = Boolean(presetGroup);
    setLockedGroup(lock);
    setDraft({
      text: '',
      groupName: presetGroup || '我新增的待办',
      meta: '',
      dueDate: '',
      followType: 'visit',
      flag: false,
    });
    setAdding(true);
  };
  const beginEdit = (t: TodoItem) => {
    setEditing(t);
    const grp = t.groupName || '我新增的待办';
    // 由就诊强绑定（visitId）或旧版「就诊 YYYY-MM-DD」分组的待办编辑时保持锁定，避免意外脱离对应就诊
    setLockedGroup(Boolean(t.visitId) || /^就诊\s+\d{4}-\d{2}-\d{2}/.test(grp));
    setDraft({
      text: t.text,
      groupName: grp,
      meta: t.meta || '',
      dueDate: t.dueDate || '',
      followType: t.followType || 'visit',
      flag: isTodoFlagged(t.flag),
    });
    setAdding(true);
  };
  const cancel = () => { setAdding(false); setEditing(null); setLockedGroup(false); };

  const save = async () => {
    if (!draft.text.trim()) return;
    const groupName = draft.groupName.trim() || '我新增的待办';
    let next: TodoItem[];
    if (editing) {
      next = todoItems.map((t) =>
        t.id === editing.id
          ? {
              ...t,
              text: draft.text.trim(),
              groupName: lockedGroup ? (editing.groupName || groupName) : groupName,
              meta: draft.meta.trim(),
              dueDate: draft.dueDate,
              followType: draft.followType,
              flag: draft.flag,
            }
          : t,
      );
    } else {
      next = [
        ...todoItems,
        {
          id: uid(),
          text: draft.text.trim(),
          groupName,
          meta: draft.meta.trim(),
          flag: draft.flag,
          createdAt: Date.now(),
          dueDate: draft.dueDate,
          followType: draft.followType,
          visitId: '',
        },
      ];
    }
    try {
      await api.putTable('todos', next, data?.snapshotVersion);
      await reload();
      cancel();
    } catch (error) {
      showWriteError(error);
    }
  };

  const del = async (id: string) => {
    try {
      await api.putTable('todos', todoItems.filter((t) => t.id !== id), data?.snapshotVersion);
      await reload();
    } catch (error) {
      showWriteError(error);
    }
  };

  return (
    <div className="stack">
      <div className="chip-tabs" role="tablist" aria-label="随访与待办视图">
        <button type="button" role="tab" aria-selected={tab === 'plans'} className={'chip-tab' + (tab === 'plans' ? ' is-on' : '')} onClick={() => setTab('plans')}>
          复查与随访计划
        </button>
        <button type="button" role="tab" aria-selected={tab === 'calendar'} className={'chip-tab' + (tab === 'calendar' ? ' is-on' : '')} onClick={() => setTab('calendar')}>
          未来 30 天日历
        </button>
        <button type="button" role="tab" aria-selected={tab === 'todos'} className={'chip-tab' + (tab === 'todos' ? ' is-on' : '')} onClick={() => setTab('todos')}>
          待办清单（未完成 {open}）
        </button>
      </div>

      {tab === 'plans' && <FollowUpSection mode="plans" go={go} />}
      {tab === 'calendar' && <FollowUpSection mode="calendar" go={go} />}

      {tab === 'todos' && (
        <>
          <p className="hint">共 {total} 项，未完成 {open} 项　·　勾选只保存在本机，不会写入就医记录</p>

      <div className="todo-grid">
        {ARCHIVE.todos.map((g) => (
          <section className="card" key={g.group}>
            <div className="card-head">
              <h2>{g.group}</h2>
              <span className="link">{g.items.filter((i) => done[i.id]).length}/{g.items.length}</span>
            </div>
            {g.items.map((t) => (
              <div className={`task ${done[t.id] ? 'done' : ''}`} key={t.id}>
                <button className={`check ${done[t.id] ? 'on' : ''}`} type="button"
                  aria-label={done[t.id] ? '取消完成' : '标记完成'} onClick={() => void toggle(t.id)}>
                  <Icon name="check2" />
                </button>
                <div className="task-body">
                  <p className="task-text">{isTodoFlagged(t.flag) ? flagChip() : null} {t.text} {followChip(t.followType)}</p>
                  <p className={`task-meta ${t.flag ? 'flag' : ''}`}>{t.meta}</p>
                </div>
              </div>
            ))}
          </section>
        ))}
      </div>

      <section className="card">
        <div className="card-head" style={{ margin: '0 0 8px' }}>
          <h2>我新增的待办</h2>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span className="link">{todoItems.length ? todoItems.filter((t) => done[t.id]).length + '/' + todoItems.length : '0 条'}</span>
            <button className="btn btn-mini" type="button" onClick={() => beginAdd()}><Icon name="plus" />添加</button>
          </div>
        </div>

        {adding && (
          <div className="card" style={{ margin: '0 0 12px', background: 'var(--bg-sunken)', padding: 'var(--sp-3)' }}>
            <div className="form-grid">
              <label className="field wide"><span>待办内容</span>
                <input value={draft.text} maxLength={200} autoFocus onChange={(e) => setDraft((d) => ({ ...d, text: e.target.value }))} placeholder="例如：3 个月后复查甲功" /></label>
              <label className="field"><span>类型</span>
                <select value={draft.followType} onChange={(e) => setDraft((d) => ({ ...d, followType: e.target.value }))}>
                  {FOLLOW_TYPES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                </select></label>
              <label className="field"><span>分组</span>
                <input
                  list="todoGroupsInline"
                  maxLength={40}
                  value={draft.groupName}
                  readOnly={lockedGroup}
                  aria-readonly={lockedGroup || undefined}
                  style={lockedGroup ? { background: 'var(--bg-card)', color: 'var(--ink-4)' } : undefined}
                  onChange={(e) => {
                    if (!lockedGroup) setDraft((d) => ({ ...d, groupName: e.target.value }));
                  }}
                />
                <datalist id="todoGroupsInline">
                  {groupOptions.map((g) => <option key={g} value={g} />)}
                </datalist>
                {lockedGroup && <span className="field-hint">由这次就诊自动填写，不可编辑。</span>}
              </label>
              <label className="field"><span>补充说明</span>
                <input maxLength={120} value={draft.meta} onChange={(e) => setDraft((d) => ({ ...d, meta: e.target.value }))} placeholder="选填，如：内分泌科" /></label>
              <label className="field"><span>到期日</span>
                <input type="date" value={draft.dueDate} onChange={(e) => setDraft((d) => ({ ...d, dueDate: e.target.value }))} /></label>
              <label className="field wide" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={draft.flag}
                  style={{ width: 'auto' }}
                  onChange={(e) => setDraft((d) => ({ ...d, flag: e.target.checked }))}
                />
                <span>标记为重点（列表里高亮并优先展示）</span>
              </label>
            </div>
            <div className="form-actions">
              <button className="btn btn-primary" type="button" onClick={() => void save()}>{editing ? '保存' : '添加'}</button>
              <button className="btn btn-secondary" type="button" onClick={cancel}>取消</button>
            </div>
          </div>
        )}

        {todoItems.length ? todoItems.map((t) => {
          const overdue = !done[t.id] && t.dueDate && (daysFromToday(t.dueDate) ?? 0) < 0;
          const flagged = isTodoFlagged(t.flag);
          return (
            <div className={`task ${done[t.id] ? 'done' : ''}`} key={t.id}>
              <button className={`check ${done[t.id] ? 'on' : ''}`} type="button"
                aria-label={done[t.id] ? '取消完成' : '标记完成'} onClick={() => void toggle(t.id)}>
                <Icon name="check2" />
              </button>
              <div className="task-body">
                <p className="task-text">{flagged ? flagChip() : null} {t.text} {followChip(t.followType)}</p>
                <p className={`task-meta ${flagged ? 'flag' : ''}`}>
                  {t.groupName || '我新增的待办'}
                  {t.meta ? `　·　${t.meta}` : ''}
                  {t.dueDate ? `　·　到期 ${t.dueDate}` : ''}
                  {overdue ? '　·　已逾期' : ''}
                </p>
              </div>
              <div style={{ display: 'flex', gap: 4, alignItems: 'center', flex: '0 0 auto' }}>
                <button className="btn-plain" type="button" onClick={() => beginEdit(t)}>编辑</button>
                <button className="btn-plain" type="button" style={{ color: '#B4553F' }} onClick={() => void del(t.id)}>删除</button>
              </div>
            </div>
          );
        }) : (
          <div className="empty" style={{ textAlign: 'left', display: 'flex', gap: 12, alignItems: 'flex-start' }}>
            <span style={{ flex: '0 0 auto', color: 'var(--pine-600)', marginTop: 2 }}><Icon name="check" /></span>
            <div>
              <p style={{ fontWeight: 600, color: 'var(--ink-2)', margin: '0 0 4px' }}>还没有自己新增的待办</p>
              <p className="hint" style={{ margin: '0 0 10px' }}>把要跟进的事（预约、检查、化验、取药等）记下来；到期会在首页提醒。勾选只保存于本机浏览器。</p>
              <button className="btn btn-primary" type="button" onClick={() => beginAdd()}><Icon name="plus" />添加待办</button>
            </div>
          </div>
        )}
      </section>

          <p className="hint">勾选表示“这件事已经处理”，不会写入就医记录；实际就诊后请把结果补到对应主题与时间线。</p>
        </>
      )}
    </div>
  );
}
