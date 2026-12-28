// 待办新增/编辑弹窗：对齐老版 js/app.boot.js 的 openTodoForm。
// - 支持「标记为重点（flag）」勾选；
// - 支持从就诊详情进入时的「就诊锁定分组栏（presetGroupName / lockedGroup）」，只读不可编辑。
import { useMemo, useState } from 'react';
import { Icon } from '../../components/icons';
import { useModal } from '../../components/Modal';
import { useStore } from '../../store/useStore';
import { showWriteError } from '../../lib/writeFeedback';
import { api } from '../../api/client';
import { ARCHIVE } from '../../lib/archive';
import type { TodoItem } from '../../api/types';

export const FOLLOW_TYPES: [string, string][] = [
  ['visit', '复诊'],
  ['exam', '定期检查'],
  ['lab', '复查化验'],
  ['other', '其他'],
];

const uid = () => 'todo' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export function isTodoFlagged(flag: TodoItem['flag'] | undefined): boolean {
  if (typeof flag === 'boolean') return flag;
  if (typeof flag === 'number') return flag !== 0;
  if (typeof flag === 'string') return flag.trim() !== '' && flag !== '0' && flag.toLowerCase() !== 'false';
  return false;
}

export function collectTodoGroups(todoItems: TodoItem[], extra?: string): string[] {
  const set = new Set<string>(['我新增的待办']);
  ARCHIVE.todos.forEach((g) => set.add(g.group));
  todoItems.forEach((t) => set.add(t.groupName || '我新增的待办'));
  if (extra && extra.trim()) set.add(extra.trim());
  return Array.from(set);
}

export interface OpenTodoModalArgs {
  todo?: TodoItem | null;
  /** 从就诊详情进入时绑定的强外键 visitId（Task 034） */
  presetVisitId?: string;
  /** 从就诊详情进入时预填并锁定的分组名（如 `就诊 2026-10-15`） */
  presetGroupName?: string;
  /** 可选预填备注（如科室 · 医院） */
  presetMeta?: string;
  /** 可选预填随访类型（新增时生效） */
  presetFollowType?: string;
  /** 新增时必须由用户手动选择并确认到期日，不做推断、不自动写入 */
  requireManualDueDate?: boolean;
  /** 编辑就诊关联待办时锁定分组栏 */
  lockGroup?: boolean;
  onSaved?: () => void;
  onDeleted?: () => void;
}

export function useTodoModal() {
  const { openModal, closeModal } = useModal();
  return (args: OpenTodoModalArgs = {}) => {
    openModal(<TodoModalBody {...args} close={closeModal} />);
  };
}

function TodoModalBody({
  todo,
  presetVisitId,
  presetGroupName,
  presetMeta,
  presetFollowType,
  requireManualDueDate,
  lockGroup,
  onSaved,
  onDeleted,
  close,
}: OpenTodoModalArgs & { close: () => void }) {
  const { data, reload } = useStore();
  const todoItems = data?.todoItems ?? [];
  const isEdit = !!todo;
  const boundVisitId = isEdit ? (todo.visitId || '') : (presetVisitId || '');
  const lockedGroup = Boolean(lockGroup || boundVisitId || (!isEdit && presetGroupName));
  const requiresManualDate = !isEdit && Boolean(requireManualDueDate);

  const initialGroup = isEdit
    ? (todo.groupName || '我新增的待办')
    : (presetGroupName || '我新增的待办');
  const initialFollowType = isEdit
    ? (FOLLOW_TYPES.some(([k]) => k === todo?.followType) ? (todo?.followType || 'visit') : 'visit')
    : (FOLLOW_TYPES.some(([k]) => k === presetFollowType) ? (presetFollowType || 'visit') : 'visit');

  const [draft, setDraft] = useState({
    text: todo?.text || '',
    groupName: initialGroup,
    meta: todo ? (todo.meta || '') : (presetMeta || ''),
    dueDate: todo?.dueDate || '',
    followType: initialFollowType,
    flag: isTodoFlagged(todo?.flag),
  });
  const [saving, setSaving] = useState(false);
  const dueDateConfirmed = /^\d{4}-\d{2}-\d{2}$/.test(draft.dueDate.trim());
  const canSave = !requiresManualDate || dueDateConfirmed;

  const groupOptions = useMemo(
    () => collectTodoGroups(todoItems, draft.groupName),
    [todoItems, draft.groupName],
  );

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.text.trim();
    if (!text) return;
    if (requiresManualDate && !dueDateConfirmed) return;
    setSaving(true);
    try {
      const groupName = lockedGroup ? initialGroup : (draft.groupName.trim() || '我新增的待办');
      let next: TodoItem[];
      if (todo) {
        next = todoItems.map((t) =>
          t.id === todo.id
            ? {
                ...t,
                text,
                groupName,
                meta: draft.meta.trim(),
                dueDate: draft.dueDate,
                followType: draft.followType,
                flag: draft.flag,
                visitId: boundVisitId,
              }
            : t,
        );
      } else {
        const created: TodoItem = {
          id: uid(),
          text,
          groupName,
          meta: draft.meta.trim(),
          flag: draft.flag,
          createdAt: Date.now(),
          dueDate: draft.dueDate,
          followType: draft.followType,
          visitId: boundVisitId,
        };
        next = [created, ...todoItems];
      }
      await api.putTable('todos', next, data?.snapshotVersion);
      await reload();
      onSaved?.();
      close();
    } catch (error) {
      showWriteError(error);
    } finally {
      setSaving(false);
    }
  };

  const del = async () => {
    if (!todo) return;
    if (!window.confirm(`删除待办「${todo.text}」？`)) return;
    setSaving(true);
    try {
      await api.putTable('todos', todoItems.filter((t) => t.id !== todo.id), data?.snapshotVersion);
      await reload();
      onDeleted?.();
      close();
    } catch (error) {
      showWriteError(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="modal-head">
        <div>
          <h2>{isEdit ? '编辑待办' : requiresManualDate ? '添加复诊提醒' : '添加待办'}</h2>
          <p>{requiresManualDate ? '请手动确认复诊日期后再保存，不会自动推断或提前写入。' : '保存到本机数据库；勾选状态与静态待办共用一张表'}</p>
        </div>
        <button className="modal-close" type="button" aria-label="关闭" onClick={close}>
          <Icon name="close" />
        </button>
      </div>

      <form onSubmit={(e) => void save(e)}>
        <div className="form-grid">
          <label className="field wide">
            <span>待办内容 <b>*</b></span>
            <input
              value={draft.text}
              maxLength={200}
              required
              autoFocus
              onChange={(e) => setDraft((d) => ({ ...d, text: e.target.value }))}
              placeholder="例如：3 个月后复查甲功"
            />
          </label>

          <label className="field">
            <span>随访类型</span>
            <select
              value={draft.followType}
              onChange={(e) => setDraft((d) => ({ ...d, followType: e.target.value }))}
            >
              {FOLLOW_TYPES.map(([k, label]) => (
                <option key={k} value={k}>{label}</option>
              ))}
            </select>
          </label>

          <label className="field">
            <span>分组</span>
            <input
              list="todoModalGroups"
              maxLength={40}
              value={draft.groupName}
              readOnly={lockedGroup}
              aria-readonly={lockedGroup || undefined}
              style={lockedGroup ? { background: 'var(--bg-sunken)', color: 'var(--ink-4)' } : undefined}
              onChange={(e) => {
                if (!lockedGroup) setDraft((d) => ({ ...d, groupName: e.target.value }));
              }}
            />
            <datalist id="todoModalGroups">
              {groupOptions.map((g) => <option key={g} value={g} />)}
            </datalist>
            {lockedGroup && <span className="field-hint">由这次就诊自动填写，不可编辑。</span>}
          </label>

          <label className="field">
            <span>补充说明</span>
            <input
              maxLength={120}
              value={draft.meta}
              onChange={(e) => setDraft((d) => ({ ...d, meta: e.target.value }))}
              placeholder="选填，如：科室、时间、要带的材料"
            />
          </label>

          <label className="field">
            <span>{requiresManualDate ? '复诊日期' : '到期日'}{requiresManualDate ? <> <b>*</b></> : null}</span>
            <input
              type="date"
              value={draft.dueDate}
              required={requiresManualDate}
              aria-required={requiresManualDate || undefined}
              onChange={(e) => setDraft((d) => ({ ...d, dueDate: e.target.value }))}
            />
            <span className="field-hint">
              {requiresManualDate
                ? '请手动选择并确认复诊日期后才能保存；不会自动推断或提前写入。'
                : '可留空，有日期会在首页按到期提醒。'}
            </span>
          </label>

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
          <button className="btn btn-primary" type="submit" disabled={saving || !draft.text.trim() || !canSave}>
            {saving ? '保存中…' : requiresManualDate ? '确认添加复诊提醒' : '保存'}
          </button>
          <button className="btn btn-secondary" type="button" onClick={close}>取消</button>
          {isEdit && (
            <button
              className="btn btn-secondary"
              type="button"
              style={{ color: '#B4553F', marginLeft: 'auto' }}
              disabled={saving}
              onClick={() => void del()}
            >
              删除这条
            </button>
          )}
        </div>
      </form>
    </>
  );
}
