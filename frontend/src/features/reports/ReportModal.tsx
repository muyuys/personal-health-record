// 报告弹窗：复刻老版 js/app.modal.js 的报告查看/编辑（openReport / viewReport）。
// - view 模式：显示报告标题/日期/医院/备注/原件（图片或 PDF）+ 关联检验指标链接（点击走 goMetric）。
// - edit 模式：表单（date/title/panel/specimen/hospital/note）+ 图片/PDF 原件多选上传 + 每图 OCR；PDF 仅本地选页转图并确认识别。
// - 新增报告保存前按原件内容或日期/名称/医院核对疑似重复，需明确确认后另存为新报告，不自动合并复测。
// 保存走 api.putTable('reports', 整表替换)；删除确认后整表移除。
import { useMemo, useRef, useState } from 'react';
import { Icon } from '../../components/icons';
import { useModal } from '../../components/Modal';
import { useArchiveIdentity } from '../../components/ArchiveIdentity';
import { useStore } from '../../store/useStore';
import { api, nextSnapshotVersion } from '../../api/client';
import { attachmentUrl } from '../../api/profile';
import { getCapabilities } from '../../api/runtime';
import type { Report, Lab } from '../../api/types';
import { visitReportIds } from './ReportPicker';
import { isPdfFile } from './reportFiles';
import { ReportAttachment } from './ReportAttachment';
import { pdfPage } from './pdfPages';
import { isPdfFileObject, readPdfOriginal } from './reportPdf';
import { fileContentFingerprint, findDuplicateReports } from './reportDuplicateCheck';
import { shrinkImage, shrinkDataUrl, IMAGE_PRESETS } from '../../lib/image';
import { comparatorOf, importedLab, labComparator, mergeReportLabs, parseImportedValue } from '../metrics/labImport';

const uid = () => 'rep' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const PANELS = ['生化', '血常规', '尿常规', '肝功能', '肾功能', '血脂', '影像'];
const SPECIMENS = ['血清', '全血', '尿液', '粪便'];

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

// 拍照/选图先压缩再存与识别：太大会拖慢上传与识别；无法解码时回退原图。
async function readReportImage(file: File): Promise<string> {
  try {
    return await shrinkImage(file, IMAGE_PRESETS.report);
  } catch {
    return readFileAsDataUrl(file);
  }
}

export interface OpenReportModalArgs {
  mode: 'view' | 'edit';
  report?: Report | null;
  /** 从就诊详情进来时预选的就诊 id（老版 reportComposer.visitId） */
  presetVisitId?: string;
  onSaved?: () => void;
  onDeleted?: () => void;
  goMetric?: (name: string) => void;
}

/** 命令式打开报告弹窗的 hook 版本：返回 open 函数，需在 ModalProvider 内使用。 */
export function useReportModal() {
  const { openModal, closeModal } = useModal();
  return (args: OpenReportModalArgs) => {
    openModal(<ReportModalBody {...args} close={closeModal} />, 'wide');
  };
}

function ReportModalBody({
  mode,
  report,
  presetVisitId,
  onSaved,
  onDeleted,
  goMetric,
  close,
}: OpenReportModalArgs & { close: () => void }) {
  const [curMode, setCurMode] = useState<'view' | 'edit'>(mode === 'edit' || !report ? 'edit' : 'view');
  const { data, reload } = useStore();
  const { confirm, toast } = useModal();
  const archiveIdentity = useArchiveIdentity();
  const memberLabel = archiveIdentity.label;
  const reports = data?.reports ?? [];
  const labs = data?.labs ?? [];
  const visits = data?.visits ?? [];

  // 关联就诊：默认选「已挂这份报告的就诊」或调用方预选的那次；空串=不关联。
  // 刻意不按「同一天」自动关联 —— 老版也是必须手动选。
  const [visitId, setVisitId] = useState<string>(
    presetVisitId || (report ? visits.find((x) => visitReportIds(x).includes(report.id))?.id || '' : ''),
  );

  // 编辑态
  const [files, setFiles] = useState<string[]>(report?.file ? [report.file] : []);
  // 新增报告选图前先选保存方式：默认仅存原件；不自动上传识别，也不自动写检验。
  const [saveIntent, setSaveIntent] = useState<'original' | 'extract'>('original');
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState({
    date: report?.date || '',
    title: report?.title || '',
    hospital: report?.hospital || '',
    panel: report?.panel || '',
    specimen: report?.specimen || '',
    note: report?.note || '',
  });
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const reportIds = useRef<string[]>([]);
  // PDF 选页本地转图（不自动送识别）：renderedPage 与 page 一致时才允许确认识别。
  const [pdfOcr, setPdfOcr] = useState<{
    idx: number; page: number; pages: number | null; image: string;
    renderedPage: number | null; busy: boolean; err: string;
  } | null>(null);
  const pdfReqRef = useRef(0);
  // 文件内容指纹只随 files 变化重算，避免填写日期/名称时反复扫描大 PDF 的 base64。
  const duplicateFileFingerprints = useMemo(() => {
    const set = new Set<string>();
    for (const f of files) {
      const fp = fileContentFingerprint(f);
      if (fp) set.add(fp);
    }
    return set;
  }, [files]);
  const duplicateMatches = useMemo(
    () => (report ? [] : findDuplicateReports(reports, { date: draft.date, title: draft.title, hospital: draft.hospital, files }, duplicateFileFingerprints)),
    [report, reports, draft.date, draft.title, draft.hospital, files, duplicateFileFingerprints],
  );
  // 解析结果：原文行 + 结构化检验项（可编辑）+ 报告元信息
  type ParsedLab = {
    [key: string]: unknown;
    date?: string; category: string; name: string; value: string;
    qualitative: string; unit: string; low: string; high: string; flag: string;
  };
  const [ocr, setOcr] = useState<{ idx: number; busy: boolean; lines: string[]; err: string; labs: ParsedLab[]; meta: Record<string, string> } | null>(null);
  const [importing, setImporting] = useState(false);
  const [importMsg, setImportMsg] = useState<string | null>(null);

  const runOcr = async (idx: number, imageSrc?: string) => {
    const src = imageSrc ?? files[idx];
    if (!src) return;
    if (!imageSrc && (isPdfFile(src) || /^data:application\/pdf;base64,/i.test(src) || /\.pdf(?:[?#]|$)/i.test(src))) {
      setImportMsg('PDF 不会直接送图片识别：请点击该 PDF 下方的「选页识别」，在本地选择页码转成图片后再确认识别。');
      return;
    }
    setImportMsg(null);
    setOcr({ idx, busy: true, lines: [], err: '', labs: [], meta: {} });
    try {
      // 已存原件是 /files/xx 路径，需先取回二进制转成 dataURL 再交给解析接口
      let dataUrl = src;
      if (!dataUrl.startsWith('data:')) {
        const url = imageSrc ? dataUrl : attachmentUrl(dataUrl);
        if (!url) throw new Error('无法访问报告原件');
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) throw new Error('读取报告原件失败（' + res.status + '）');
        const blob = await res.blob();
        dataUrl = await new Promise<string>((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(String(fr.result));
          fr.onerror = () => reject(fr.error);
          fr.readAsDataURL(blob);
        });
      }
      // 旧原件可能是未压缩大图：送模型前也压一下（已压缩的会原样返回）
      dataUrl = await shrinkDataUrl(dataUrl, IMAGE_PRESETS.report);
      const r = await api.ai.parse(dataUrl);
      const lines: string[] = (r?.lines || []).map((x: any) => (typeof x === 'string' ? x : x.text)).filter(Boolean);
      const meta: Record<string, string> = r?.meta && typeof r.meta === 'object' ? r.meta : {};
      const textRows = window.LabParse?.text(lines.join('\n'), { date: draft.date || meta.date }).rows ?? [];
      const labs: ParsedLab[] = (r?.labs || []).map((l: any) => {
        const name = String(l.name ?? ''), unit = String(l.unit ?? '');
        const rawValue = l.value == null ? '' : String(l.value);
        const parsed = parseImportedValue(rawValue);
        const matching = textRows.filter((row) => row.name === name && row.unit === unit && row.value === parsed.value);
        const fromText = matching.length === 1 ? matching[0] : undefined;
        const comparator = comparatorOf(l.comparator ?? l.cmp) || parsed.comparator || comparatorOf(fromText?.cmp);
        return {
          ...l, name, unit, date: l.date || fromText?.date, observedAt: l.observedAt || fromText?.observedAt,
          category: String(l.category ?? ''),
          value: parsed.value === null ? rawValue : `${comparator}${parsed.value}`,
          qualitative: String(l.qualitative ?? ''),
          low: l.low == null ? '' : String(l.low),
          high: l.high == null ? '' : String(l.high),
          flag: String(l.flag ?? ''),
        };
      });
      // 用解析出的元信息补全空白的表单字段（不覆盖用户已填写的）
      setDraft((d) => ({
        date: d.date || meta.date || '',
        title: d.title || meta.title || '',
        hospital: d.hospital || meta.hospital || '',
        panel: d.panel || meta.panel || '',
        specimen: d.specimen || meta.specimen || '',
        note: d.note,
      }));
      setOcr({ idx, busy: false, lines, err: '', labs, meta });
    } catch (e: any) {
      setOcr({ idx, busy: false, lines: [], err: e?.message || '识别失败', labs: [], meta: {} });
    }
  };

  // PDF 传经 attachmentUrl 处理的路径给 pdfPage；本地未保存 PDF 是 data URL，attachmentUrl 不识别时回退原 data URL 供本机解析。
  const pdfSourceUrl = (src: string): string | undefined => {
    const url = attachmentUrl(src);
    if (url) return url;
    return /^data:application\/pdf;base64,/i.test(src) ? src : undefined;
  };

  const closePdfOcr = () => {
    pdfReqRef.current += 1;
    setPdfOcr(null);
  };

  const loadPdfPage = async (idx: number, page: number, knownPages: number | null = null) => {
    const src = files[idx];
    if (!src || !isPdfFile(src)) return;
    const req = ++pdfReqRef.current;
    if (!Number.isInteger(page) || page < 1) {
      setPdfOcr((prev) => (prev && prev.idx === idx ? { ...prev, page, busy: false, image: '', renderedPage: null, err: '请输入不小于 1 的整数页码' } : prev));
      return;
    }
    if (knownPages && page > knownPages) {
      setPdfOcr((prev) => (prev && prev.idx === idx ? { ...prev, page, busy: false, image: '', renderedPage: null, err: `页码超出范围（共 ${knownPages} 页）` } : prev));
      return;
    }
    setPdfOcr((prev) => (prev && prev.idx === idx ? { ...prev, page, busy: true, err: '' } : prev));
    try {
      const target = pdfSourceUrl(src);
      if (!target) throw new Error('无法访问报告原件');
      const r = await pdfPage(target, page);
      if (req !== pdfReqRef.current) return;
      const total = r.pages > 0 ? r.pages : page;
      if (page > total) throw new Error(`页码超出范围（共 ${total} 页）`);
      setPdfOcr((prev) => (prev && prev.idx === idx ? { ...prev, page, pages: total, image: r.image, renderedPage: page, busy: false, err: '' } : prev));
    } catch (e) {
      if (req !== pdfReqRef.current) return;
      setPdfOcr((prev) => (prev && prev.idx === idx ? { ...prev, page, busy: false, image: '', renderedPage: null, err: e instanceof Error ? e.message : String(e) } : prev));
    }
  };

  const openPdfOcr = (idx: number) => {
    const src = files[idx];
    if (!src || !isPdfFile(src)) return;
    setOcr(null);
    setImportMsg(null);
    setPdfOcr({ idx, page: 1, pages: null, image: '', renderedPage: null, busy: false, err: '' });
    void loadPdfPage(idx, 1);
  };

  const recognizePdfPage = async () => {
    if (!pdfOcr) return;
    const { idx, page, image, renderedPage, busy } = pdfOcr;
    if (busy || !image || renderedPage !== page) return;
    const ok = await confirm({
      title: `确认识别 PDF 第 ${page} 页？`,
      message: '将只把这一页在浏览器本地转成的图片发送给多模态模型识别文字和检验项，不会上传整份 PDF。\n识别失败不影响保存原件；识别结果需你核对后再确认入库。',
      confirmText: '确认识别',
      cancelText: '取消',
    });
    if (!ok) return;
    closePdfOcr();
    await runOcr(idx, image);
  };

  const updateOcrLab = (i: number, field: keyof ParsedLab, val: string) => {
    setOcr((prev) => {
      if (!prev) return prev;
      const labs = prev.labs.slice();
      labs[i] = { ...labs[i], [field]: val };
      return { ...prev, labs };
    });
  };
  const removeOcrLab = (i: number) => {
    setOcr((prev) => (prev ? { ...prev, labs: prev.labs.filter((_, j) => j !== i) } : prev));
  };
  const applyOcrToNote = () => {
    if (!ocr || !ocr.lines.length) return;
    const text = ocr.lines.join('\n').trim();
    if (!text) return;
    const cur = draft.note.trim();
    if (cur && cur.includes(text)) {
      setImportMsg('备注里已包含这段识别原文。');
      return;
    }
    const nextNote = cur ? `${cur}\n${text}` : text;
    setDraft((d) => ({ ...d, note: nextNote.slice(0, 4000) }));
    setImportMsg('已将识别原文写入备注，点击下方「保存」后生效。');
  };
  const reportRows = () => {
    const primaryId = report?.id || (reportIds.current[0] ||= uid());
    if (report && !reports.some((r) => r.id === primaryId)) {
      throw new Error('这份报告已被移除，请核对最新档案。');
    }
    const replacements = (files.length ? files : ['']).map((file, i): Report => {
      const id = i === 0 ? primaryId : (reportIds.current[i] ||= uid());
      const previous = reports.find((r) => r.id === id);
      return { ...previous, ...draft, id, file, createdAt: previous?.createdAt ?? Date.now() };
    });
    const ids = new Set(replacements.map((row) => row.id));
    return { primaryId, replacements, next: [...reports.filter((r) => !ids.has(r.id)), ...replacements] };
  };

  const confirmDuplicateIfNeeded = async (): Promise<boolean> => {
    if (report) return true;
    const duplicates = findDuplicateReports(reports, { date: draft.date, title: draft.title, hospital: draft.hospital, files });
    if (!duplicates.length) return true;
    const lines = duplicates.map((m, i) => {
      const r = m.report;
      return `${i + 1}. ${r.date || '日期待确认'}　${r.title || '未命名报告'}${r.hospital ? ` · ${r.hospital}` : ''}（${m.reasons.join('、')}）`;
    });
    return confirm({
      title: `发现 ${duplicates.length} 份疑似重复报告`,
      message: `核对到以下已有报告：\n${lines.join('\n')}\n\n不会自动合并或覆盖已有报告。若这是复测或另一份独立报告，请确认后另存为新报告。`,
      confirmText: '仍要保存为新报告',
      cancelText: '返回核对',
    });
  };

  const importLabs = async () => {
    if (!data || !ocr?.labs.length || importing) return;
    if (!(await confirmDuplicateIfNeeded())) return;
    setImporting(true);
    setImportMsg(null);
    try {
      const { primaryId, replacements, next } = reportRows();
      const target = replacements[ocr.idx] ?? replacements[0];
      const batchId = uid().replace(/^rep/, 'batch');
      const incoming = ocr.labs.flatMap((l) => {
        const parsed = parseImportedValue(l.value);
        const row = importedLab({
          batchId, ...l, date: l.date || draft.date, value: parsed.value,
          comparator: parsed.comparator,
          low: parseImportedValue(l.low).value, high: parseImportedValue(l.high).value,
        }, uid().replace(/^rep/, 'lab'), target.id, '');
        return row ? [row] : [];
      });
      if (!incoming.length) { setImportMsg('没有可写入的记录，请核对报告日期和结果。'); return; }
      const merged = mergeReportLabs(labs, incoming);
      const version = nextSnapshotVersion(data.snapshotVersion, await api.putTable('reports', next, data.snapshotVersion));
      if (merged.added) await api.putTable('labs', merged.rows, version);
      await linkVisit(primaryId);
      await reload();
      onSaved?.();
      setImportMsg(`已入库到「${memberLabel}」的档案：新增 ${merged.added} 条，跳过同报告重复 ${merged.skipped} 条，跳过无效 ${ocr.labs.length - incoming.length} 条。`);
      setOcr(null);
    } catch (e) {
      setImportMsg('入库失败：' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setImporting(false);
    }
  };

  const onPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fs = Array.from(e.target.files || []);
    if (!fs.length) return;
    const urls: string[] = [];
    const errs: string[] = [];
    for (const f of fs) {
      try {
        if (isPdfFileObject(f)) {
          urls.push(await readPdfOriginal(f));
        } else if (f.type && !f.type.startsWith('image/')) {
          throw new Error('仅支持图片或 PDF');
        } else {
          urls.push(await readReportImage(f));
        }
      } catch (err) {
        errs.push(`「${f.name || '未命名文件'}」${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (urls.length) setFiles((prev) => [...prev, ...urls]);
    setImportMsg(errs.length ? `部分文件未添加：${errs.join('；')}` : null);
    if (fileRef.current) fileRef.current.value = '';
    if (cameraRef.current) cameraRef.current.value = '';
  };

  // 移除原件时同步修正 OCR / PDF 选页指向的下标，避免识别结果落到别的原件上。
  const removeFile = (i: number) => {
    setFiles((p) => p.filter((_, j) => j !== i));
    setOcr((prev) => {
      if (!prev) return prev;
      if (prev.idx === i) return null;
      return prev.idx > i ? { ...prev, idx: prev.idx - 1 } : prev;
    });
    setPdfOcr((prev) => {
      if (!prev) return prev;
      if (prev.idx === i) {
        pdfReqRef.current += 1;
        return null;
      }
      return prev.idx > i ? { ...prev, idx: prev.idx - 1 } : prev;
    });
  };

  /**
   * 保存报告后，把这份报告追加关联到所选就诊（Task 034：支持一次就诊多份报告，不覆盖既有报告）。
   * 报告本身已落库，关联失败不阻断保存。
   */
  const linkVisit = async (reportId: string) => {
    if (!visitId) return;
    const target = visits.find((x) => x.id === visitId);
    if (!target) return;
    const curIds = visitReportIds(target);
    if (curIds.includes(reportId)) return;
    const nextIds = [...curIds, reportId];
    try {
      await api.updateVisit({ ...target, reportIds: nextIds, reportId: nextIds[0] || '' });
    } catch (e) {
      setImportMsg(`报告已保存到「${memberLabel}」的档案，但关联就诊失败：` + (e instanceof Error ? e.message : String(e)));
    }
  };

  const save = async () => {
    if (!data || (!draft.title.trim() && !files.length)) return;
    if (!(await confirmDuplicateIfNeeded())) return;
    setSaving(true);
    try {
      const { primaryId, next } = reportRows();
      await api.putTable('reports', next, data.snapshotVersion);
      await linkVisit(primaryId);
      await reload();
      onSaved?.();
      toast(`报告已保存到「${memberLabel}」的档案`);
      close();
    } catch (e) {
      setImportMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const del = async () => {
    if (!data || !report) return;
    const ok = await confirm({
      title: '删除这份报告？',
      message: '关联的原件（图片 / PDF）也会一并移除，且无法恢复。',
      confirmText: '删除',
      cancelText: '取消',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.putTable('reports', reports.filter((r) => r.id !== report.id), data.snapshotVersion);
      await reload();
      onDeleted?.();
      toast(`报告已从「${memberLabel}」的档案删除`);
      close();
    } catch (e) {
      setImportMsg(e instanceof Error ? e.message : String(e));
    }
  };

  const linkedLabs: Lab[] = report ? labs.filter((l) => l.reportId === report.id) : [];

  const formatLabValue = (l: Lab): string => {
    if (typeof l.value === 'number' && Number.isFinite(l.value)) {
      const vStr = labComparator(l) + String(Number(Number(l.value).toPrecision(10)));
      return l.unit ? `${vStr} ${l.unit}` : vStr;
    }
    return l.qualitative?.trim() || '—';
  };

  const getLabTrend = (l: Lab): 'H' | 'L' | '' => {
    const f = String(l.flag || '').toUpperCase();
    if (f === 'H') return 'H';
    if (f === 'L') return 'L';
    if (labComparator(l) && labComparator(l) !== '=') return '';
    if (typeof l.value === 'number' && Number.isFinite(l.value)) {
      if (typeof l.high === 'number' && Number.isFinite(l.high) && l.value > l.high) return 'H';
      if (typeof l.low === 'number' && Number.isFinite(l.low) && l.value < l.low) return 'L';
    }
    return '';
  };

  if (curMode === 'view' && report) {
    return (
      <>
        <div className="modal-head">
          <div>
            <h2>{report.title || '未命名报告'}</h2>
            <p>{[report.date || '日期待确认', report.hospital, report.panel, report.specimen].filter(Boolean).join(' · ')}</p>
          </div>
          <button className="modal-close" type="button" aria-label="关闭" onClick={close}><Icon name="close" /></button>
        </div>
        <div style={{ display: 'flex', gap: 'var(--sp-4)', alignItems: 'flex-start', flexWrap: 'wrap' }}>
          {report.file ? (
            <ReportAttachment src={report.file} alt={report.title || '报告原件'} size={160} />
          ) : (
            <div className="hint">（无原件）</div>
          )}
          <div style={{ flex: 1, minWidth: 240 }}>
            {report.note ? <p className="hint" style={{ margin: '0 0 8px', whiteSpace: 'pre-wrap' }}>备注：{report.note}</p> : null}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, marginBottom: 6 }}>
              <p style={{ margin: 0, fontSize: 13 }}><b>关联检验指标{linkedLabs.length ? `（${linkedLabs.length} 项）` : ''}</b></p>
              {linkedLabs.length > 0 && goMetric ? <span className="hint" style={{ margin: 0, fontSize: 11 }}>点击指标查看趋势</span> : null}
            </div>
            {linkedLabs.length === 0 ? (
              <p className="hint" style={{ margin: 0 }}>（暂无关联的检验指标）</p>
            ) : (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  maxHeight: 260,
                  overflowY: 'auto',
                  paddingRight: 2,
                }}
              >
                {linkedLabs.map((l) => {
                  const trend = getLabTrend(l);
                  const isAbnormal = trend !== '';
                  const hasRange =
                    (typeof l.low === 'number' && Number.isFinite(l.low)) ||
                    (typeof l.high === 'number' && Number.isFinite(l.high));
                  const rangeStr = hasRange
                    ? `参考 ${typeof l.low === 'number' && Number.isFinite(l.low) ? l.low : '—'}–${typeof l.high === 'number' && Number.isFinite(l.high) ? l.high : '—'}`
                    : '';
                  return (
                    <button
                      key={l.id}
                      type="button"
                      title={l.name ? `查看「${l.name}」历史趋势` : undefined}
                      onClick={() => {
                        if (!l.name) return;
                        close();
                        goMetric?.(l.name);
                      }}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 10,
                        width: '100%',
                        textAlign: 'left',
                        padding: '6px 10px',
                        borderRadius: 'var(--r-sm)',
                        border: `1px solid ${isAbnormal ? 'var(--notice-danger-line, #EBC9BC)' : 'var(--line-soft)'}`,
                        background: isAbnormal ? 'var(--st-abnormal-bg, #FAEAE3)' : 'var(--bg-card)',
                        cursor: goMetric && l.name ? 'pointer' : 'default',
                        color: 'var(--ink-1)',
                        fontSize: 12.5,
                      }}
                    >
                      <span style={{ minWidth: 0, flex: 1 }}>
                        <span style={{ fontWeight: 500, color: 'var(--ink-1)' }}>{l.name || '未命名指标'}</span>
                        {rangeStr ? (
                          <small style={{ display: 'block', color: 'var(--ink-4)', fontSize: 11, marginTop: 1 }}>{rangeStr}</small>
                        ) : null}
                      </span>
                      <span
                        style={{
                          whiteSpace: 'nowrap',
                          fontWeight: isAbnormal ? 600 : 500,
                          color: isAbnormal ? 'var(--st-danger, #B4553F)' : 'var(--ink-2)',
                          fontFamily: 'var(--font-num)',
                        }}
                      >
                        {formatLabValue(l)}
                        {trend === 'H' ? ' ↑' : trend === 'L' ? ' ↓' : ''}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
        <div className="form-actions" style={{ marginTop: 'var(--sp-5)' }}>
          <button className="btn btn-primary" type="button" onClick={() => setCurMode('edit')}><Icon name="edit" />编辑</button>
          <button className="btn btn-secondary" type="button" style={{ color: '#B4553F' }} onClick={() => void del()}>删除</button>
          <button className="btn btn-secondary" type="button" onClick={close}>关闭</button>
        </div>
      </>
    );
  }

  // edit 模式
  const ocrSupported = Boolean(getCapabilities().ocr);
  // 已有报告编辑沿用原流程（有能力即可逐张识别）；新增报告按选图前选择的保存方式决定。
  const extractMode = ocrSupported && (Boolean(report) || saveIntent === 'extract');
  const pdfPageReady = !!pdfOcr && !pdfOcr.busy && !!pdfOcr.image && pdfOcr.renderedPage === pdfOcr.page;
  const intentCardStyle = (active: boolean, disabled = false): React.CSSProperties => ({
    display: 'flex',
    alignItems: 'flex-start',
    gap: 8,
    flex: '1 1 220px',
    padding: '8px 10px',
    borderRadius: 'var(--r-sm)',
    border: `1px solid ${active ? 'var(--ink-1)' : 'var(--line)'}`,
    background: active ? 'var(--bg-card)' : 'var(--bg-sunken)',
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.6 : 1,
    fontSize: 12.5,
  });
  return (
    <>
      <div className="modal-head">
        <div>
          <h2>{report ? '编辑报告' : '存一份报告'}</h2>
          <p>拍照或选择图片 / PDF，支持多选 JPG / PNG / WebP 等常见图片和单个 PDF（限 20 MiB）；名称和日期以后可以补</p>
          <p className="modal-archive" style={{ margin: '4px 0 0', overflowWrap: 'anywhere' }}>
            将保存到「<b>{memberLabel}</b>」的档案
          </p>
        </div>
        <button className="modal-close" type="button" aria-label="关闭" onClick={close}><Icon name="close" /></button>
      </div>

      {!report && (
        <div style={{ marginBottom: 'var(--sp-4)' }}>
          <p style={{ margin: '0 0 6px', fontSize: 13 }}>
            <b>选择原件前先选择保存方式</b>
            <span className="hint" style={{ margin: '0 0 0 6px' }}>之后也可以改，已选原件不用重选</span>
          </p>
          <div role="radiogroup" aria-label="保存方式" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <label style={intentCardStyle(saveIntent === 'original')}>
              <input type="radio" name="reportSaveIntent" checked={saveIntent === 'original'} onChange={() => setSaveIntent('original')} style={{ margin: '2px 0 0', flexShrink: 0 }} />
              <span>
                <b>仅存原件</b>
                <span className="hint" style={{ display: 'block', margin: 0 }}>只把照片或 PDF 存入档案，不调用识别；日期可留空，之后随时补。</span>
              </span>
            </label>
            <label style={intentCardStyle(saveIntent === 'extract', !ocrSupported)}>
              <input type="radio" name="reportSaveIntent" disabled={!ocrSupported} checked={saveIntent === 'extract'} onChange={() => setSaveIntent('extract')} style={{ margin: '2px 0 0', flexShrink: 0 }} />
              <span>
                <b>同时提取结果</b>
                <span className="hint" style={{ display: 'block', margin: 0 }}>
                  {ocrSupported ? '选好后由你逐份点击「识别文字」，核对后再确认入库；PDF 不直接识别，需先选页转图并确认。' : '当前环境未启用多模态识别，暂时只能仅存原件。'}
                </span>
              </span>
            </label>
          </div>
          <p className="hint" style={{ margin: '6px 0 0' }}>
            识别不会自动上传、也不会自动写检验：图片点「识别文字」、PDF 选页转图并确认后才送识别，只有点「确认入库」才写入指标。想粘贴文本或用 CSV 批量录入检验，请到「指标趋势」里录入。
          </p>
        </div>
      )}

      <div className="form-actions" style={{ marginTop: 0 }}>
        <label className="btn btn-secondary">
          <Icon name="camera" />拍照
          <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => void onPick(e)} />
        </label>
        <label className="btn btn-secondary">
          <Icon name="upload" />选择文件
          <input ref={fileRef} type="file" accept="image/*,application/pdf,.pdf" multiple hidden onChange={(e) => void onPick(e)} />
        </label>
      </div>
      {!report && extractMode && (
        <div className="notice" role="status" style={{ marginTop: 'var(--sp-3)' }}>
          {files.length === 0
            ? '下一步：先拍照或选择文件；选好后不会自动识别，需要你逐份点击原件下方的「识别文字」（PDF 需先选页转图并确认）。'
            : `下一步：已选 ${files.length} 份原件，无需重选；请逐份点击下方原件下的「识别文字」，核对结果后再点「确认入库」（PDF 不直接送识别，需选页并确认识别）。识别失败也不影响保存原件。`}
        </div>
      )}
      {files.length > 0 && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 'var(--sp-4)' }}>
          {files.map((f, i) => (
            <div key={i} style={{ position: 'relative' }}>
              <ReportAttachment src={f} alt="原件" size={80} />
              <button className="icon-btn" type="button" aria-label="移除" style={{ position: 'absolute', top: -6, right: -6, background: 'var(--bg-card)', borderRadius: '50%' }} onClick={() => removeFile(i)}><Icon name="close" /></button>
              {extractMode && (
                <button
                  className="btn-plain"
                  type="button"
                  style={{ display: 'block', margin: '4px auto 0', fontSize: 12 }}
                  onClick={() => {
                    if (isPdfFile(f)) openPdfOcr(i);
                    else void runOcr(i);
                  }}
                >
                  {isPdfFile(f) ? '选页识别' : '识别文字'}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {!report && duplicateMatches.length > 0 && (
        <div className="notice notice--danger" role="status" style={{ marginTop: 'var(--sp-3)' }}>
          <p style={{ margin: 0 }}><b>发现 {duplicateMatches.length} 份疑似重复的已有报告：</b></p>
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {duplicateMatches.map((m) => (
              <li key={m.report.id}>
                {m.report.date || '日期待确认'}　{m.report.title || '未命名报告'}
                {m.report.hospital ? ` · ${m.report.hospital}` : ''}（{m.reasons.join('；')}）
              </li>
            ))}
          </ul>
          <p className="hint" style={{ margin: '4px 0 0' }}>不会自动合并或覆盖已有报告；若为复测或另一份独立报告，保存时会请你确认后另存为新报告。</p>
        </div>
      )}
      {pdfOcr && extractMode && (
        <div style={{ marginTop: 'var(--sp-4)', padding: 12, background: 'var(--bg-sunken)', borderRadius: 'var(--r-sm)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
            <b style={{ fontSize: 13 }}>PDF 选页转图识别</b>
            <button className="btn-plain" type="button" style={{ fontSize: 12 }} onClick={closePdfOcr}>关闭</button>
          </div>
          <p className="hint" style={{ margin: '0 0 8px' }}>
            PDF 不会直接送去识别：先在浏览器本地把所选页转成图片，核对页码后再确认识别。{pdfOcr.pages ? `共 ${pdfOcr.pages} 页。` : ''}
          </p>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12.5 }}>
              页码
              <input
                type="number"
                min={1}
                max={pdfOcr.pages || undefined}
                value={pdfOcr.page}
                onChange={(e) => {
                  const next = Math.max(1, Math.floor(Number(e.target.value) || 1));
                  setPdfOcr((prev) => (prev ? { ...prev, page: next, err: '' } : prev));
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void loadPdfPage(pdfOcr.idx, pdfOcr.page, pdfOcr.pages);
                  }
                }}
                style={{ width: 64 }}
              />
              {pdfOcr.pages ? `/ ${pdfOcr.pages} 页` : ''}
            </label>
            <button className="btn btn-secondary btn-mini" type="button" disabled={pdfOcr.busy} onClick={() => void loadPdfPage(pdfOcr.idx, pdfOcr.page, pdfOcr.pages)}>
              {pdfOcr.busy ? '本地转图中…' : '本地预览本页'}
            </button>
            <button className="btn btn-primary btn-mini" type="button" disabled={!pdfPageReady} onClick={() => void recognizePdfPage()}>
              识别本页文字
            </button>
          </div>
          {pdfOcr.err && <p className="hint" style={{ margin: '8px 0 0', color: 'var(--st-danger)' }}>{pdfOcr.err}</p>}
          {pdfOcr.image && pdfOcr.renderedPage === pdfOcr.page && (
            <div style={{ marginTop: 8 }}>
              <img src={pdfOcr.image} alt={`PDF 第 ${pdfOcr.page} 页预览`} style={{ maxWidth: 160, maxHeight: 160, borderRadius: 'var(--r-sm)', border: '1px solid var(--line)' }} />
              <p className="hint" style={{ margin: '4px 0 0' }}>以上是本地转换的第 {pdfOcr.page} 页预览，尚未发送识别；点「识别本页文字」后还会请你确认。</p>
            </div>
          )}
        </div>
      )}
      {ocr && extractMode && (
        <div style={{ marginTop: 'var(--sp-4)', padding: 12, background: 'var(--bg-sunken)', borderRadius: 'var(--r-sm)' }}>
          {ocr.busy ? <p className="hint" style={{ margin: 0 }}>正在识别（需要多模态模型）…</p> : ocr.err ? (
            <>
              <p className="hint" style={{ margin: 0, color: 'var(--st-danger)' }}>{ocr.err}</p>
              <p className="hint" style={{ margin: '6px 0 0' }}>识别失败不影响保留原件：可直接点下方「保存」把已选原件（含 PDF）存入档案，也可重新点识别按钮重试或手动填写备注。</p>
            </>
          ) : (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                <b style={{ fontSize: 13 }}>识别结果 · 检验项 {ocr.labs.length} 条 · 原文 {ocr.lines.length} 行</b>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  {ocr.lines.length > 0 && (
                    <button className="btn btn-secondary btn-mini" type="button" onClick={applyOcrToNote}>
                      {draft.note.trim() ? '追加原文到备注' : '一键写入备注'}
                    </button>
                  )}
                  <button className="btn-plain" type="button" style={{ fontSize: 12 }} onClick={() => setOcr(null)}>关闭</button>
                </div>
              </div>
              {ocr.labs.length > 0 ? (
                <>
                  <div className="table-wrap" style={{ maxHeight: 260, overflow: 'auto' }}>
                    <table className="data" style={{ fontSize: 12 }}>
                      <thead><tr><th>项目</th><th>结果</th><th>单位</th><th>参考下限</th><th>参考上限</th><th>提示</th><th /></tr></thead>
                      <tbody>
                        {ocr.labs.map((l, i) => (
                          <tr key={i}>
                            <td><input value={l.name} onChange={(e) => updateOcrLab(i, 'name', e.target.value)} style={{ width: 130 }} /></td>
                            <td>{l.value !== '' || l.qualitative
                              ? <input value={l.value !== '' ? l.value : l.qualitative} onChange={(e) => updateOcrLab(i, l.value !== '' || !l.qualitative ? 'value' : 'qualitative', e.target.value)} style={{ width: 70 }} />
                              : <input value="" onChange={(e) => updateOcrLab(i, 'value', e.target.value)} style={{ width: 70 }} />}</td>
                            <td><input value={l.unit} onChange={(e) => updateOcrLab(i, 'unit', e.target.value)} style={{ width: 56 }} /></td>
                            <td><input value={l.low} onChange={(e) => updateOcrLab(i, 'low', e.target.value)} style={{ width: 56 }} /></td>
                            <td><input value={l.high} onChange={(e) => updateOcrLab(i, 'high', e.target.value)} style={{ width: 56 }} /></td>
                            <td><input value={l.flag} onChange={(e) => updateOcrLab(i, 'flag', e.target.value)} style={{ width: 34 }} /></td>
                            <td className="act"><button className="danger" type="button" onClick={() => removeOcrLab(i)}>移除</button></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8 }}>
                    <button className="btn btn-primary" type="button" disabled={importing} onClick={() => void importLabs()}>
                      {importing ? '入库中…' : `确认入库（${ocr.labs.filter((l) => l.name.trim()).length} 条）`}
                    </button>
                    <span className="hint" style={{ margin: 0 }}>请核对结果、比较符与参考范围。重导会跳过同一报告中完全匹配的结果。</span>
                  </div>
                </>
              ) : (
                <p className="hint" style={{ margin: 0 }}>未识别到结构化检验项。原文见下方，可手动录入。</p>
              )}
              <details style={{ marginTop: 8 }} open={ocr.labs.length === 0 && ocr.lines.length > 0}>
                <summary className="hint" style={{ cursor: 'pointer', margin: 0 }}>查看识别原文（{ocr.lines.length} 行）</summary>
                <pre style={{ margin: '6px 0 0', whiteSpace: 'pre-wrap', fontSize: 12, maxHeight: 200, overflow: 'auto' }}>{ocr.lines.join('\n')}</pre>
              </details>
            </>
          )}
        </div>
      )}
      {importMsg && <div className="notice" role="status" style={{ marginTop: 'var(--sp-3)' }}>{importMsg}</div>}

      <div className="form-grid report-fields" style={{ marginTop: 'var(--sp-4)' }}>
        <label className="field"><span>报告日期</span><input type="date" value={draft.date} onChange={(e) => setDraft((d) => ({ ...d, date: e.target.value }))} /><span className="field-hint">留空表示日期待确认，不会用今天代替。</span></label>
        <label className="field"><span>报告名称</span><input maxLength={60} value={draft.title} onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))} placeholder="如 肝肾常规，可留空" /></label>
        <label className="field"><span>医院 / 机构</span><input maxLength={60} value={draft.hospital} onChange={(e) => setDraft((d) => ({ ...d, hospital: e.target.value }))} /></label>
        <label className="field"><span>项目组套</span><input list="rpPanelsModal" value={draft.panel} onChange={(e) => setDraft((d) => ({ ...d, panel: e.target.value }))} /><datalist id="rpPanelsModal">{PANELS.map((p) => <option key={p} value={p} />)}</datalist></label>
        <label className="field"><span>检验样本</span><input list="rpSpecimensModal" value={draft.specimen} onChange={(e) => setDraft((d) => ({ ...d, specimen: e.target.value }))} /><datalist id="rpSpecimensModal">{SPECIMENS.map((s) => <option key={s} value={s} />)}</datalist></label>
        <label className="field wide"><span>备注</span><textarea rows={3} maxLength={4000} value={draft.note} onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))} placeholder="可手动填写，或识别报告后点上方「一键写入备注」" /></label>
        <label className="field wide">
          <span>关联就诊</span>
          <select value={visitId} onChange={(e) => setVisitId(e.target.value)}>
            <option value="">（不关联）</option>
            {visits
              .slice()
              .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
              .map((x) => (
                <option key={x.id} value={x.id}>
                  {x.date || '未填日期'}　{x.visitType || '就诊'}{x.department ? ` · ${x.department}` : ''}
                  {(() => {
                    const cnt = visitReportIds(x).filter((rid) => rid !== report?.id).length;
                    return cnt > 0 ? `（已关联 ${cnt} 份其它报告）` : '';
                  })()}
                </option>
              ))}
          </select>
          <span className="field-hint">需要手动选：不会按「同一天」自动关联任何报告。</span>
        </label>
      </div>

      <div className="form-actions">
        <button className="btn btn-primary" type="button" disabled={saving} onClick={() => void save()}>{saving ? '保存中…' : '保存'}</button>
        {report ? <button className="btn btn-secondary" type="button" style={{ color: '#B4553F' }} onClick={() => void del()}>删除</button> : null}
        <button className="btn btn-secondary" type="button" onClick={() => (report ? setCurMode('view') : close())}>取消</button>
      </div>
    </>
  );
}
