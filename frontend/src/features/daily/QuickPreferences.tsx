// 成员快捷测量偏好编辑：只通过 organizer 保存，不用 localStorage；失败保留草稿。
import { useState } from 'react';
import type { Snapshot } from '../../api/types';
import { showWriteError } from '../../lib/writeFeedback';
import {
  DEFAULT_QUICK,
  QUICK_ALLOWED,
  QUICK_META,
  isRecord,
  putOrganizerPatch,
  snapshotOrganizer,
  type QuickSeg,
} from './QuickShared';

export function QuickPreferences({
  data,
  current,
  reload,
  onClose,
}: {
  data: Snapshot | null;
  current: QuickSeg[];
  reload: () => Promise<Snapshot | null>;
  onClose?: () => void;
}) {
  const [draft, setDraft] = useState<QuickSeg[]>(() => current.slice());
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const toggle = (k: QuickSeg) => {
    setDraft((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]));
    setMsg(null);
  };

  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= draft.length) return;
    setDraft((prev) => {
      const next = prev.slice();
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
    setMsg(null);
  };

  const save = async () => {
    setSaving(true);
    setMsg(null);
    try {
      const organizer = snapshotOrganizer(data);
      const prefs = isRecord(organizer.preferences) ? organizer.preferences : {};
      // patch 只替换 organizer 顶层键，保留其中其他偏好与快照其他顶层键
      const nextOrganizer = { ...organizer, preferences: { ...prefs, quick: draft } };
      await putOrganizerPatch({ organizer: nextOrganizer }, data?.snapshotVersion);
      await reload();
      setMsg('已保存快捷测量偏好。');
    } catch (error) {
      showWriteError(error);
      setMsg('保存失败：' + (error instanceof Error ? error.message : String(error)) + '；当前偏好已保留。');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="card">
      <div className="card-head">
        <h2>快捷测量偏好</h2>
        <span className="link">仅调整快捷入口顺序，全部分段仍保留</span>
      </div>
      <div style={{ display: 'grid', gap: 8 }}>
        {QUICK_ALLOWED.map((k) => {
          const idx = draft.indexOf(k);
          const checked = idx >= 0;
          return (
            <div key={k} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, flex: '1 1 180px' }}>
                <input type="checkbox" checked={checked} onChange={() => toggle(k)} />
                <span><b>{QUICK_META[k].label}</b><small style={{ color: 'var(--ink-4)', marginLeft: 8 }}>{QUICK_META[k].hint}</small></span>
              </label>
              {checked && (
                <>
                  <span className="chip chip-sm mute">第 {idx + 1} 位</span>
                  <button className="btn btn-ghost" type="button" disabled={idx <= 0} onClick={() => move(idx, -1)}>上移</button>
                  <button className="btn btn-ghost" type="button" disabled={idx >= draft.length - 1} onClick={() => move(idx, 1)}>下移</button>
                </>
              )}
            </div>
          );
        })}
      </div>
      {msg && <p className="hint" role="status" style={{ margin: '10px 0 0', color: msg.startsWith('保存失败') ? 'var(--st-danger-fg)' : undefined }}>{msg}</p>}
      <div className="form-actions">
        <button className="btn btn-primary" type="button" disabled={saving} onClick={() => void save()}>{saving ? '保存中…' : '保存偏好'}</button>
        <button className="btn btn-secondary" type="button" onClick={() => { setDraft(DEFAULT_QUICK.slice()); setMsg(null); }}>恢复默认</button>
        {onClose && <button className="btn btn-ghost" type="button" onClick={onClose}>收起</button>}
      </div>
    </section>
  );
}
