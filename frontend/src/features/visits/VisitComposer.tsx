import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, type VisitExtractResult } from '../../api/client';
import { ExtractResultModal, localExtractVisit, normalizeExtractResult } from './ExtractVisit';
import { ConflictError, type Visit, type Report } from '../../api/types';
import { useHead } from '../../components/head';
import { useModal } from '../../components/Modal';
import { useArchiveIdentity } from '../../components/ArchiveIdentity';
import { useStore } from '../../store/useStore';
import { Icon } from '../../components/icons';
import { shrinkImage } from '../../lib/image';
import { buildReportLabels, sortReportsForPicker } from '../../lib/reportLabel';
import { todayISO } from '../../lib/todos';
import { registerLeaveGuard } from '../../lib/leaveGuard';
import { visitReportIds } from '../reports/ReportPicker';

interface Props {
  edit?: Visit;
  presetDate?: string;
  onCancel: () => void;
  onSaved: (id: string) => void;
}

type Draft = Omit<Visit, 'id' | 'createdAt' | 'revision'>;

const VISIT_TYPES = ['门诊', '急诊', '住院', '体检', '线上问诊', '其他'];

const empty = (date?: string, visitType?: string): Draft => ({
  date: date || todayISO(),
  visitType: visitType || '门诊',
  department: '',
  hospital: '',
  doctor: '',
  chief: '',
  diagnosis: '',
  summary: '',
  note: '',
  reportId: '',
});

interface File1 {
  id: string;
  name: string;
  dataUrl: string;
}

// 折叠区，对齐旧 foldHTML
function Fold({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="fold">
      <button className="fold-head" type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="fold-title">{title}</span>
        <span className="fold-note">{note}</span>
        <span className="fold-caret"><Icon name="chevron" /></span>
      </button>
      <div className="fold-body" hidden={!open}>{children}</div>
    </div>
  );
}

export function VisitComposer({ edit, presetDate, onCancel, onSaved }: Props) {
  const store = useStore();
  const reports = store.data?.reports || [];
  const initialDraftRef = useRef<Draft>(edit ? stripMeta(edit) : empty(presetDate, '门诊'));
  const savedRef = useRef(false);
  const [draft, setDraft] = useState<Draft>(() => ({ ...initialDraftRef.current }));
  const [files, setFiles] = useState<File1[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [extractMsg, setExtractMsg] = useState<string | null>(null);
  const [extractError, setExtractError] = useState<string | null>(null);
  const extractingRef = useRef(false);
  const memberName = useArchiveIdentity().label;
  const { setHead } = useHead();
  const { openModal, closeModal, confirm: confirmDialog } = useModal();
  const camRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // 页头按钮需要拿到最新的 onSave（否则会闭包住首次渲染的空 draft）
  const saveRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});
  const pendingLeaveRef = useRef<(() => void) | null>(null);
  const askDiscardRef = useRef<(proceed: () => void) => void>(() => {});

  const changed =
    files.length > 0 ||
    (Object.keys(initialDraftRef.current) as (keyof Draft)[]).some(
      (k) => String(draft[k] ?? '') !== String(initialDraftRef.current[k] ?? ''),
    );
  const isDirty = !savedRef.current && changed;
  const changedRef = useRef(changed);
  changedRef.current = changed;
  const draftRef = useRef(draft);
  draftRef.current = draft;

  // 草稿守卫：站内导航、浏览器返回与成员切换都会先询问；只有明确放弃才继续
  useEffect(
    () =>
      registerLeaveGuard({
        isDirty: () => !savedRef.current && changedRef.current,
        requestLeave: (proceed) => askDiscardRef.current(proceed),
      }),
    [],
  );

  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      // 用户已明确放弃（取消/切成员等即将卸载）时不再弹出原生确认
      if (savedRef.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty]);

  useEffect(() => {
    setHead({
      eyebrow: `当前档案 · ${memberName}`,
      title: edit ? '编辑就诊记录' : '记一次就诊',
      sub: '记得多少写多少，以后随时可以补充',
      actions: (
        <>
          <button className="btn btn-secondary only-desktop" type="button" onClick={() => cancelRef.current()}>取消</button>
          <button className="btn btn-primary only-desktop" type="button" onClick={() => saveRef.current()} disabled={saving}>
            {saving ? '保存中…' : '保存记录'}
          </button>
        </>
      ),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saving, memberName]);

  const set = (k: keyof Draft, v: string) => setDraft((d) => ({ ...d, [k]: v }));

  const openExtractResult = (result: VisitExtractResult, notice: string) => {
    const current = draftRef.current;
    openModal(
      <ExtractResultModal
        result={result}
        notice={notice}
        currentDiagnosis={current.diagnosis}
        currentNote={current.note}
        onApply={({ diagnosis, note }) => {
          setDraft((d) => ({ ...d, diagnosis, note }));
          setExtractMsg('已填入「医生明确诊断」和「医嘱 / 备注」，请展开核对后点击「保存记录」；尚未保存。');
        }}
        close={closeModal}
      />,
      'wide',
    );
  };

  const onLocalExtract = () => {
    const text = draftRef.current.summary.trim();
    if (!text) {
      setExtractError('先写下这次看病的描述，再使用智能整理。');
      return;
    }
    setExtractError(null);
    setExtractMsg(null);
    openExtractResult(localExtractVisit(text), '已在本地按标签分行整理，未发送任何内容；未带标签的文字仍保留在原文中。');
  };

  const onSmartExtract = async () => {
    if (extractingRef.current) return;
    const text = draftRef.current.summary.trim();
    if (!text) {
      setExtractError('先写下这次看病的描述，再使用智能整理。');
      return;
    }
    setExtractError(null);
    setExtractMsg(null);
    extractingRef.current = true;
    setExtracting(true);
    try {
      let status: any = null;
      try {
        const st = await api.ai.status();
        if (st?.configured) status = st;
      } catch {
        status = null;
      }
      if (!status) {
        openExtractResult(localExtractVisit(text), '当前模型配置不可用，已在本地按标签分行整理，未发送任何内容。');
        return;
      }
      const ok = await confirmDialog({
        title: '发送当前描述进行智能整理？',
        message: `将使用当前模型设置「${status.model || '已配置模型'}」整理这段就诊描述。仅发送当前描述文本（${text.length} 字），不包含其他记录、报告、图片或成员信息，也不会写入档案。`,
        confirmText: '确认并发送',
        cancelText: '取消',
      });
      if (!ok) return;
      setExtractMsg('正在整理当前描述…');
      try {
        const res = await api.ai.extractVisit(text);
        openExtractResult(
          normalizeExtractResult(res, text),
          '已使用当前模型整理；仅发送了当前描述，未读取其他档案。请逐项核对后勾选填入。',
        );
        setExtractMsg(null);
      } catch (e) {
        setExtractMsg(null);
        setExtractError((e instanceof Error ? e.message : String(e)) + ' — 未填入任何内容，可重试或改用本地按标签整理。');
      }
    } finally {
      extractingRef.current = false;
      setExtracting(false);
    }
  };

  // 旧 canSaveVisitDraft：有效日期 +（自由记录 | 至少一份附件 | 原因/诊断/医嘱任一）
  const canSave = () => {
    if (!draft.date) return { ok: false, reason: 'date' as const };
    const textOK = String(draft.summary || '').trim().length > 0;
    const attachOK = files.length > 0;
    const proOK = ['chief', 'diagnosis', 'note'].some((k) => String((draft as any)[k] || '').trim().length > 0);
    if (textOK || attachOK || proOK) return { ok: true as const };
    return { ok: false, reason: 'empty' as const };
  };

  const onPickFiles = async (list: FileList | null) => {
    if (!list || !list.length) return;
    for (const f of Array.from(list)) {
      try {
        const dataUrl = await shrinkImage(f);
        const id = 'rep' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        setFiles((prev) => [...prev, { id, name: f.name || '资料', dataUrl }]);
      } catch {
        /* 读不出就跳过 */
      }
    }
  };

  const onSave = async () => {
    setError(null);
    const st = canSave();
    if (!st.ok) {
      setError(st.reason === 'date' ? '请先选择就诊日期。' : '写一句就能保存；也可以先存一份资料。');
      return;
    }
    setSaving(true);
    try {
      // 新图片各自存成报告，全部关联到本次就诊（Task 034：支持一次就诊多份报告）
      const existingIds = edit ? visitReportIds(edit) : [];
      const mergedIds = new Set<string>(existingIds);
      if (draft.reportId) mergedIds.add(draft.reportId);
      if (files.length) {
        const nextReports: Report[] = [...reports];
        for (const f of files) {
          const id = f.id;
          mergedIds.add(id);
          if (reports.some((report) => report.id === id)) continue;
          nextReports.push({
            id,
            date: draft.date || '',
            title: '就诊资料',
            panel: '',
            specimen: '',
            hospital: draft.hospital || '',
            note: '',
            file: f.dataUrl,
            createdAt: Date.now(),
          });
        }
        if (nextReports.length !== reports.length) {
          await api.putTable('reports', nextReports, store.data?.snapshotVersion);
        }
      }
      const reportIds = Array.from(mergedIds);
      const payload = { ...draft, reportIds, reportId: reportIds[0] || '' };
      if (edit) {
        const res = await api.updateVisit({ ...edit, ...payload });
        savedRef.current = true;
        onSaved(res.item.id);
      } else {
        const res = await api.createVisit(payload);
        savedRef.current = true;
        onSaved(res.item.id);
      }
    } catch (e) {
      if (e instanceof ConflictError) {
        setError('这条记录已被其他窗口修改，请返回列表刷新后再改（你的输入仍保留）。');
      } else {
        setError((e instanceof Error ? e.message : String(e)) + ' — 未保存成功，输入已保留。');
      }
    } finally {
      setSaving(false);
    }
  };

  const onDel = async () => {
    if (!edit) return;
    if (!confirm('确定删除这条就诊记录？')) return;
    try {
      await api.deleteVisit(edit.id, edit.revision ?? 0);
      savedRef.current = true;
      store.reload();
      onCancel();
    } catch (e) {
      setError('删除失败：' + (e instanceof Error ? e.message : String(e)));
    }
  };

  const reportOpts = (
    <>
      <option value="">（不关联）</option>
      {buildReportLabels(sortReportsForPicker(reports)).map((o) => (
        <option key={o.id} value={o.id}>{o.label}</option>
      ))}
    </>
  );

  const filledInfo = [['hospital', '医院'], ['department', '科室'], ['doctor', '医生']]
    .filter(([k]) => String((draft as any)[k] || '').trim())
    .map(([, label]) => label);
  const infoSummary = `${draft.visitType || '门诊'} · ${filledInfo.length ? '已填 ' + filledInfo.join('、') : '其他未记录'}`;
  const has = (k: keyof Draft) => String((draft as any)[k] || '').trim().length > 0;
  const diagSummary = has('diagnosis')
    ? '已填 诊断'
    : [['chief', '就诊原因'], ['note', '医嘱']].filter(([k]) => has(k as keyof Draft)).map(([, l]) => l).join('、') || '未记录';

  // 统一的放弃确认弹窗：取消按钮、站内导航、浏览器返回与成员切换共用，避免重复弹窗
  const askDiscard = (proceed: () => void) => {
    pendingLeaveRef.current = proceed;
    const stay = () => {
      pendingLeaveRef.current = null;
      closeModal();
    };
    openModal(
      <>
        <div className="modal-head">
          <div>
            <h2>放弃未保存的就诊记录？</h2>
            <p>已填写的内容尚未保存，现在离开将丢失本次修改。</p>
          </div>
          <button className="modal-close" type="button" aria-label="关闭" onClick={stay}>
            <Icon name="close" />
          </button>
        </div>
        <div className="form-actions" style={{ justifyContent: 'flex-end' }}>
          <button
            className="btn btn-danger-ghost"
            type="button"
            onClick={() => {
              const next = pendingLeaveRef.current;
              pendingLeaveRef.current = null;
              // 先标记为已放弃，再继续导航/切换成员，避免守卫再次拦截
              savedRef.current = true;
              closeModal();
              next?.();
            }}
          >
            放弃本次内容
          </button>
          <button className="btn btn-primary" type="button" onClick={stay}>
            继续填写
          </button>
        </div>
      </>,
    );
  };
  askDiscardRef.current = askDiscard;

  const handleCancel = () => {
    if (savedRef.current || !changedRef.current) {
      onCancel();
      return;
    }
    askDiscard(onCancel);
  };

  // 每次渲染都把最新的回调挂到 ref，页头按钮经 ref 调用，避免闭包住旧 draft
  saveRef.current = () => void onSave();
  cancelRef.current = handleCancel;

  return (
    <div className="stack">
      <section className="card">
        <div className="field">
          <label htmlFor="cvDate">就诊日期 <span className="field-req">必填</span></label>
          <input id="cvDate" type="date" value={draft.date} onChange={(e) => set('date', e.target.value)} />
          <span className="field-hint">{draft.date === todayISO() ? '今天' : ''}</span>
        </div>
        {error && <p className="field-err" role="alert">{error}</p>}

        <div className="field" style={{ marginTop: 'var(--sp-5)' }}>
          <label htmlFor="cvSummary">这次看病，记下什么？</label>
          <textarea
            id="cvSummary"
            className="rec-textarea"
            maxLength={1000}
            value={draft.summary}
            onChange={(e) => {
              set('summary', e.target.value);
              if (extractError) setExtractError(null);
            }}
            placeholder={'看病原因、医生怎么说、下一步安排，记得多少写多少。\n也可以直接把病历、医嘱粘贴进来。'}
          />
          <span className={'field-hint' + (draft.summary.length >= 900 ? ' limit' : '')}>{draft.summary.length}/1000</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
            <button
              className="btn btn-secondary btn-mini"
              type="button"
              disabled={extracting}
              onClick={() => void onSmartExtract()}
            >
              <Icon name="sparkle" />{extracting ? '处理中…' : '智能整理'}
            </button>
            <button
              className="btn-plain"
              type="button"
              style={{ fontSize: 12 }}
              disabled={extracting}
              onClick={onLocalExtract}
            >
              本地按标签整理
            </button>
            <span className="field-hint" style={{ margin: 0 }}>确认后才发送当前描述；不会自动保存或创建用药、提醒。</span>
          </div>
          {extractMsg && <span className="field-hint" role="status">{extractMsg}</span>}
          {extractError && <p className="field-err" role="alert">{extractError}</p>}
        </div>

        <div style={{ marginTop: 'var(--sp-5)' }}>
          <Fold title="补充就诊信息（选填）" note={infoSummary}>
            <div className="form-grid" style={{ gridTemplateColumns: 'repeat(2,minmax(0,1fr))', paddingTop: 'var(--sp-3)' }}>
              <div className="field"><label>就诊类型</label>
                <select value={draft.visitType} onChange={(e) => set('visitType', e.target.value)}>
                  {VISIT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
              <div className="field"><label>医院</label>
                <input value={draft.hospital} maxLength={60} placeholder="如 市第一医院" onChange={(e) => set('hospital', e.target.value)} />
              </div>
              <div className="field"><label>科室</label>
                <input value={draft.department} maxLength={40} placeholder="如 眼科" onChange={(e) => set('department', e.target.value)} />
              </div>
              <div className="field"><label>医生</label>
                <input value={draft.doctor} maxLength={40} placeholder="如 王医生" onChange={(e) => set('doctor', e.target.value)} />
              </div>
            </div>
          </Fold>

          <Fold title="补充诊断与医嘱（选填）" note={diagSummary}>
            <div style={{ paddingTop: 'var(--sp-3)', display: 'flex', flexDirection: 'column', gap: 'var(--sp-4)' }}>
              <div className="field"><label>就诊原因</label>
                <input value={draft.chief} maxLength={300} placeholder="这次为什么去看" onChange={(e) => set('chief', e.target.value)} />
              </div>
              <div className="field"><label>医生明确诊断</label>
                <input value={draft.diagnosis} maxLength={300} placeholder="没有明确诊断就留空，不推测" onChange={(e) => set('diagnosis', e.target.value)} />
              </div>
              <div className="field"><label>医嘱 / 备注</label>
                <input value={draft.note} maxLength={300} placeholder="用药、注意事项、复诊安排" onChange={(e) => set('note', e.target.value)} />
              </div>
            </div>
          </Fold>

          <Fold title="添加资料（选填）" note={files.length ? `已添加 ${files.length} 份` : '未添加'}>
            <div style={{ paddingTop: 'var(--sp-3)' }}>
              <div className="form-actions" style={{ marginTop: 0 }}>
                <button className="btn btn-secondary" type="button" onClick={() => camRef.current?.click()}><Icon name="camera" />拍照</button>
                <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { void onPickFiles(e.target.files); e.target.value = ''; }} />
                <button className="btn btn-secondary" type="button" onClick={() => fileRef.current?.click()}><Icon name="upload" />选择文件</button>
                <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { void onPickFiles(e.target.files); e.target.value = ''; }} />
              </div>
              <div style={{ marginTop: 'var(--sp-3)' }}>
                {files.length ? (
                  <div className="thumb-grid">
                    {files.map((f, i) => (
                      <div className="thumb" key={i}>
                        <img src={f.dataUrl} alt={f.name || '资料'} />
                        <button className="thumb-x" type="button" aria-label="移除这份资料" onClick={() => setFiles((prev) => prev.filter((_, j) => j !== i))}><Icon name="close" /></button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="field-hint">还没有添加资料。拍照或选择图片，会压到长边 1500px 后存进本机。</p>
                )}
              </div>
              <div className="field" style={{ marginTop: 'var(--sp-4)' }}>
                <label>关联已有报告</label>
                <select value={draft.reportId} onChange={(e) => set('reportId', e.target.value)}>{reportOpts}</select>
                <span className="field-hint">支持一次就诊关联多份报告；新添加的图片会全部存成报告并挂到这次就诊，保存后也可在详情页继续追加或取消关联。</span>
              </div>
            </div>
          </Fold>
        </div>

        {edit && (
          <div className="notice notice--info" style={{ marginTop: 'var(--sp-5)' }}>
            <Icon name="info" />
            <p><b>本次就诊用药：</b>{(store.data?.medications || []).filter((m) => m.visitId === edit.id).length
              ? `${(store.data?.medications || []).filter((m) => m.visitId === edit.id).length} 项（在就诊详情里管理）`
              : '未添加'}</p>
          </div>
        )}

        <div
          className="form-actions"
          style={{
            marginTop: 'var(--sp-5)',
            paddingTop: 'var(--sp-4)',
            borderTop: '1px solid var(--line-soft)',
          }}
        >
          <button className="btn btn-primary" type="button" onClick={() => void onSave()} disabled={saving}>
            {saving ? '保存中…' : '保存记录'}
          </button>
          <button className="btn btn-secondary" type="button" onClick={handleCancel}>
            取消
          </button>
        </div>
        <p className="hint" style={{ marginTop: 'var(--sp-4)' }}>以后随时可以补充</p>

        {edit && (
          <div className="form-actions" style={{ marginTop: 'var(--sp-2)' }}>
            <button className="btn btn-danger-ghost" type="button" onClick={() => void onDel()}>删除这条</button>
          </div>
        )}
      </section>
    </div>
  );
}

function stripMeta(v: Visit): Draft {
  const { id: _id, createdAt: _c, revision: _r, ...rest } = v;
  return rest;
}
