// 待整理资料箱：先批量拖入图片/PDF 暂存（后端落盘 /files/ 附件，不占用 organizer 容量且不进入标准导出包），
// 支持文件名推断与手动触发 OCR 识别元信息、重复检测、失败反馈、左右对照校正与单事务原子归档。
import { useMemo, useRef, useState } from 'react';
import { useStore } from '../../store/useStore';
import { useModal } from '../../components/Modal';
import { api } from '../../api/client';
import { attachmentUrl } from '../../api/profile';
import { getCapabilities } from '../../api/runtime';
import { showWriteError } from '../../lib/writeFeedback';
import { shrinkImage, shrinkDataUrl, IMAGE_PRESETS } from '../../lib/image';
import { isPdfFileObject, readPdfOriginal } from './reportPdf';
import { isPdfFile } from './reportFiles';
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
  const [ocrId, setOcrId] = useState<string | null>(null);
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);

  const organizer = (data as { organizer?: Record<string, unknown> } | null)?.organizer;
  const items = useMemo(() => parseInboxItems(organizer?.inbox), [organizer]);
  const reports = data?.reports ?? [];
  const visits = data?.visits ?? [];
  const ocrEnabled = Boolean(getCapabilities().ocr);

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
    setUploadErrors([]);
    try {
      const added: InboxItem[] = [];
      const failed: string[] = [];
      let dupCount = 0;
      for (const file of Array.from(fileList)) {
        const name = file.name || '未命名文件';
        let fileData = '';
        try {
          if (isPdfFileObject(file)) {
            fileData = await readPdfOriginal(file);
          } else if (file.type && !file.type.startsWith('image/')) {
            throw new Error('仅支持图片或 PDF 文件');
          } else {
            fileData = await shrinkImage(file, IMAGE_PRESETS.report);
          }
        } catch (err) {
          failed.push(`${name}：${err instanceof Error ? err.message : String(err)}`);
          continue;
        }
        const fp = fileContentFingerprint(fileData) || `${name}:${file.size}`;
        if (detectInboxDuplicate(fp, [...items, ...added], reports)) {
          dupCount += 1;
          continue;
        }
        const inferred = inferInboxMetaFromFileName(name);
        const suggested = suggestVisitForInbox({ detectedDate: inferred.date }, visits);
        const lowConf: string[] = [];
        if (!inferred.date) lowConf.push('日期');
        if (!inferred.type) lowConf.push('检查类型');
        added.push({
          id: 'inb-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          fileName: name,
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
      setUploadErrors(failed);
      if (added.length) {
        await api.putOrganizer({ inbox: [...added, ...items] }, data.snapshotVersion);
        await reload();
        toast(`已放入资料箱 ${added.length} 份${dupCount ? `，跳过重复 ${dupCount} 份` : ''}${failed.length ? `，失败 ${failed.length} 份` : ''}`);
      } else if (dupCount && !failed.length) {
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

  const recognizeItem = async (item: InboxItem) => {
    if (!data || !item.fileData || ocrId || !ocrEnabled) return;
    if (isPdfFile(item.fileData)) {
      toast('PDF 归档后可在报告详情页按页识别');
      return;
    }
    setOcrId(item.id);
    try {
      let dataUrl = item.fileData;
      if (!dataUrl.startsWith('data:')) {
        const url = attachmentUrl(dataUrl);
        if (!url) throw new Error('无法读取附件原件');
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) throw new Error(`读取原件失败（${res.status}）`);
        const blob = await res.blob();
        dataUrl = await new Promise<string>((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(String(fr.result));
          fr.onerror = () => reject(fr.error);
          fr.readAsDataURL(blob);
        });
      }
      dataUrl = await shrinkDataUrl(dataUrl, IMAGE_PRESETS.report);
      const parsed = await api.ai.parse(dataUrl);
      const meta = parsed?.meta || {};
      const nextDate = typeof meta.date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(meta.date)
        ? meta.date.slice(0, 10)
        : (item.detectedDate || '');
      const nextHospital = typeof meta.hospital === 'string' && meta.hospital.trim()
        ? meta.hospital.trim()
        : (item.detectedHospital || '');
      const nextType = (typeof meta.title === 'string' && meta.title.trim())
        || (typeof meta.panel === 'string' && meta.panel.trim())
        || item.detectedType || '';
      const suggested = suggestVisitForInbox({ detectedDate: nextDate, detectedHospital: nextHospital }, visits);
      const lowConf: string[] = [];
      if (!nextDate) lowConf.push('日期');
      if (!nextType) lowConf.push('检查类型');
      await saveInbox(items.map((it) => (it.id === item.id ? {
        ...it,
        detectedDate: nextDate || undefined,
        detectedHospital: nextHospital || undefined,
        detectedType: nextType || undefined,
        suggestedVisitId: suggested?.id || it.suggestedVisitId,
        lowConfidenceFields: lowConf,
        error: undefined,
        status: lowConf.length ? 'needs_review' : 'unarchived',
      } : it)));
      toast('已识别报告元信息，请核对后归档');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await saveInbox(items.map((it) => (it.id === item.id ? { ...it, error: msg, status: 'needs_review' } : it)));
      toast(`识别失败：${msg}`);
    } finally {
      setOcrId(null);
    }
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
      const nextInbox = items.map((it) => (it.id === item.id ? { ...it, status: 'archived' as InboxStatus } : it));
      await api.putReportBundle({
        reports: nextReports,
        organizerPatch: { inbox: nextInbox },
        visitLink: item.suggestedVisitId ? { visitId: item.suggestedVisitId, reportIds: [repId] } : undefined,
      }, data.snapshotVersion);
      await reload();
      toast('已通过单一事务归档为正式报告');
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
  const previewSrc = selected?.fileData
    ? (selected.fileData.startsWith('data:image/')
      ? selected.fileData
      : !isPdfFile(selected.fileData) ? attachmentUrl(selected.fileData) : '')
    : '';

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
            <p className="hint" style={{ margin: '2px 0 0' }}>批量拖入图片或 PDF 暂存为成员附件（不进标准导出包），自动检测重复并推断日期/类型，支持单事务归档。</p>
          </div>
          <label className="btn btn-primary btn-mini">
            {busy ? '处理中…' : '选择文件放入资料箱'}
            <input ref={fileRef} type="file" accept="image/*,.pdf,application/pdf" multiple hidden disabled={busy} onChange={(e) => void handleFiles(e.target.files)} />
          </label>
        </div>

        {uploadErrors.length > 0 && (
          <div className="notice notice--danger" role="alert" style={{ marginBottom: 10 }}>
            <div>
              <b>部分文件未能加入资料箱（{uploadErrors.length}）：</b>
              <ul style={{ margin: '4px 0 0', paddingLeft: 18, fontSize: 12 }}>
                {uploadErrors.map((msg, i) => <li key={i}>{msg}</li>)}
              </ul>
            </div>
          </div>
        )}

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
                  {it.error && (
                    <span className="hint" style={{ marginLeft: 8, color: '#B4553F' }}>
                      上次识别失败：{it.error}
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {ocrEnabled && it.fileData && !isPdfFile(it.fileData) && it.status !== 'archived' && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-mini"
                      disabled={busy || ocrId === it.id}
                      onClick={() => void recognizeItem(it)}
                    >
                      {ocrId === it.id ? '识别中…' : it.error ? '重试识别' : 'OCR 识别'}
                    </button>
                  )}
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
              {previewSrc ? (
                <img src={previewSrc} alt={selected.fileName} style={{ maxWidth: '100%', maxHeight: 320, borderRadius: 6 }} />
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
