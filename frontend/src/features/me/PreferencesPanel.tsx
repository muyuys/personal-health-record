// 我的：当前成员的个人设置（关注项、首页板块、常用日常分段）。
// 读写 data.organizer.preferences，保留其中未知字段；仅提交 preferences 顶层键。
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import { useStore } from '../../store/useStore';
import { useModal } from '../../components/Modal';
import { showWriteError } from '../../lib/writeFeedback';

const MAX_FOCUS = 8;
const DEFAULT_SECTIONS = ['tasks', 'focus', 'recent'];
const DEFAULT_QUICK = ['body', 'vitals', 'symptoms', 'sleep'];
const ALLOWED_SECTIONS = ['tasks', 'focus', 'recent'];
const ALLOWED_QUICK = ['body', 'vitals', 'sleep', 'symptoms'];

const SECTION_LABELS: Record<string, string> = {
  tasks: '接下来要做',
  focus: '重点关注',
  recent: '最近记录',
};

const QUICK_LABELS: Record<string, string> = {
  body: '体重与饮食',
  vitals: '血压等体征',
  sleep: '睡眠',
  symptoms: '症状',
};

function normalizeList(raw: unknown, allowed: string[], fallback: string[], allowEmpty: boolean): string[] {
  if (!Array.isArray(raw)) return [...fallback];
  const seen = new Set<string>();
  const out: string[] = [];
  raw.forEach((item) => {
    if (typeof item !== 'string') return;
    if (!allowed.includes(item) || seen.has(item)) return;
    seen.add(item);
    out.push(item);
  });
  if (out.length === 0) {
    if (allowEmpty && raw.length === 0) return [];
    return [...fallback];
  }
  return out;
}

function normalizeFocus(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  raw.forEach((item) => {
    if (typeof item !== 'string') return;
    const name = item.trim();
    if (!name || seen.has(name) || out.length >= MAX_FOCUS) return;
    seen.add(name);
    out.push(name);
  });
  return out;
}

function moveItem(list: string[], key: string, dir: -1 | 1): string[] {
  const i = list.indexOf(key);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

export function PreferencesPanel({ memberLabel }: { memberLabel?: string }) {
  const { data, reload } = useStore();
  const { toast } = useModal();

  const stored = useMemo(() => {
    const organizer = (data?.organizer ?? {}) as Record<string, unknown>;
    const rawPrefs = organizer.preferences;
    const prefs = rawPrefs && typeof rawPrefs === 'object' && !Array.isArray(rawPrefs)
      ? (rawPrefs as Record<string, unknown>)
      : {};
    return {
      prefs,
      focus: normalizeFocus(prefs.focus),
      sections: normalizeList(prefs.sections, ALLOWED_SECTIONS, DEFAULT_SECTIONS, false),
      quick: normalizeList(prefs.quick, ALLOWED_QUICK, DEFAULT_QUICK, true),
    };
  }, [data?.organizer]);

  const storedKey = JSON.stringify([stored.focus, stored.sections, stored.quick]);
  const [focus, setFocus] = useState<string[]>(stored.focus);
  const [sections, setSections] = useState<string[]>(stored.sections);
  const [quick, setQuick] = useState<string[]>(stored.quick);
  const [focusPick, setFocusPick] = useState('');
  const [focusManual, setFocusManual] = useState('');
  const [saving, setSaving] = useState(false);
  const syncedKeyRef = useRef(storedKey);

  useEffect(() => {
    if (syncedKeyRef.current === storedKey) return;
    syncedKeyRef.current = storedKey;
    setFocus(stored.focus);
    setSections(stored.sections);
    setQuick(stored.quick);
  }, [storedKey, stored]);

  const labNames = useMemo(() => {
    const names = (data?.labs ?? [])
      .map((lab) => (typeof lab?.name === 'string' ? lab.name.trim() : ''))
      .filter(Boolean);
    return Array.from(new Set(names)).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [data?.labs]);

  const pickOptions = labNames.filter((name) => !focus.includes(name));
  const effectivePick = pickOptions.includes(focusPick) ? focusPick : '';

  const addFocus = (raw: string): boolean => {
    const name = raw.trim();
    if (!name) return false;
    if (focus.includes(name)) {
      toast('该关注项已在列表中');
      return false;
    }
    if (focus.length >= MAX_FOCUS) {
      toast(`最多设置 ${MAX_FOCUS} 个关注项`);
      return false;
    }
    setFocus([...focus, name]);
    return true;
  };

  const addPicked = () => {
    if (!effectivePick) return;
    if (addFocus(effectivePick)) setFocusPick('');
  };

  const addManual = () => {
    if (addFocus(focusManual)) setFocusManual('');
  };

  const toggleSection = (key: string) => {
    if (sections.includes(key)) {
      if (sections.length <= 1) {
        toast('首页至少保留一个板块');
        return;
      }
      setSections(sections.filter((item) => item !== key));
    } else {
      setSections([...sections, key]);
    }
  };

  const toggleQuick = (key: string) => {
    if (quick.includes(key)) setQuick(quick.filter((item) => item !== key));
    else setQuick([...quick, key]);
  };

  const savePrefs = async () => {
    if (!data) {
      toast('档案尚未加载，请稍后再试');
      return;
    }
    const nextPrefs = {
      ...stored.prefs,
      focus: normalizeFocus(focus),
      sections: normalizeList(sections, ALLOWED_SECTIONS, DEFAULT_SECTIONS, false),
      quick: normalizeList(quick, ALLOWED_QUICK, DEFAULT_QUICK, true),
    };
    setSaving(true);
    try {
      await api.putOrganizer({ preferences: nextPrefs }, data.snapshotVersion);
      await reload();
      toast(memberLabel ? `已保存「${memberLabel}」的个人设置` : '已保存个人设置');
    } catch (error) {
      showWriteError(error);
    } finally {
      setSaving(false);
    }
  };

  const sectionRows = [...sections, ...ALLOWED_SECTIONS.filter((key) => !sections.includes(key))];
  const quickRows = [...quick, ...ALLOWED_QUICK.filter((key) => !quick.includes(key))];

  return (
    <section className="card">
      <div className="card-head">
        <h2>个人设置</h2>
        <span className="link">仅对当前成员生效</span>
      </div>
      <p className="hint" style={{ margin: '0 0 14px' }}>
        这些设置只影响{memberLabel ? `「${memberLabel}」` : '当前成员'}，不会改动其他成员。
      </p>

      <div className="stack" style={{ gap: 18 }}>
        <div>
          <div className="card-head" style={{ margin: '0 0 8px' }}>
            <h2 style={{ fontSize: 12.5 }}>关注项</h2>
            <span className="link">已选 {focus.length}/{MAX_FOCUS}</span>
          </div>
          {focus.length > 0 ? (
            <div className="chips" style={{ marginBottom: 10 }}>
              {focus.map((name) => (
                <span className="chip" key={name} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  {name}
                  <button
                    className="link-btn"
                    type="button"
                    aria-label={`移除关注项 ${name}`}
                    title="移除"
                    onClick={() => setFocus(focus.filter((item) => item !== name))}
                  >
                    移除
                  </button>
                </span>
              ))}
            </div>
          ) : (
            <p className="hint" style={{ margin: '0 0 10px' }}>尚未设置关注项。</p>
          )}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}>
            <select
              aria-label="从检验名称选择关注项"
              value={effectivePick}
              disabled={focus.length >= MAX_FOCUS || pickOptions.length === 0}
              onChange={(e) => setFocusPick(e.target.value)}
              style={{ minWidth: 180 }}
            >
              <option value="">{pickOptions.length ? '从检验名称选择' : '暂无可用检验名称'}</option>
              {pickOptions.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
            <button
              className="btn btn-secondary btn-mini"
              type="button"
              disabled={!effectivePick || focus.length >= MAX_FOCUS}
              onClick={addPicked}
            >
              添加关注
            </button>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              aria-label="手动填写关注项"
              value={focusManual}
              placeholder="或手动填写关注项"
              disabled={focus.length >= MAX_FOCUS}
              onChange={(e) => setFocusManual(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addManual();
                }
              }}
              style={{ minWidth: 200, flex: 1 }}
            />
            <button
              className="btn btn-secondary btn-mini"
              type="button"
              disabled={!focusManual.trim() || focus.length >= MAX_FOCUS}
              onClick={addManual}
            >
              手填添加
            </button>
          </div>
          {focus.length >= MAX_FOCUS && (
            <p className="hint" style={{ margin: '8px 0 0' }}>已达上限，移除后可继续添加。</p>
          )}
        </div>

        <div className="divider" />

        <div>
          <div className="card-head" style={{ margin: '0 0 4px' }}>
            <h2 style={{ fontSize: 12.5 }}>首页板块</h2>
            <span className="link">勾选显示，箭头调整顺序</span>
          </div>
          <p className="hint" style={{ margin: '0 0 8px' }}>至少保留一个板块，首页按下列顺序显示已勾选的板块。</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {sectionRows.map((key) => {
              const checked = sections.includes(key);
              const idx = sections.indexOf(key);
              return (
                <div
                  key={key}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', border: '1px solid var(--line, #e0dacd)', borderRadius: 8 }}
                >
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 0, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={checked && sections.length <= 1}
                      aria-label={`显示首页板块 ${SECTION_LABELS[key] || key}`}
                      onChange={() => toggleSection(key)}
                    />
                    <span style={{ color: checked ? 'var(--ink-2)' : 'var(--muted-3)' }}>{SECTION_LABELS[key] || key}</span>
                  </label>
                  {checked && (
                    <span style={{ display: 'flex', gap: 4 }}>
                      <button
                        className="btn btn-mini"
                        type="button"
                        title="上移"
                        aria-label={`上移首页板块 ${SECTION_LABELS[key] || key}`}
                        disabled={idx <= 0}
                        onClick={() => setSections(moveItem(sections, key, -1))}
                      >
                        ↑
                      </button>
                      <button
                        className="btn btn-mini"
                        type="button"
                        title="下移"
                        aria-label={`下移首页板块 ${SECTION_LABELS[key] || key}`}
                        disabled={idx < 0 || idx >= sections.length - 1}
                        onClick={() => setSections(moveItem(sections, key, 1))}
                      >
                        ↓
                      </button>
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div className="divider" />

        <div>
          <div className="card-head" style={{ margin: '0 0 4px' }}>
            <h2 style={{ fontSize: 12.5 }}>常用日常分段</h2>
            <span className="link">多选并调整顺序</span>
          </div>
          <p className="hint" style={{ margin: '0 0 8px' }}>选择日常页常用的分段，并按常用顺序排列。</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {quickRows.map((key) => {
              const checked = quick.includes(key);
              const idx = quick.indexOf(key);
              return (
                <div
                  key={key}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', border: '1px solid var(--line, #e0dacd)', borderRadius: 8 }}
                >
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 0, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={checked}
                      aria-label={`常用日常分段 ${QUICK_LABELS[key] || key}`}
                      onChange={() => toggleQuick(key)}
                    />
                    <span style={{ color: checked ? 'var(--ink-2)' : 'var(--muted-3)' }}>{QUICK_LABELS[key] || key}</span>
                  </label>
                  {checked && (
                    <span style={{ display: 'flex', gap: 4 }}>
                      <button
                        className="btn btn-mini"
                        type="button"
                        title="上移"
                        aria-label={`上移日常分段 ${QUICK_LABELS[key] || key}`}
                        disabled={idx <= 0}
                        onClick={() => setQuick(moveItem(quick, key, -1))}
                      >
                        ↑
                      </button>
                      <button
                        className="btn btn-mini"
                        type="button"
                        title="下移"
                        aria-label={`下移日常分段 ${QUICK_LABELS[key] || key}`}
                        disabled={idx < 0 || idx >= quick.length - 1}
                        onClick={() => setQuick(moveItem(quick, key, 1))}
                      >
                        ↓
                      </button>
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="form-actions" style={{ marginTop: 16 }}>
        <button className="btn btn-primary" type="button" disabled={saving || !data} onClick={() => void savePrefs()}>
          {saving ? '保存中…' : '保存设置'}
        </button>
      </div>
    </section>
  );
}
