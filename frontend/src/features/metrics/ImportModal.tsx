// 多模式检验导入：复刻老版 js/app.modal.js 的 openImport / importPreviewHTML / commitImport。
//
// 三种来源（老版另有「JSON 备份」「设备数据」，前者已有整包导入、后者需设备 CSV 解析器，本轮不做）：
//   粘贴文本 —— 固定走 LabParse.text()（内部对逗号分隔行有兜底）
//   CSV 文件 —— 走 LabParse.csv()，失败回落 text()；不要用 auto() 分流
//   图片识别 —— 多张图顺序识别（可取消/重试），按图保留来源与日期，合并进同一个 text() 预览表由人确认
//
// 不可违反的口径：
//   - 只做转写不做推断：识别不到就留空 + 标 problems，低置信度默认不勾选。
//   - 报告没印单位 → 写入时记「—」，不编造单位。
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../../components/icons';
import { useModal } from '../../components/Modal';
import { useArchiveIdentity } from '../../components/ArchiveIdentity';
import { useStore } from '../../store/useStore';
import { api } from '../../api/client';
import { getCapabilities } from '../../api/runtime';
import { shrinkImage, IMAGE_PRESETS } from '../../lib/image';
import { reportLabelMap, sortReportsForPicker } from '../../lib/reportLabel';
import type { Report } from '../../api/types';
import { analyzeImportDiff, importedLab, mergeReportLabsWithStrategy, type ConflictStrategy } from './labImport';
import { useReportModal } from '../reports/ReportModal';
import { clearMemoryDraft, readMemoryDraft, writeMemoryDraft } from '../daily/useMemoryDraft';

const CATS = ['血常规', '肝功能', '肾功能', '其他'];
const PANELS = ['生化', '血常规', '尿常规', '肝功能', '肾功能', '血脂', '影像'];
const SPECIMENS = ['血清', '全血', '尿液', '粪便'];
const todayISO = () => new Date().toISOString().slice(0, 10);
const uid = () => 'lab' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

type Mode = 'text' | 'csv' | 'image';

type ImageStatus = 'pending' | 'running' | 'done' | 'error';

interface ImageMeta {
  date?: string;
  hospital?: string;
  title?: string;
  panel?: string;
  specimen?: string;
  apply?: string;
}

/** 批量识别的单张图片：原件 dataURL、识别状态、原文与来源信息。 */
interface BatchImage {
  id: string;
  name: string;
  url: string;
  status: ImageStatus;
  text: string;
  err?: string;
  meta?: ImageMeta;
}

/** 预览表里的一行（LabParse 的 record + 勾选状态）。 */
interface Row {
  date: string; category: string; name: string;
  value: number | null; qualitative: string; unit: string;
  low: number | null; high: number | null; flag: string; cmp: string;
  conf: string; problems: string[]; raw: string; no: number;
  note?: string;
  observedAt?: string;
  imgId?: string; // 图片识别行的来源图片 id
  include: boolean;
}

const readFileAsDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });

// 拍照/选图先压缩再存与识别：太大会拖慢上传与识别；无法解码时回退原图。
const readImportImage = async (file: File): Promise<string> => {
  try {
    return await shrinkImage(file, IMAGE_PRESETS.report);
  } catch {
    return readFileAsDataUrl(file);
  }
};

const metaText = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const normalizeImageMeta = (raw: any): ImageMeta => {
  const date = metaText(raw?.date).slice(0, 10);
  return {
    date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '',
    hospital: metaText(raw?.hospital),
    title: metaText(raw?.title),
    panel: metaText(raw?.panel),
    specimen: metaText(raw?.specimen),
    apply: metaText(raw?.apply),
  };
};

const IMPORT_DRAFT_KEY = 'labs-import-modal';

/** 仅保存在本页内存的导入草稿（不写入本地存储）；Esc/遮罩关闭后重开可恢复。 */
interface ImportDraft {
  mode: Mode;
  raw: string;
  date: string;
  source: string;
  rows: Row[] | null;
  skipped: { line: string; why: string; no: number }[];
  meta: { specimen?: string; apply?: string };
  imgs: BatchImage[];
  reportId: string;
  newRep: { date: string; title: string; panel: string; specimen: string; hospital: string };
}

const importDraftDirty = (d: ImportDraft): boolean =>
  d.raw.trim() !== ''
  || d.rows !== null
  || d.imgs.length > 0
  || d.source.trim() !== ''
  || d.reportId !== ''
  || d.newRep.title.trim() !== ''
  || d.newRep.panel.trim() !== ''
  || d.newRep.specimen.trim() !== ''
  || d.newRep.hospital.trim() !== ''
  || d.date !== todayISO();

export function useImportModal() {
  const { openModal, closeModal } = useModal();
  return (args: { mode?: Mode; presetReportId?: string; onDone?: () => void } = {}) => {
    openModal(
      <ImportModalBody mode={args.mode || 'text'} presetReportId={args.presetReportId} onDone={args.onDone} close={closeModal} />,
      'wide import-modal',
    );
  };
}

function ImportModalBody({
  mode: initMode,
  presetReportId,
  onDone,
  close,
}: {
  mode: Mode;
  presetReportId?: string;
  onDone?: () => void;
  close: () => void;
}) {
  const { data, reload } = useStore();
  const { confirm, toast } = useModal();
  const reportModal = useReportModal();
  const reports = data?.reports ?? [];
  const labs = data?.labs ?? [];

  const [restoredDraft] = useState<ImportDraft | null>(() => {
    const savedDraft = readMemoryDraft<ImportDraft>(IMPORT_DRAFT_KEY, true);
    return savedDraft && importDraftDirty(savedDraft) ? savedDraft : null;
  });
  const [restoredNotice, setRestoredNotice] = useState(() => restoredDraft !== null);
  const [draftStorageWarning, setDraftStorageWarning] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>(() => restoredDraft?.mode ?? initMode);
  const [raw, setRaw] = useState(() => restoredDraft?.raw ?? '');
  const [date, setDate] = useState(() => restoredDraft?.date ?? todayISO());
  const [source, setSource] = useState(() => restoredDraft?.source ?? '');
  const [rows, setRows] = useState<Row[] | null>(() => restoredDraft?.rows ?? null);
  const [openRows, setOpenRows] = useState<Record<number, boolean>>({}); // 窄屏卡片里展开核对的额外字段
  const [skipped, setSkipped] = useState<{ line: string; why: string; no: number }[]>(() => restoredDraft?.skipped ?? []);
  const [meta, setMeta] = useState<{ specimen?: string; apply?: string }>(() => restoredDraft?.meta ?? {});
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [conflictStrategy, setConflictStrategy] = useState<ConflictStrategy>('skip_conflicts');
  const [imgs, setImgs] = useState<BatchImage[]>(() => (restoredDraft?.imgs ?? []).map((it) => (
    it.status === 'running' ? { ...it, status: 'pending' as ImageStatus, err: undefined } : it
  ))); // 图片批次：每张图的压缩原件、识别状态、原文与来源信息
  // 归到：''=不关联；'__new'=新建一份报告；其它=已有报告 id
  const [reportId, setReportId] = useState(() => presetReportId || restoredDraft?.reportId || '');
  const [newRep, setNewRep] = useState(() => restoredDraft?.newRep ?? { date: todayISO(), title: '', panel: '', specimen: '', hospital: '' });
  const [saved, setSaved] = useState<{
    memberName: string;
    report: Report | null;
    reportLabel: string;
    message: string;
    batchId?: string;
    addedLabIds?: string[];
    restoreLabs?: unknown[];
    addedReportIds?: string[];
    snapshotVersion?: string;
  } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const newReportId = useRef('');
  const newReportIds = useRef<Record<string, string>>({}); // 多原件新建报告：其余原件的报告 id（重试保持幂等）
  const batchId = useRef('');
  const cancelRef = useRef(false);
  const runSeq = useRef(0);

  useEffect(() => () => {
    cancelRef.current = true;
    runSeq.current += 1;
  }, []);

  // 内存 + 会话草稿：任何输入变化都同步保存，支持跨刷新恢复；保存成功/明确放弃/回到空白后清除；不写入 localStorage。
  const draftSnapshot: ImportDraft = { mode, raw, date, source, rows, skipped, meta, imgs, reportId, newRep };
  const draftRef = useRef<ImportDraft | null>(null);
  draftRef.current = saved || !importDraftDirty(draftSnapshot) ? null : draftSnapshot;
  useEffect(() => {
    if (draftRef.current) {
      const res = writeMemoryDraft(IMPORT_DRAFT_KEY, draftRef.current, true);
      setDraftStorageWarning(res.ok ? null : (res.warning || '会话草稿写入失败，刷新页面后可能无法自动恢复，请及时保存。'));
    } else {
      clearMemoryDraft(IMPORT_DRAFT_KEY, true);
      setDraftStorageWarning(null);
    }
  }, [mode, raw, date, source, rows, skipped, meta, imgs, reportId, newRep, saved]);
  useEffect(() => () => {
    // 弹层被 Esc/遮罩关闭时直接卸载：把最新输入留在内存与会话草稿中，重开或刷新可恢复
    if (draftRef.current) writeMemoryDraft(IMPORT_DRAFT_KEY, draftRef.current, true);
  }, []);

  const discardDraft = () => {
    clearMemoryDraft(IMPORT_DRAFT_KEY);
    draftRef.current = null;
    setMode(initMode);
    setRaw('');
    setDate(todayISO());
    setSource('');
    setRows(null);
    setOpenRows({});
    setSkipped([]);
    setMeta({});
    setImgs([]);
    setReportId('');
    setNewRep({ date: todayISO(), title: '', panel: '', specimen: '', hospital: '' });
    setErr(null);
    setRestoredNotice(false);
  };

  const currentMemberName = useArchiveIdentity().label;

  const reportEntryById = useMemo(
    () => reportLabelMap(sortReportsForPicker(reports), labs),
    [reports, labs],
  );
  const reportEntries = useMemo(() => Array.from(reportEntryById.values()), [reportEntryById]);
  const selectedReportEntry = reportId && reportId !== '__new' ? reportEntryById.get(reportId) || null : null;

  const originalImgs = imgs.filter((it) => it.url);
  const doneImgs = imgs.filter((it) => it.status === 'done' && it.text.trim());
  const pendingImgs = imgs.filter((it) => it.status === 'pending');
  const failedImgs = imgs.filter((it) => it.status === 'error');
  const runningImg = imgs.find((it) => it.status === 'running');

  //  多图来源核对：医院/日期不一致时禁止合并挂到同一份报告，避免误合并。
  const batchConflict = useMemo(() => {
    if (mode !== 'image') return { dateList: [] as string[], hospitalList: [] as string[], date: false, hospital: false, any: false };
    const dates = new Set<string>();
    const hospitals = new Set<string>();
    for (const it of imgs) {
      if (it.status !== 'done' || !it.text.trim()) continue;
      const d = (it.meta?.date || '').trim();
      if (d) dates.add(d);
      const h = (it.meta?.hospital || '').trim();
      if (h) hospitals.add(h);
    }
    // 预览里再按各行实际日期核对（各图分别解析，避免默认日期掩盖不同日期）
    if (rows) for (const r of rows) if (r.imgId && r.date) dates.add(r.date);
    const dateList = Array.from(dates).sort();
    const hospitalList = Array.from(hospitals).filter(Boolean);
    return {
      dateList, hospitalList,
      date: dateList.length > 1, hospital: hospitalList.length > 1,
      any: dateList.length > 1 || hospitalList.length > 1,
    };
  }, [imgs, rows, mode]);
  const batchConflictDetail = [
    batchConflict.date ? `日期不一致（${batchConflict.dateList.join('、')}）` : '',
    batchConflict.hospital ? `医院不一致（${batchConflict.hospitalList.join('、')}）` : '',
  ].filter(Boolean).join('，');

  const parse = (text: string, viaCsv: boolean) => {
    const LP = window.LabParse;
    if (!LP) { setErr('解析脚本没有加载成功，请刷新页面再试'); setRows(null); return; }
    if (!text.trim()) {
      setErr(mode === 'image' ? '还没有识别出文字，先选一张报告照片' : '请先把报告文字粘贴进来');
      setRows(null);
      return;
    }
    // CSV tab 走 csv()，失败回落 text()；文本 tab 固定走 text()
    let res = viaCsv ? LP.csv(text, { date }) : LP.text(text, { date });
    if (viaCsv && (res.error || !res.rows.length)) res = LP.text(text, { date });
    if (res.error) { setErr(res.error); setRows(null); return; }
    if (!res.rows.length) {
      setErr('没有识别到可用的检验结果。检查一下是否复制到了数值那一列，或改用 CSV。');
      setRows(null);
      return;
    }
    setErr(null);
    // 低置信度默认不勾选，由人在预览表确认
    setRows(res.rows.map((r) => ({ ...r, include: r.conf !== 'low' })));
    setOpenRows({});
    setSkipped(res.skipped || []);
    setMeta(res.meta || {});
    // 新建报告时用报告表头预填组套/样本（只转写，不推测）
    setNewRep((n) => ({ ...n, date: n.date || date, panel: n.panel || res.meta?.apply || '', specimen: n.specimen || res.meta?.specimen || '' }));
  };

  const onPickCsv = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (fileRef.current) fileRef.current.value = '';
    if (!f) return;
    const text = await f.text();
    setRaw(text);
    parse(text, true);
  };

  const updateImg = (id: string, patch: Partial<BatchImage>) =>
    setImgs((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));

  const removeImg = (id: string) => setImgs((prev) => prev.filter((it) => it.id !== id));

  const imageStatusText = (it: BatchImage) => {
    if (it.status === 'pending') return '待识别';
    if (it.status === 'running') return '识别中…';
    if (it.status === 'done') return `已识别 ${it.text.split('\n').filter((l) => l.trim()).length} 行`;
    return '识别失败';
  };

  const imageSourceText = (it: BatchImage) => {
    const meta = it.meta || {};
    return [meta.hospital, meta.date].filter(Boolean).join(' · ');
  };

  const imgLabel = (imgId?: string) => {
    if (!imgId) return '';
    const idx = imgs.findIndex((it) => it.id === imgId);
    return idx >= 0 ? `图${idx + 1} ${imgs[idx].name}` : '';
  };

  // 每行来源明确到图片文件名 + 该图识别出的医院（+ 手动填写的报告来源），写入时随行保存。
  const rowSource = (r: Row) => {
    if (!r.imgId) return source.trim();
    const it = imgs.find((x) => x.id === r.imgId);
    if (!it) return source.trim();
    const bits = [imgLabel(r.imgId)];
    const hospital = (it.meta?.hospital || '').trim();
    if (hospital) bits.push(hospital);
    const manual = source.trim();
    if (manual && manual !== hospital) bits.push(manual);
    return bits.filter(Boolean).join(' · ');
  };

  const onPickImages = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fs = Array.from(e.target.files || []);
    if (fileRef.current) fileRef.current.value = '';
    if (!fs.length) return;
    setErr(null);
    // 选图只在本地压缩保存原件，不自动上传/识别；由「开始识别」显式触发
    const prepared = await Promise.all(fs.map(async (f) => {
      const name = f.name || '未命名图片';
      try {
        return { name, url: await readImportImage(f), error: '' };
      } catch (ex: any) {
        return { name, url: '', error: ex?.message || '读取失败' };
      }
    }));
    const ok = prepared.filter((p) => p.url);
    const bad = prepared.filter((p) => !p.url);
    if (ok.length) {
      setImgs((prev) => [
        ...prev,
        ...ok.map((p) => ({
          id: 'img' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
          name: p.name, url: p.url, status: 'pending' as ImageStatus, text: '',
        })),
      ]);
    }
    if (bad.length) {
      setErr('以下图片读取失败，未加入批次：' + bad.map((p) => `${p.name}（${p.error}）`).join('；')
        + (ok.length ? '；其余图片已加入，可继续识别。' : ''));
    }
  };

  // 逐张顺序识别；任何失败只记为可重试的错误项，不写入文字/结果；取消后忽略在途返回。
  const runBatch = async (ids: string[]) => {
    if (ocrBusy) return;
    const targets = imgs.filter((it) => ids.includes(it.id) && it.url);
    if (!targets.length) return;
    const seq = ++runSeq.current;
    cancelRef.current = false;
    setOcrBusy(true);
    setErr(null);
    try {
      for (const t of targets) {
        if (cancelRef.current || runSeq.current !== seq) break;
        updateImg(t.id, { status: 'running', err: undefined });
        try {
          const r = await api.ai.parse(t.url);
          if (cancelRef.current || runSeq.current !== seq) break; // 已取消：不采纳迟到结果
          if (r?.error) throw new Error(typeof r.error === 'string' ? r.error : '识别失败');
          const lines: string[] = Array.isArray(r?.lines)
            ? r.lines
              .map((x: any) => (typeof x === 'string' ? x : x?.text))
              .filter((x: unknown): x is string => typeof x === 'string' && x.trim() !== '')
            : [];
          const text = lines.join('\n');
          if (!text.trim()) throw new Error('没有识别出文字');
          updateImg(t.id, { status: 'done', text, meta: normalizeImageMeta(r?.meta), err: undefined });
        } catch (ex: any) {
          if (cancelRef.current || runSeq.current !== seq) break;
          updateImg(t.id, { status: 'error', text: '', meta: undefined, err: ex?.message || '未知错误' });
        }
      }
    } finally {
      if (runSeq.current === seq) setOcrBusy(false);
    }
  };

  const cancelBatch = () => {
    cancelRef.current = true;
    runSeq.current += 1;
    setImgs((prev) => prev.map((it) => (it.status === 'running' ? { ...it, status: 'pending' as ImageStatus } : it)));
    setOcrBusy(false);
  };

  // 合并预览：每张成功图片分别解析，行保留所属图片；解析报错/无结果不计入结果。
  const parseImagesPreview = () => {
    const LP = window.LabParse;
    if (!LP) { setErr('解析脚本没有加载成功，请刷新页面再试'); setRows(null); return; }
    const usable = imgs.filter((it) => it.status === 'done' && it.text.trim());
    if (!usable.length) {
      setErr(failedImgs.length ? '没有成功识别的图片，请先重试失败的图片' : '还没有识别出文字，先点「开始识别」');
      setRows(null);
      return;
    }
    const allRows: Row[] = [];
    const allSkipped: { line: string; why: string; no: number }[] = [];
    const unparsed: string[] = [];
    const firstMeta: { specimen?: string; apply?: string } = {};
    for (const it of usable) {
      const res = LP.text(it.text, { date: it.meta?.date || date });
      if (res.error) { unparsed.push(`${it.name}：${res.error}`); continue; }
      if (!res.rows.length) { unparsed.push(`${it.name}：没有识别到可用的检验结果`); continue; }
      for (const r of res.rows) allRows.push({ ...r, include: r.conf !== 'low', imgId: it.id });
      for (const s of res.skipped || []) allSkipped.push({ ...s, line: `${it.name}｜${s.line}` });
      if (!firstMeta.specimen && res.meta?.specimen) firstMeta.specimen = res.meta.specimen;
      if (!firstMeta.apply && res.meta?.apply) firstMeta.apply = res.meta.apply;
    }
    if (!allRows.length) {
      setErr('没有识别到可用的检验结果：' + (unparsed.length ? unparsed.join('；') : '请检查图片是否清晰，或改用粘贴文本。'));
      setRows(null);
      return;
    }
    setErr(unparsed.length ? '以下图片未生成预览（未计入结果）：' + unparsed.join('；') : null);
    setRows(allRows);
    setOpenRows({});
    setSkipped(allSkipped);
    setMeta(firstMeta);
    setNewRep((n) => ({ ...n, date: n.date || date, panel: n.panel || firstMeta.apply || '', specimen: n.specimen || firstMeta.specimen || '' }));
  };

  const picked = (rows || []).filter((r) => r.include);
  const need = (rows || []).filter((r) => r.conf !== 'high').length;
  const setRow = (i: number, patch: Partial<Row>) =>
    setRows((prev) => (prev ? prev.map((r, j) => (j === i ? { ...r, ...patch, observedAt: patch.date ?? r.observedAt } : r)) : prev));

  // 导入前预检：计算针对目标报告的新增 / 重复 / 冲突明细
  const previewDiff = useMemo(() => {
    if (!rows || !picked.length) return null;
    const targetRid = reportId && reportId !== '__new' ? reportId : '';
    const candidateLabs = picked.flatMap((r, idx) => {
      const { include: _include, conf: _conf, problems: _problems, raw: _raw, no: _no, imgId: _imgId, ...row } = r;
      const lab = importedLab({ ...row }, `preview-${idx}`, targetRid, rowSource(r));
      return lab ? [lab] : [];
    });
    return analyzeImportDiff(labs, candidateLabs);
  }, [rows, picked, reportId, labs, source, imgs]);

  const closeSafely = () => {
    cancelRef.current = true;
    runSeq.current += 1;
    close();
  };

  const undoLastImport = async () => {
    const hasUndo = Boolean(
      saved?.addedLabIds?.length
      || saved?.restoreLabs?.length
      || saved?.addedReportIds?.length
      || saved?.batchId,
    );
    if (!hasUndo || !saved || undoing) return;
    const ok = await confirm({
      title: '撤销本次导入？',
      message: '将移除本次导入新增的检验与新建报告，并把本次覆盖更新的原有检验恢复为导入前原值，不影响之后的其他修改。',
      confirmText: '确认撤销',
      cancelText: '取消',
      danger: true,
    });
    if (!ok) return;
    setUndoing(true);
    try {
      const version = data?.snapshotVersion || saved.snapshotVersion;
      const res = await api.undoImportBatch(
        {
          batchId: saved.batchId,
          addedLabIds: saved.addedLabIds,
          restoreLabs: saved.restoreLabs,
          reportIds: saved.addedReportIds,
        },
        version,
      );
      await reload();
      toast(`已精准撤销本次导入（移除新增检验 ${res.removedLabs} 条、恢复原有检验 ${res.restoredLabs} 条、移除新建报告 ${res.removedReports} 份）`);
      setSaved(null);
      onDone?.();
    } catch (e) {
      setErr('撤销失败：' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setUndoing(false);
    }
  };

  const commit = async () => {
    if (!data || busy) return;
    if (!picked.length) { setErr('还没有勾选任何记录'); return; }
    if (reportId === '__new' && !newRep.title.trim()) { setErr('新报告还没填名称'); return; }
    if (reportId && reportId !== '__new' && !reports.some((report) => report.id === reportId)) {
      setErr('所选报告已移除，请重新选择。');
      return;
    }
    if (batchConflict.any && reportId) {
      setErr(`多张图片识别出的${batchConflictDetail}，可能不是同一份报告，不能合并挂到同一份报告；请改为「（不关联报告）」按各图来源分别保存，或返回修改移除/分开不一致的图片。`);
      return;
    }

    const rid = reportId === '__new' ? (newReportId.current ||= uid().replace(/^lab/, 'rep')) : reportId;
    const firstOriginalId = originalImgs[0]?.id;
    const reportIdForImage = (imgId?: string) => {
      if (reportId !== '__new' || !imgId) return rid;
      if (!originalImgs.some((it) => it.id === imgId) || imgId === firstOriginalId) return rid;
      return (newReportIds.current[imgId] ||= uid().replace(/^lab/, 'rep'));
    };
    const batch = (batchId.current ||= uid().replace(/^lab/, 'batch'));
    const incoming = picked.flatMap((r) => {
      const { include: _include, conf: _conf, problems: _problems, raw: _raw, no: _no, imgId, ...row } = r;
      const targetId = reportId === '__new' ? reportIdForImage(imgId) : rid;
      const lab = importedLab({ ...row, batchId: batch }, uid(), targetId, rowSource(r));
      return lab ? [lab] : [];
    });
    if (!incoming.length) { setErr('没有可写入的记录，请检查日期和结果。'); return; }
    const merged = mergeReportLabsWithStrategy(labs, incoming, conflictStrategy);
    setBusy(true);
    setErr(null);
    const addedReports: Report[] = [];
    try {
      const version = data.snapshotVersion;
      let savedReport: Report | null = reportId && reportId !== '__new'
        ? reports.find((report) => report.id === reportId) || null
        : null;
      if (reportId === '__new') {
        // 新建报告：每张原件各存一条报告记录（与报告弹窗的多原件一致），全部保留，不覆盖已有记录
        const now = Date.now();
        const base = {
          date: newRep.date, title: newRep.title.trim(), panel: newRep.panel.trim(),
          specimen: newRep.specimen.trim(), hospital: newRep.hospital.trim(), note: '',
        };
        const wanted = originalImgs.length
          ? originalImgs.map((it) => ({ id: reportIdForImage(it.id), file: it.url }))
          : [{ id: rid, file: '' }];
        for (const w of wanted) {
          if (reports.some((report) => report.id === w.id) || addedReports.some((report) => report.id === w.id)) continue;
          addedReports.push({ ...base, id: w.id, file: w.file, createdAt: now });
        }
        savedReport = reports.find((report) => report.id === wanted[0].id)
          || addedReports.find((report) => report.id === wanted[0].id)
          || { ...base, id: wanted[0].id, file: wanted[0].file, createdAt: now };
      }
      const needWriteLabs = merged.added > 0 || merged.updated > 0;
      let bundleRes: { recoveryId?: string; snapshotVersion?: string } | null = null;
      if (addedReports.length || needWriteLabs) {
        bundleRes = await api.putReportBundle({
          reports: addedReports.length ? [...reports, ...addedReports] : undefined,
          labs: needWriteLabs ? merged.rows : undefined,
        }, version);
      }
      await reload();

      const nextReports: Report[] = addedReports.length ? [...reports, ...addedReports] : reports;
      const nextLabs = merged.rows;
      const labelMap = reportLabelMap(sortReportsForPicker(nextReports), nextLabs);
      const reportLabel = savedReport ? (labelMap.get(savedReport.id)?.label || '') : '';
      const originalsNote = reportId === '__new' && originalImgs.length ? `；原件 ${originalImgs.length} 张已保存` : '';
      const updateNote = merged.updated ? `，更新 ${merged.updated} 条` : '';
      const conflictNote = merged.conflicts && conflictStrategy === 'skip_conflicts' ? `，跳过冲突 ${merged.conflicts} 条` : '';
      const countsMessage = `新增 ${merged.added} 条${updateNote}，跳过同报告重复 ${merged.duplicates} 条${conflictNote}，跳过无效 ${picked.length - incoming.length} 条${originalsNote}`;
      const feedback = `已写入成员「${currentMemberName}」：${countsMessage}；${
        savedReport ? `关联报告：${reportLabel}` : '未关联报告（结果单独保存）'
      }`;
      toast(feedback);
      setSaved({
        memberName: currentMemberName,
        report: savedReport,
        reportLabel,
        message: countsMessage,
        batchId: merged.added > 0 ? batch : undefined,
        addedLabIds: merged.addedIds,
        restoreLabs: merged.updatedOriginals,
        addedReportIds: addedReports.map((r) => r.id),
        snapshotVersion: bundleRes?.snapshotVersion,
      });
      setRestoredNotice(false);
      clearMemoryDraft(IMPORT_DRAFT_KEY, true);
      onDone?.();
    } catch (e) {
      setErr('写入失败：' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };

  const viewSavedReport = () => {
    const target = saved?.report;
    if (!target) return;
    const latest = reports.find((report) => report.id === target.id) || target;
    // 复用现有单模态：openModal 直接替换当前导入弹层，关闭报告详情后回到原页面
    reportModal({
      mode: 'view',
      report: latest,
      onSaved: () => void reload(),
      onDeleted: () => void reload(),
    });
  };

  return (
    <>
      <div className="modal-head">
        <div><h2>导入数据</h2><p>请核对预览后再保存到当前成员「{currentMemberName}」的档案。</p></div>
        <button className="modal-close" type="button" aria-label="关闭" onClick={closeSafely}><Icon name="close" /></button>
      </div>

      {saved ? (
        <>
          <div className="notice notice--info" role="status" style={{ margin: '12px 0' }}>
            <div>
              <p style={{ margin: 0 }}><b>已保存到成员「{saved.memberName}」</b></p>
              <p style={{ margin: '4px 0 0' }}>{saved.message}</p>
              {saved.report ? (
                <p style={{ margin: '4px 0 0' }}>关联报告：<b>{saved.reportLabel}</b></p>
              ) : (
                <p style={{ margin: '4px 0 0' }}>未关联报告：本次结果单独保存，未绑定任何报告。</p>
              )}
            </div>
          </div>
          <div className="form-actions">
            {saved.report && (
              <button className="btn btn-primary" type="button" onClick={viewSavedReport}>查看报告详情</button>
            )}
            {(saved.addedLabIds?.length || saved.restoreLabs?.length || saved.addedReportIds?.length || saved.batchId) ? (
              <button
                className="btn btn-secondary"
                type="button"
                disabled={undoing}
                style={{ color: '#B4553F' }}
                onClick={() => void undoLastImport()}
              >
                {undoing ? '撤销中…' : '撤销本次导入'}
              </button>
            ) : null}
            <button className="btn btn-secondary" type="button" onClick={close}>{saved.report ? '关闭' : '完成'}</button>
          </div>
        </>
      ) : (
        <>
      {draftStorageWarning && (
        <div className="notice notice--warn" role="alert" style={{ margin: '12px 0' }}>
          <p style={{ margin: 0 }}><b>草稿未能写入浏览器会话存储</b>：{draftStorageWarning}</p>
        </div>
      )}
      {restoredNotice && (
        <div className="notice notice--info" role="status" style={{ margin: '12px 0' }}>
          <div>
            <p style={{ margin: 0 }}><b>已恢复上次未保存的草稿</b>（仅保存在本页内存，按当前成员隔离，不写入本地存储；保存或放弃后清除）</p>
            <div className="form-actions" style={{ marginTop: 8 }}>
              <button className="btn btn-primary btn-mini" type="button" onClick={() => setRestoredNotice(false)}>继续编辑</button>
              <button className="btn btn-secondary btn-mini" type="button" onClick={discardDraft}>放弃草稿</button>
            </div>
          </div>
        </div>
      )}
      <div className="chip-tabs">
        {([['text', '粘贴文本'], ['image', '图片识别'], ['csv', 'CSV 文件']] as const).map(([k, label]) => (
          <button
            key={k}
            type="button"
            className={'chip-tab' + (mode === k ? ' is-on' : '')}
            aria-pressed={mode === k}
            onClick={() => { if (ocrBusy) cancelBatch(); setMode(k); setRows(null); setErr(null); }}
          >
            {label}
          </button>
        ))}
      </div>

      {err && <div className="notice notice--danger" role="alert" style={{ margin: '12px 0' }}>{err}</div>}

      {!rows ? (
        <>
          {mode === 'text' && (
            <div className="field" style={{ marginTop: 12 }}>
              <label>粘贴化验单或体检报告的文字</label>
              <textarea
                className="imp-text"
                value={raw}
                onChange={(e) => setRaw(e.target.value)}
                placeholder={'从医院 App 或体检报告里选中文字复制过来，保留原来的换行即可。\n\n尿酸\t486\tμmol/L\t208-428\t↑'}
                style={{ minHeight: 160 }}
              />
            </div>
          )}

          {mode === 'csv' && (
            <div className="imp-drop" style={{ marginTop: 12 }}>
              <b>选择 CSV 文件</b>
              <p>表头需含「项目 / 结果」这类列名；单位与参考范围列可选。</p>
              <label className="btn btn-ghost">
                选择文件
                <input ref={fileRef} type="file" accept=".csv,.txt,.tsv,text/csv,text/plain" hidden onChange={(e) => void onPickCsv(e)} />
              </label>
            </div>
          )}

          {mode === 'image' && (
            <div className="imp-drop" style={{ marginTop: 12 }}>
              <b>{getCapabilities().ocr ? '选择报告照片' : '当前部署未启用图片识别'}</b>
              {getCapabilities().ocr && <>
              <p>同一份报告可一次选多张图片，选好后点「开始识别」才会逐张发送到配置的多模态模型；识别结果需逐张核对、合并预览并确认后才写入。不会自动上传或自动写入。</p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <label className="btn btn-ghost" style={{ marginTop: 0 }}>
                  {ocrBusy ? '识别中…' : imgs.length ? '继续添加图片' : '选择图片'}
                  <input ref={fileRef} type="file" accept="image/*" multiple hidden disabled={ocrBusy} onChange={(e) => void onPickImages(e)} />
                </label>
                {ocrBusy && (
                  <button className="btn btn-secondary btn-mini" type="button" onClick={cancelBatch}>取消识别</button>
                )}
              </div>
              {imgs.length > 0 && (
                <div role="status" style={{ marginTop: 8, width: '100%', textAlign: 'left' }}>
                  <p className="hint" style={{ margin: 0 }}>
                    已选 {imgs.length} 张：待识别 {pendingImgs.length} · 已识别 {doneImgs.length} · 失败 {failedImgs.length}
                  </p>
                  {ocrBusy && (
                    <>
                      <p className="hint" style={{ margin: '4px 0 0' }}>
                        识别中：第 {Math.min(imgs.length, doneImgs.length + failedImgs.length + 1)} / {imgs.length} 张{runningImg ? `（${runningImg.name}）` : ''}
                      </p>
                      <progress value={doneImgs.length + failedImgs.length} max={Math.max(1, imgs.length)} style={{ width: '100%', height: 6, marginTop: 4 }} />
                    </>
                  )}
                  <ul style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {imgs.map((it, idx) => (
                      <li key={it.id} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', flexWrap: 'wrap', padding: 8, border: '1px solid var(--line)', borderRadius: 8, background: 'var(--bg-card)' }}>
                        {it.url ? <img src={it.url} alt="" style={{ width: 48, height: 48, objectFit: 'cover', borderRadius: 6, border: '1px solid var(--line-soft)', flex: '0 0 auto' }} /> : null}
                        <div style={{ flex: '1 1 180px', minWidth: 0 }}>
                          <p style={{ margin: 0, fontSize: 12, overflowWrap: 'anywhere' }}><b>图{idx + 1} · {it.name}</b></p>
                          <p className="hint" style={{ margin: '2px 0 0' }}>
                            {imageStatusText(it)}
                            {it.status === 'error' && it.err ? `：${it.err}` : ''}
                            {it.status === 'done' && imageSourceText(it) ? ` · ${imageSourceText(it)}` : ''}
                          </p>
                          {it.status === 'done' && (
                            <details style={{ marginTop: 4 }}>
                              <summary className="hint" style={{ cursor: 'pointer', margin: 0 }}>识别到的文字（认错的字可以直接改）</summary>
                              <textarea className="imp-text" value={it.text} onChange={(e) => updateImg(it.id, { text: e.target.value })} style={{ minHeight: 90, marginTop: 4 }} />
                            </details>
                          )}
                        </div>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flex: '0 0 auto' }}>
                          {it.status === 'error' && (
                            <button className="btn btn-secondary btn-mini" type="button" disabled={ocrBusy || !it.url} onClick={() => void runBatch([it.id])}>重试</button>
                          )}
                          <button className="btn-plain" type="button" disabled={ocrBusy || it.status === 'running'} onClick={() => removeImg(it.id)}>移除</button>
                        </div>
                      </li>
                    ))}
                  </ul>
                  {failedImgs.length > 0 && !ocrBusy && (
                    <p className="hint" style={{ margin: '6px 0 0', color: 'var(--st-danger)' }}>
                      {failedImgs.length} 张识别失败，不计入识别结果；可逐张点「重试」或点下方「重试失败」，其余成功图片仍可先合并预览。
                    </p>
                  )}
                </div>
              )}
              </>}
            </div>
          )}

          {mode === 'image' && batchConflict.any && (
            <div className="notice notice--warn" role="alert" style={{ marginTop: 12 }}>
              <div>
                <p style={{ margin: 0 }}><b>识别出的医院/日期不一致，可能不是同一份报告</b></p>
                <p style={{ margin: '4px 0 0' }}>{batchConflictDetail}。合并预览时不会允许挂到同一份报告；可移除或分开识别不一致的图片。</p>
              </div>
            </div>
          )}

          <div className="form-grid" style={{ marginTop: 12 }}>
            <label className="field"><span>默认日期</span><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
            <label className="field"><span>报告来源</span><input maxLength={60} value={source} placeholder="如 市一院体检中心" onChange={(e) => setSource(e.target.value)} /></label>
          </div>
          <p className="hint" style={{ marginTop: 10 }}>正文里带日期时以正文为准。识别不到的行不会写入，下一步可以逐条查看跳过原因。</p>
          <div className="form-actions">
            {mode === 'text' && (
              <button className="btn btn-primary" type="button" onClick={() => parse(raw, false)}>解析预览</button>
            )}
            {mode === 'image' && (
              ocrBusy ? (
                <button className="btn btn-secondary" type="button" onClick={cancelBatch}>取消识别</button>
              ) : (
                <>
                  {pendingImgs.length > 0 && (
                    <button className="btn btn-primary" type="button" onClick={() => void runBatch(pendingImgs.map((it) => it.id))}>
                      开始识别（{pendingImgs.length} 张）
                    </button>
                  )}
                  {failedImgs.length > 0 && (
                    <button className="btn btn-secondary" type="button" onClick={() => void runBatch(failedImgs.map((it) => it.id))}>
                      重试失败（{failedImgs.length} 张）
                    </button>
                  )}
                  {doneImgs.length > 0 && (
                    <button className={pendingImgs.length || failedImgs.length ? 'btn btn-secondary' : 'btn btn-primary'} type="button" onClick={parseImagesPreview}>
                      合并预览（{doneImgs.length} 张）
                    </button>
                  )}
                </>
              )
            )}
            <button className="btn btn-secondary" type="button" onClick={closeSafely}>取消</button>
          </div>
        </>
      ) : (
        <>
          <div className="notice notice--info" role="status" style={{ margin: '12px 0' }}>
            <div>
              <p style={{ margin: 0 }}>当前成员：<b>{currentMemberName}</b>（这批结果将保存到该成员档案）</p>
            </div>
          </div>
          {mode === 'image' && imgs.length > 0 && (
            <div className="notice" role="status" style={{ margin: '12px 0' }}>
              <div>
                <p style={{ margin: 0 }}><b>本次图片：{imgs.length} 张</b>（已识别 {doneImgs.length} 张{failedImgs.length ? `，失败 ${failedImgs.length} 张未纳入` : ''}）</p>
                <p className="hint" style={{ margin: '4px 0 0' }}>
                  {imgs.map((it, idx) => `图${idx + 1} ${it.name}（${imageStatusText(it)}${it.status === 'done' && imageSourceText(it) ? ` · ${imageSourceText(it)}` : ''}）`).join('；')}
                </p>
                {failedImgs.length > 0 && (
                  <p className="hint" style={{ margin: '4px 0 0' }}>失败图片不进入预览，也不作为结果；可点「返回修改」重试失败的图片后再合并预览。</p>
                )}
              </div>
            </div>
          )}
          {batchConflict.any && (
            <div className="notice notice--warn" role="alert" style={{ margin: '12px 0' }}>
              <div>
                <p style={{ margin: 0 }}><b>多张图片的医院/日期不一致，可能不是同一份报告</b></p>
                <p style={{ margin: '4px 0 0' }}>{batchConflictDetail}。为避免误合并，本次不能挂到同一份报告；可改选「（不关联报告）」按各图来源分别保存，或返回修改移除/分开不一致的图片。</p>
              </div>
            </div>
          )}
          <div className="imp-stat">
            <div><b>{rows.length}</b><span>识别到</span></div>
            <div><b>{picked.length}</b><span>将写入</span></div>
            <div className={need ? 'warn' : ''}><b>{need}</b><span>需确认</span></div>
            <div><b>{skipped.length}</b><span>跳过</span></div>
          </div>
          <div className="imp-tools">
            <label className="imp-check">
              <input
                type="checkbox"
                checked={picked.length === rows.length}
                onChange={(e) => setRows((p) => (p ? p.map((r) => ({ ...r, include: e.target.checked })) : p))}
              />
              全选
            </label>
            <span className="hint">类别按项目名推断，可直接改；数值与单位照报告原文，不做换算。</span>
          </div>
          <div className="imp-scroll">
            <table className="imp-table">
              <thead><tr><th /><th>日期</th><th>项目</th><th>结果</th><th>提示</th><th>单位</th><th>参考范围</th><th>类别</th></tr></thead>
              <tbody>
                {rows.map((r, i) => {
                  const hasNum = typeof r.value === 'number' && Number.isFinite(r.value);
                  const out = hasNum && !r.cmp && ((r.low !== null && (r.value as number) < r.low) || (r.high !== null && (r.value as number) > r.high));
                  const ref = r.low === null && r.high === null ? '—' : `${r.low === null ? '—' : r.low} – ${r.high === null ? '—' : r.high}`;
                  const open = !!openRows[i];
                  const stateText = r.conf === 'low'
                    ? (r.include ? '低置信度 · 已勾选' : '低置信度 · 未勾选')
                    : !r.include ? '不写入' : r.conf !== 'high' ? '需核对 · 已勾选' : '将写入';
                  const stateTone = r.conf === 'low' || (r.include && r.conf !== 'high') ? ' is-warn' : r.include ? ' is-on' : ' is-off';
                  return (
                    <tr key={i} className={(r.include ? '' : 'off') + (r.conf === 'low' ? ' low' : '') + (open ? ' is-open' : '')}>
                      <td className="imp-c-check"><input type="checkbox" checked={r.include} aria-label="选择这一行" onChange={(e) => setRow(i, { include: e.target.checked })} /></td>
                      <td className="imp-c-date" data-label="日期">
                        <input type="date" className="imp-in date" value={r.date} onChange={(e) => setRow(i, { date: e.target.value })} />
                        <span className="imp-c-source">来源：{rowSource(r) || '未填写'}</span>
                      </td>
                      <td className="imp-c-name">
                        <input className="imp-in name" maxLength={80} value={r.name} onChange={(e) => setRow(i, { name: e.target.value })} />
                        {r.problems.length ? <span className="imp-note">{r.problems.join('、')}</span> : null}
                        <span className={'imp-card-state' + stateTone}>{stateText}</span>
                      </td>
                      <td className={'num imp-c-result' + (out || r.flag ? ' mark' : '')}>{hasNum ? `${r.cmp}${r.value}` : (r.qualitative || '—')}</td>
                      <td className="flag imp-c-flag">{r.flag === 'H' || out ? '↑' : r.flag === 'L' ? '↓' : '—'}</td>
                      <td className="imp-c-unit"><input className="imp-in unit" maxLength={40} value={r.unit} placeholder="—" aria-label="单位" onChange={(e) => setRow(i, { unit: e.target.value })} /></td>
                      <td className="ref imp-c-ref" data-label="参考范围">{ref}</td>
                      <td className="imp-c-cat" data-label="类别">
                        <select className="imp-in cat" value={r.category} onChange={(e) => setRow(i, { category: e.target.value })}>
                          {CATS.map((c) => <option key={c} value={c}>{c}</option>)}
                        </select>
                      </td>
                      <td className="imp-c-toggle">
                        <button
                          type="button"
                          className="imp-c-toggle-btn"
                          aria-expanded={open}
                          aria-label={`核对「${r.name || '未命名项目'}」`}
                          onClick={() => setOpenRows((p) => ({ ...p, [i]: !p[i] }))}
                        >
                          {open ? '收起' : '核对'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="imp-report-bar" style={{ marginTop: 12 }}>
            <label htmlFor="impReport">归到</label>
            <select id="impReport" value={reportId} onChange={(e) => setReportId(e.target.value)}>
              <option value="">（不关联报告）</option>
              <option value="__new">＋ 新建一份报告</option>
              {reportEntries.map((entry) => (
                <option key={entry.id} value={entry.id}>{entry.label}</option>
              ))}
            </select>
            {selectedReportEntry && (
              <div className="hint" role="status" style={{ flexBasis: '100%', color: 'var(--ink-2)' }}>
                已选报告：{selectedReportEntry.label}
              </div>
            )}
            {reportId === '__new' && (
              <div className="imp-new" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flexBasis: '100%', marginTop: 8 }}>
                <input type="date" value={newRep.date} onChange={(e) => setNewRep((n) => ({ ...n, date: e.target.value }))} />
                <input maxLength={60} placeholder="报告名称 *" value={newRep.title} onChange={(e) => setNewRep((n) => ({ ...n, title: e.target.value }))} />
                <input list="impNewPanels" maxLength={20} placeholder="项目组套（生化）" value={newRep.panel} onChange={(e) => setNewRep((n) => ({ ...n, panel: e.target.value }))} />
                <datalist id="impNewPanels">{PANELS.map((p) => <option key={p} value={p} />)}</datalist>
                <input list="impNewSpecs" maxLength={20} placeholder="检验样本（血清）" value={newRep.specimen} onChange={(e) => setNewRep((n) => ({ ...n, specimen: e.target.value }))} />
                <datalist id="impNewSpecs">{SPECIMENS.map((s) => <option key={s} value={s} />)}</datalist>
                <input maxLength={60} placeholder="医院" value={newRep.hospital} onChange={(e) => setNewRep((n) => ({ ...n, hospital: e.target.value }))} />
              </div>
            )}
            <span className="hint" style={{ flexBasis: '100%' }}>
              {batchConflict.any && reportId
                ? `来源不一致：${batchConflictDetail}；不能挂到同一份报告，请改为「（不关联报告）」或返回修改。`
                : reportId === '__new' && (meta.specimen || meta.apply)
                  ? `已按报告表头预填：${[meta.apply, meta.specimen].filter(Boolean).join(' · ')}，可改；将新建报告并保存到成员「${currentMemberName}」${originalImgs.length ? `，全部 ${originalImgs.length} 张原件一并保存` : ''}`
                  : reportId === '__new'
                    ? `将新建一份报告并保存到成员「${currentMemberName}」${originalImgs.length ? `，全部 ${originalImgs.length} 张照片原件一并保存（不覆盖已有报告）` : ''}`
                    : selectedReportEntry
                      ? `这批结果将挂到所选报告并保存到成员「${currentMemberName}」：${selectedReportEntry.label}${originalImgs.length ? `；所选报告原件不改动，本次 ${originalImgs.length} 张照片不保存，需要保存原件请改选「＋ 新建一份报告」` : ''}`
                      : originalImgs.length
                        ? `选「＋ 新建一份报告」会把全部 ${originalImgs.length} 张照片一并存成原件`
                        : reports.length ? '未关联报告：这批结果会单独保存（逐条新增），不挂到任何报告' : '还没有报告原件，可以选「＋ 新建一份报告」'}
            </span>
            <p className="hint">同一报告重导会跳过完全匹配的结果，保留同批复测次数。未关联报告的结果会逐条新增。</p>
          </div>

          {skipped.length > 0 && (
            <details className="imp-skip" style={{ marginTop: 10 }}>
              <summary>跳过 {skipped.length} 行，查看原因</summary>
              <ul>
                {skipped.slice(0, 40).map((s, i) => (
                  <li key={i}><code>{s.line}</code><span>{s.why}</span></li>
                ))}
              </ul>
            </details>
          )}

          {previewDiff && (previewDiff.duplicates.length > 0 || previewDiff.conflicts.length > 0 || reportId) && (
            <div className="notice notice--info" role="status" style={{ marginTop: 10 }}>
              <div style={{ width: '100%' }}>
                <p style={{ margin: 0 }}>
                  <b>导入前预检：</b>
                  新增 {previewDiff.added.length} 条 · 重复 {previewDiff.duplicates.length} 条 · 冲突 {previewDiff.conflicts.length} 条
                  {previewDiff.conflicts.length > 0 && conflictStrategy === 'update_conflicts' ? `（将更新 ${previewDiff.conflicts.length} 条）` : ''}
                </p>
                {previewDiff.conflicts.length > 0 && (
                  <div style={{ marginTop: 6 }}>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                      冲突处理方式：
                      <select
                        value={conflictStrategy}
                        onChange={(e) => setConflictStrategy(e.target.value as ConflictStrategy)}
                      >
                        <option value="skip_conflicts">跳过冲突项（保留原记录）</option>
                        <option value="update_conflicts">更新覆盖原记录</option>
                        <option value="keep_both">均保留（追加新记录）</option>
                      </select>
                    </label>
                    <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12 }}>
                      {previewDiff.conflicts.slice(0, 8).map((c, idx) => (
                        <li key={idx}><b>{c.incoming.name}</b>（{c.incoming.date}）：{c.reason}</li>
                      ))}
                      {previewDiff.conflicts.length > 8 && <li>……其余 {previewDiff.conflicts.length - 8} 项冲突</li>}
                    </ul>
                  </div>
                )}
              </div>
            </div>
          )}

          <p className="hint" style={{ marginTop: 10 }}>只有点击下方「写入」按钮才会通过单一事务保存到档案；写入后支持一键撤销本次导入。</p>
          <div className="form-actions">
            <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void commit()}>
              {busy ? '写入中…' : `写入 ${picked.length} 条`}
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => setRows(null)}>返回修改</button>
          </div>
        </>
      )}
        </>
      )}
    </>
  );
}
