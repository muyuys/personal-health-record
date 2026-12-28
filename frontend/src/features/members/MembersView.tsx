import { useEffect, useState } from 'react';
import { useHead } from '../../components/head';
import {
  archiveMemberLabel,
  clearMembersReturnRoute,
  publishArchiveProfiles,
  readMembersReturnRoute,
  useArchiveIdentity,
} from '../../components/ArchiveIdentity';
import { api } from '../../api/client';
import { getActiveProfile, switchProfile } from '../../api/profile';

interface Member {
  id: string;
  name: string;
  relation?: string;
}

const memberNameForList = (m: Member) => (typeof m.name === 'string' && m.name.trim()) || '未命名成员';

export function MembersView({ go }: { go: (to: string) => void }) {
  const { setHead } = useHead();
  const archiveIdentity = useArchiveIdentity();
  const [members, setMembers] = useState<Member[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editingId, setEditingId] = useState('');
  const [name, setName] = useState('');
  const [relation, setRelation] = useState('');
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  const [returnTo, setReturnTo] = useState('');
  const active = getActiveProfile();

  // 等 Shell 记录好进入成员管理前的页面地址后再读取，保证首次进入也能显示「返回刚才的页面」。
  useEffect(() => {
    const syncReturnRoute = () => setReturnTo(readMembersReturnRoute());
    syncReturnRoute();
    const timer = window.setTimeout(syncReturnRoute, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    setHead({
      eyebrow: '家庭健康档案',
      title: '成员管理',
      sub: '每位成员独立保存记录、报告、问答和备份。',
      actions: (
        <button className="btn" type="button" onClick={() => go('settings')}>
          设置
        </button>
      ),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.ai.profiles();
      const list = (res.profiles as Member[]) || [];
      setMembers(list);
      publishArchiveProfiles(list, getActiveProfile());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const resetForm = () => {
    setEditingId('');
    setName('');
    setRelation('');
    setStatus('');
  };

  const startEdit = (m: Member) => {
    setEditingId(m.id);
    setName(m.name);
    setRelation(m.relation || '');
    setStatus('');
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const savedName = name.trim();
    if (!savedName) {
      setStatus('请填写称呼');
      return;
    }
    const editing = !!editingId;
    const editingActive = editing && editingId === active;
    setSaving(true);
    setStatus('');
    try {
      await api.ai.saveProfile({
        ...(editingId ? { id: editingId } : {}),
        name: savedName,
        relation: relation.trim(),
      });
      resetForm();
      await load();
      setStatus(
        editingActive
          ? `已保存，当前档案已更新为「${savedName}」`
          : editing
            ? `已保存成员「${savedName}」`
            : `已添加成员「${savedName}」`,
      );
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  // 切换成员先切回原任务地址，再整页重载切换成员：可回到原任务，但旧页面草稿随重载丢弃、不会带过去。
  const switchTo = (m: Member) => {
    const target = returnTo || readMembersReturnRoute();
    if (target) {
      clearMembersReturnRoute();
      setReturnTo('');
      location.hash = target;
    }
    switchProfile(m.id);
  };

  const returnToTask = () => {
    if (!returnTo) return;
    const target = returnTo.replace(/^#\//, '');
    clearMembersReturnRoute();
    setReturnTo('');
    go(target);
  };

  const activeMember = members.find((m) => m.id === active);
  // 只展示真实称呼；列表未返回或读取失败时用中性文字，不回退到默认名，也不暴露技术 ID。
  const activeName = archiveIdentity.status === 'ready'
    ? archiveIdentity.label
    : activeMember
      ? archiveMemberLabel(activeMember.name)
      : '当前成员';

  return (
    <div className="feature-settings">
      <section>
        <div>
          <h2>家庭成员</h2>
          <p>
            当前正在查看：<b>{activeName}</b>。这是同一台电脑上的家庭档案，成员切换不提供独立账户登录。
          </p>
          {returnTo ? (
            <p className="hint" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              <button className="btn btn-mini" type="button" onClick={returnToTask}>
                返回刚才的页面
              </button>
              <span>返回原任务时不会带上之前未保存的草稿。</span>
            </p>
          ) : null}
        </div>
        <div className="feature-panel">
          {loading ? (
            <p role="status">正在读取成员…</p>
          ) : error ? (
            <p className="notice notice--danger" role="alert">
              {error}
            </p>
          ) : (
            <ul className="member-list">
              {members.map((m) => (
                <li key={m.id}>
                  <span>
                    <b>{memberNameForList(m)}</b>
                    <small>{m.relation || '关系未填写'}</small>
                  </span>
                  <div className="member-row-actions">
                    {m.id !== active ? (
                      <button
                        className="btn btn-mini"
                        type="button"
                        title="切换成员会重新载入页面，不带入未保存的草稿"
                        onClick={() => switchTo(m)}
                      >
                        切换档案
                      </button>
                    ) : (
                      <span className="member-current-label">当前档案</span>
                    )}
                    <button className="btn btn-mini" type="button" onClick={() => startEdit(m)}>
                      编辑
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <form id="memberForm" onSubmit={submit}>
            <h3>{editingId ? '编辑成员' : '添加成员'}</h3>
            <label>
              称呼
              <input
                name="name"
                required
                maxLength={60}
                placeholder="填写成员称呼"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              与我的关系
              <input
                name="relation"
                maxLength={40}
                placeholder="如：本人、父亲、母亲"
                value={relation}
                onChange={(e) => setRelation(e.target.value)}
              />
            </label>
            <button className="btn btn-primary" type="submit" disabled={saving}>
              {saving ? '保存中…' : '保存成员'}
            </button>
            <button className="btn" type="button" onClick={resetForm}>
              取消编辑
            </button>
            <p role="status" id="memberStatus">
              {status}
            </p>
          </form>
        </div>
      </section>
    </div>
  );
}
