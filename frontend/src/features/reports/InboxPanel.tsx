// 待整理资料箱：先批量拖入图片/PDF 暂存，自动推断日期/类型、检测重复并建议关联就诊，随时左右对照核对归档。
import { useMemo, useRef, useState } from 'react';
import { useStore } from '../../store/useStore';
import { useModal } from '../../components/Modal';
import { api } from '../../api/client';
import { showWriteError } from '../../lib/writeFeedback';
import { shrinkImage, IMAGE_PRESETS } from '../../lib/image';
import { isPdfFileObject, readPdfOriginal } from './reportPdf';
import { fileContentFingerprint } from './reportDuplicateCheck';
import {
  detectInboxDuplicate,
  inferInboxMetaFromFileName,
  parseInboxItems,
  suggestVisitForInbox,
  type InboxItem,
  type InboxStatus,
} from './inboxModel';

const STATUS_LABEL: Record<InboxStatus, string> = {
  unarchived: '未归档',
  needs_review: '待核对',
  archived: '已归档',
};

export function InboxPanel() {
  const { data, reload } = useStore();
  const { toast } = useModal();
  const fileRef = useRef<HTMLInputElement>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | InboxStatus>('unarchived');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const organizer = (data as { organizer?: Record<string, unknown> } | null)?.organizer;
  const items = useMemo(() => parseInboxItems(organizer?.inbox), [organizer]);
  const reports = data?.reports ?? [];
  const visits = data?.visits ?? [];

  const saveInbox = async (next: InboxItem[]) => {
    if (!data || busy) return;
    setBusy(true);
    try {
      await api.putOrganizer({ inbox: next }, data.snapshotVersion);
      await reload();
    } catch (e) {
      showWriteError(e);
    } finally {
      setBusy(false);
    }
  };

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || !fileList.length || !data) return;
    setBusy(true);
    try {
      const added: InboxItem[] = [];
      let dupCount = 0;
      for (const file of Array.from(fileList)) {
        let fileData = '';
        try {
          fileData = isPdfFileObject(file)
            ? await readPdfOriginal(file)
            : await shrinkImage(file, IMAGE_PRESETS.report);
        } catch {
          continue;
        }
        const fp = fileContentFingerprint(fileData) || `${file.name}:${file.size}`;
        if (detectInboxDuplicate(fp, [...items, ...added], reports)) {
          dupCount += 1;
          continue;
        }
        const inferred = inferInboxMetaFromFileName(file.name);
        const suggested = suggestVisitForInbox({ detectedDate: inferred.date }, visits);
        const lowConf: string[] = [];
        if (!inferred.date) lowConf.push('日期');
        if (!inferred.type) lowConf.push('检查类型');
        added.push({
          id: 'inb-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          fileName: file.name || '未命名文件',
          fileData,
          fingerprint: fp,
          status: lowConf.length ? 'needs_review' : 'unarchived',
          detectedDate: inferred.date,
          detectedType: inferred.type,
          suggestedVisitId: suggested?.id,
          lowConfidenceFields: lowConf,
          createdAt: Date.now(),
        });
      }
      if (added.length) {
        await api.putOrganizer({ inbox: [...added, ...items] }, data.snapshotVersion);
        await reload();
        toast(`已放入资料箱 ${added.length} 份${dupCount ? `，跳过重复 ${dupCount} 份` : ''}`);
      } else if (dupCount) {
        toast(`所选 ${dupCount} 份文件均已存在于资料箱或报告库`);
      }
    } catch (e) {
      showWriteError(e);
    } finally {
      if (fileRef.current) fileRef.current.value = '';
      setBusy(false);
    }
  };

  const updateItem = async (id: string, patch: Partial<InboxItem>) => {
    await saveInbox(items.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  };

  const archiveItem = async (item: InboxItem) => {
    if (!data || busy) return;
    setBusy(true);
    try {
      const repId = 'rep' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const nextReports = [
        ...reports,
        {
          id: repId,
          date: item.detectedDate || '',
          title: item.detectedType || item.fileName.replace(/\.[^.]+$/, ''),
          hospital: item.detectedHospital || '',
          panel: item.detectedType || '',
          specimen: '',
          note: `从资料箱归档（原文件：${item.fileName}）`,
          file: item.fileData || '',
          createdAt: Date.now(),
        },
      ];
      const r1 = await api.putTable('reports', nextReports, data.snapshotVersion);
      const nextInbox = items.map((it) => (it.id === item.id ? { ...it, status: 'archived' as InboxStatus } : it));
      await api.putOrganizer({ inbox: nextInbox }, r1.snapshotVersion);
      await reload();
      toast('已归档为正式报告');
    } catch (e) {
      showWriteError(e);
    } finally {
      setBusy(false);
    }
  };

  const removeItem = async (id: string) => {
    await saveInbox(items.filter((it) => it.id !== id));
    if (selectedId === id) setSelectedId(null);
  };

  const filtered = items.filter((it) => statusFilter === 'all' || it.status === statusFilter);
  const selected = items.find((it) => it.id === selectedId) || null;

  return (
    <div className="stack">
      <section
        className="card"
        style={{ padding: 'var(--sp-3)', borderStyle: 'dashed' }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void handleFiles(e.dataTransfer.files);
        }}
      >
        <div className="card-head" style={{ margin: '0 0 8px' }}>
          <div>
            <h2 style={{ margin: 0 }}>待整理资料箱</h2>
            <p className="hint" style={{ margin: '2px 0 0' }}>批量拖入图片或 PDF 先暂存，自动检测重复并推断日期/类型，有空时再逐份对照归档。</p>
          </div>
          <label className="btn btn-primary btn-mini">
            {busy ? '处理中…' : '选择文件放入资料箱'}
            <input ref={fileRef} type="file" accept="image/*,.pdf,application/pdf" multiple hidden disabled={busy} onChange={(e) => void handleFiles(e.target.files)} />
          </label>
        </div>

        <div className="chip-tabs" style={{ marginBottom: 10 }}>
          {(['unarchived', 'needs_review', 'archived', 'all'] as const).map((k) => (
            <button key={k} type="button" className={'chip-tab' + (statusFilter === k ? ' is-on' : '')} onClick={() => setStatusFilter(k)}>
              {k === 'all' ? `全部 (${items.length})` : `${STATUS_LABEL[k]} (${items.filter((x) => x.status === k).length})`}
            </button>
          ))}
        </div>

        {filtered.length === 0 ? (
          <p className="hint" style={{ margin: 0 }}>当前分类下暂无资料。</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {filtered.map((it) => (
              <div key={it.id} style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--bg-sunken)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div>
                  <span className="chip chip-sm">{STATUS_LABEL[it.status]}</span>{' '}
                  <b>{it.fileName}</b>
                  {it.detectedDate && <span className="hint" style={{ marginLeft: 8 }}>{it.detectedDate}</span>}
                  {it.detectedType && <span className="chip chip-sm" style={{ marginLeft: 6 }}>{it.detectedType}</span>}
                  {it.lowConfidenceFields && it.lowConfidenceFields.length > 0 && (
                    <span className="hint" style={{ marginLeft: 8, color: '#B47A1F' }}>
                      待核对：{it.lowConfidenceFields.join('、')}
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className="btn btn-secondary btn-mini" onClick={() => setSelectedId(it.id)}>对照核对</button>
                  {it.status !== 'archived' && (
                    <button type="button" className="btn btn-primary btn-mini" disabled={busy} onClick={() => void archiveItem(it)}>归档</button>
                  )}
                  <button type="button" className="btn-plain" style={{ color: '#B4553F' }} disabled={busy} onClick={() => void removeItem(it.id)}>移除</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {selected && (
        <section className="card" style={{ padding: 'var(--sp-3)' }}>
          <div className="card-head" style={{ margin: '0 0 8px' }}>
            <h3 style={{ margin: 0 }}>左右对照校正：{selected.fileName}</h3>
            <button type="button" className="btn-plain" onClick={() => setSelectedId(null)}>关闭对照</button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 }}>
            <div style={{ background: 'var(--bg-sunken)', borderRadius: 8, padding: 8, textAlign: 'center' }}>
              {selected.fileData && selected.fileData.startsWith('data:image/') ? (
                <img src={selected.fileData} alt={selected.fileName} style={{ maxWidth: '100%', maxHeight: 320, borderRadius: 6 }} />
              ) : (
                <p className="hint">PDF 或非图片原件（归档后可在报告详情页预览）</p>
              )}
            </div>
            <div className="form-grid">
              <label className="field"><span>报告日期</span>
                <input type="date" value={selected.detectedDate || ''} onChange={(e) => void updateItem(selected.id, { detectedDate: e.target.value })} />
              </label>
              <label className="field"><span>医院</span>
                <input value={selected.detectedHospital || ''} placeholder="填写医院" onChange={(e) => void updateItem(selected.id, { detectedHospital: e.target.value })} />
              </label>
              <label className="field"><span>检查类型 / 标题</span>
                <input value={selected.detectedType || ''} placeholder="如：血常规、体检" onChange={(e) => void updateItem(selected.id, { detectedType: e.target.value })} />
              </label>
              <label className="field"><span>建议关联就诊</span>
                <select value={selected.suggestedVisitId || ''} onChange={(e) => void updateItem(selected.id, { suggestedVisitId: e.target.value || undefined })}>
                  <option value="">（不关联）</option>
                  {visits.map((v) => <option key={v.id} value={v.id}>{v.date} · {v.hospital || v.department || '就诊'}</option>)}
                </select>
              </label>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
