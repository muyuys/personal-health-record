// 多模式检验导入：复刻老版 js/app.modal.js 的 openImport / importPreviewHTML / commitImport。
//
// 三种来源（老版另有「JSON 备份」「设备数据」，前者已有整包导入、后者需设备 CSV 解析器，本轮不做）：
//   粘贴文本 —— 固定走 LabParse.text()（内部对逗号分隔行有兜底）
//   CSV 文件 —— 走 LabParse.csv()，失败回落 text()；不要用 auto() 分流
//   图片识别 —— 只负责把图变成文字行，文字进同一个 text() 预览表，由人确认
//
// 不可违反的口径：
//   - 只做转写不做推断：识别不到就留空 + 标 problems，低置信度默认不勾选。
//   - 报告没印单位 → 写入时记「—」，不编造单位。
import { useMemo, useRef, useState } from 'react';
import { Icon } from '../../components/icons';
import { useModal } from '../../components/Modal';
import { useArchiveIdentity } from '../../components/ArchiveIdentity';
import { useStore } from '../../store/useStore';
import { api, nextSnapshotVersion } from '../../api/client';
import { getCapabilities } from '../../api/runtime';
import { shrinkImage, IMAGE_PRESETS } from '../../lib/image';
import { reportLabelMap, sortReportsForPicker } from '../../lib/reportLabel';
import type { Report } from '../../api/types';
import { importedLab, mergeReportLabs } from './labImport';
import { useReportModal } from '../reports/ReportModal';

const CATS = ['血常规', '肝功能', '肾功能', '其他'];
const PANELS = ['生化', '血常规', '尿常规', '肝功能', '肾功能', '血脂', '影像'];
const SPECIMENS = ['血清', '全血', '尿液', '粪便'];
const todayISO = () => new Date().toISOString().slice(0, 10);
const uid = () => 'lab' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

type Mode = 'text' | 'csv' | 'image';

/** 预览表里的一行（LabParse 的 record + 勾选状态）。 */
interface Row {
  date: string; category: string; name: string;
  value: number | null; qualitative: string; unit: string;
  low: number | null; high: number | null; flag: string; cmp: string;
  conf: string; problems: string[]; raw: string; no: number;
  note?: string;
  observedAt?: string;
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

export function useImportModal() {
  const { openModal, closeModal } = useModal();
  return (args: { mode?: Mode; onDone?: () => void } = {}) => {
    openModal(<ImportModalBody mode={args.mode || 'text'} onDone={args.onDone} close={closeModal} />, 'wide import-modal');
  };
}

function ImportModalBody({ mode: initMode, onDone, close }: { mode: Mode; onDone?: () => void; close: () => void }) {
  const { data, reload } = useStore();
  const { toast } = useModal();
  const reportModal = useReportModal();
  const reports = data?.reports ?? [];
  const labs = data?.labs ?? [];

  const [mode, setMode] = useState<Mode>(initMode);
  const [raw, setRaw] = useState('');
  const [date, setDate] = useState(todayISO());
  const [source, setSource] = useState('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [openRows, setOpenRows] = useState<Record<number, boolean>>({}); // 窄屏卡片里展开核对的额外字段
  const [skipped, setSkipped] = useState<{ line: string; why: string; no: number }[]>([]);
  const [meta, setMeta] = useState<{ specimen?: string; apply?: string }>({});
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrFiles, setOcrFiles] = useState<string[]>([]); // 图片识别来的 dataURL，新建报告时一并存成原件
  // 归到：''=不关联；'__new'=新建一份报告；其它=已有报告 id
  const [reportId, setReportId] = useState('');
  const [newRep, setNewRep] = useState({ date: todayISO(), title: '', panel: '', specimen: '', hospital: '' });
  const [saved, setSaved] = useState<{
    memberName: string;
    report: Report | null;
    reportLabel: string;
    message: string;
  } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const newReportId = useRef('');
  const batchId = useRef('');

  const currentMemberName = useArchiveIdentity().label;

  const reportEntryById = useMemo(
    () => reportLabelMap(sortReportsForPicker(reports), labs),
    [reports, labs],
  );
  const reportEntries = useMemo(() => Array.from(reportEntryById.values()), [reportEntryById]);
  const selectedReportEntry = reportId && reportId !== '__new' ? reportEntryById.get(reportId) || null : null;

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

  const onPickImages = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fs = Array.from(e.target.files || []);
    if (fileRef.current) fileRef.current.value = '';
    if (!fs.length) return;
    setOcrBusy(true);
    setErr(null);
    try {
      const urls = await Promise.all(fs.map(readImportImage));
      setOcrFiles((p) => [...p, ...urls]);
      // 识别只负责把图变成文字；文字进同一个 text() 预览表由人确认
      const texts: string[] = [];
      for (const u of urls) {
        const r = await api.ai.parse(u);
        const lines = (r?.lines || []).map((x: any) => (typeof x === 'string' ? x : x.text)).filter(Boolean);
        texts.push(lines.join('\n'));
      }
      const joined = texts.join('\n');
      setRaw((p) => (p ? p + '\n' + joined : joined));
      if (!joined.trim()) setErr('没有识别出文字，换一张更清晰的报告照片试试');
    } catch (e: any) {
      setErr('识别失败：' + (e?.message || '未知错误'));
    } finally {
      setOcrBusy(false);
    }
  };

  const picked = (rows || []).filter((r) => r.include);
  const need = (rows || []).filter((r) => r.conf !== 'high').length;
  const setRow = (i: number, patch: Partial<Row>) =>
    setRows((prev) => (prev ? prev.map((r, j) => (j === i ? { ...r, ...patch, observedAt: patch.date ?? r.observedAt } : r)) : prev));

  const commit = async () => {
    if (!data || busy) return;
    if (!picked.length) { setErr('还没有勾选任何记录'); return; }
    if (reportId === '__new' && !newRep.title.trim()) { setErr('新报告还没填名称'); return; }
    if (reportId && reportId !== '__new' && !reports.some((report) => report.id === reportId)) {
      setErr('所选报告已移除，请重新选择。');
      return;
    }

    const rid = reportId === '__new' ? (newReportId.current ||= uid().replace(/^lab/, 'rep')) : reportId;
    const batch = (batchId.current ||= uid().replace(/^lab/, 'batch'));
    const incoming = picked.flatMap(({ include: _include, conf: _conf, problems: _problems, raw: _raw, no: _no, ...row }) => {
      const lab = importedLab({ ...row, batchId: batch }, uid(), rid, source);
      return lab ? [lab] : [];
    });
    if (!incoming.length) { setErr('没有可写入的记录，请检查日期和结果。'); return; }
    const merged = mergeReportLabs(labs, incoming);
    setBusy(true);
    setErr(null);
    try {
      let version = data.snapshotVersion;
      let savedReport: Report | null = reportId && reportId !== '__new'
        ? reports.find((report) => report.id === reportId) || null
        : null;
      if (reportId === '__new' && !reports.some((report) => report.id === rid)) {
        const rec: Report = {
          id: rid, date: newRep.date, title: newRep.title.trim(), panel: newRep.panel.trim(),
          specimen: newRep.specimen.trim(), hospital: newRep.hospital.trim(), note: '',
          file: ocrFiles[0] || '', createdAt: Date.now(),
        };
        savedReport = rec;
        version = nextSnapshotVersion(version, await api.putTable('reports', [...reports, rec], version));
      } else if (reportId === '__new') {
        savedReport = reports.find((report) => report.id === rid) || {
          id: rid, date: newRep.date, title: newRep.title.trim(), panel: newRep.panel.trim(),
          specimen: newRep.specimen.trim(), hospital: newRep.hospital.trim(), note: '',
          file: ocrFiles[0] || '', createdAt: Date.now(),
        };
      }
      if (merged.added) await api.putTable('labs', merged.rows, version);
      await reload();

      const nextReports: Report[] = reportId === '__new' && savedReport && !reports.some((report) => report.id === savedReport!.id)
        ? [...reports, savedReport!]
        : reports;
      const nextLabs = merged.rows;
      const labelMap = reportLabelMap(sortReportsForPicker(nextReports), nextLabs);
      const reportLabel = savedReport ? (labelMap.get(savedReport.id)?.label || '') : '';
      const countsMessage = `新增 ${merged.added} 条，跳过同报告重复 ${merged.skipped} 条，跳过无效 ${picked.length - incoming.length} 条`;
      const feedback = `已写入成员「${currentMemberName}」：${countsMessage}；${
        savedReport ? `关联报告：${reportLabel}` : '未关联报告（结果单独保存）'
      }`;
      toast(feedback);
      setSaved({ memberName: currentMemberName, report: savedReport, reportLabel, message: countsMessage });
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
        <button className="modal-close" type="button" aria-label="关闭" onClick={close}><Icon name="close" /></button>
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
            <button className="btn btn-secondary" type="button" onClick={close}>{saved.report ? '关闭' : '完成'}</button>
          </div>
        </>
      ) : (
        <>
      <div className="chip-tabs">
        {([['text', '粘贴文本'], ['image', '图片识别'], ['csv', 'CSV 文件']] as const).map(([k, label]) => (
          <button
            key={k}
            type="button"
            className={'chip-tab' + (mode === k ? ' is-on' : '')}
            aria-pressed={mode === k}
            onClick={() => { setMode(k); setRows(null); setErr(null); }}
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
              <p>手机拍的检验单、体检报告都行，可一次选多张。图片会发送到配置的多模态模型，解析后请核对再保存。</p>
              <label className="btn btn-ghost">
                {ocrBusy ? '识别中…' : '选择图片'}
                <input ref={fileRef} type="file" accept="image/*" multiple hidden disabled={ocrBusy} onChange={(e) => void onPickImages(e)} />
              </label>
              {ocrFiles.length > 0 && <p className="hint">已选 {ocrFiles.length} 张</p>}
              </>}
            </div>
          )}

          {mode !== 'csv' && raw.trim() !== '' && mode === 'image' && (
            <div className="field" style={{ marginTop: 16 }}>
              <label>识别到的文字（认错的字可以直接改）</label>
              <textarea className="imp-text" value={raw} onChange={(e) => setRaw(e.target.value)} style={{ minHeight: 140 }} />
            </div>
          )}

          <div className="form-grid" style={{ marginTop: 12 }}>
            <label className="field"><span>默认日期</span><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
            <label className="field"><span>报告来源</span><input maxLength={60} value={source} placeholder="如 市一院体检中心" onChange={(e) => setSource(e.target.value)} /></label>
          </div>
          <p className="hint" style={{ marginTop: 10 }}>正文里带日期时以正文为准。识别不到的行不会写入，下一步可以逐条查看跳过原因。</p>
          <div className="form-actions">
            {mode !== 'csv' && (
              <button className="btn btn-primary" type="button" onClick={() => parse(raw, false)}>解析预览</button>
            )}
            <button className="btn btn-secondary" type="button" onClick={close}>取消</button>
          </div>
        </>
      ) : (
        <>
          <div className="notice notice--info" role="status" style={{ margin: '12px 0' }}>
            <div>
              <p style={{ margin: 0 }}>当前成员：<b>{currentMemberName}</b>（这批结果将保存到该成员档案）</p>
            </div>
          </div>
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
                        <span className="imp-c-source">来源：{source.trim() || '未填写'}</span>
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
              {reportId === '__new' && (meta.specimen || meta.apply)
                ? `已按报告表头预填：${[meta.apply, meta.specimen].filter(Boolean).join(' · ')}，可改；将新建报告并保存到成员「${currentMemberName}」`
                : reportId === '__new'
                  ? `将新建一份报告并保存到成员「${currentMemberName}」${ocrFiles.length ? '，刚才的照片一并存成原件' : ''}`
                  : selectedReportEntry
                    ? `这批结果将挂到所选报告并保存到成员「${currentMemberName}」：${selectedReportEntry.label}`
                    : ocrFiles.length
                      ? '选「＋ 新建一份报告」会把刚才的照片一并存成原件'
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
