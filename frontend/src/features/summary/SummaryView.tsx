// 就诊摘要：复刻旧前端 js/app.views.profile.js renderSummary / summaryDocHTML。
// 把一次就诊（或某段时间）的就诊、检验、用药、待办汇成一页，可打印/导出 PDF。
// Task 040：在同一份摘要上增强「就诊前准备」：近期检查/症状/不良反应/过敏/报告来源/待问问题，
// 勾选展示项目、编辑提问后预览打印；只整理已记录内容，不诊断、不自动外传。
// 支持 #/summary?visit=id 直达，预选某次就诊。
import { useEffect, useMemo, useRef, useState } from 'react';
import { useHead } from '../../components/head';
import { Icon } from '../../components/icons';
import { ArchiveIdentity, useArchiveIdentity } from '../../components/ArchiveIdentity';
import { useStore } from '../../store/useStore';
import { todayISO } from '../../lib/todos';
import type { Lab, Medication } from '../../api/types';
import {
  buildPrep,
  DEFAULT_RECENT_DAYS,
  resolveRecentWindow,
  type PrepData,
  type PrepScope,
  type PrepSummary,
  type SuggestedQuestion,
} from './prep';

const num = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? '—' : String(Number(Number(v).toPrecision(10))));
function labValueText(r: Lab) { return r.value !== null && Number.isFinite(r.value as number) ? num(r.value) : (r.qualitative || ''); }
function isAbnormal(r: Lab) {
  if (r.flag === 'H' || r.flag === 'L') return true;
  if (typeof r.value !== 'number' || !Number.isFinite(r.value)) return false;
  return (r.low !== null && r.value < (r.low as number)) || (r.high !== null && r.value > (r.high as number));
}
const fmtRef = (r: Lab) => (r.low === null && r.high === null ? '未记录' : `${r.low === null ? '—' : num(r.low)} – ${r.high === null ? '—' : num(r.high)}`);
const MED_STATUS_LABEL: Record<string, string> = { active: '在服', stopped: '已停', historical: '历史处方', unknown: '待确认' };
const medStatusLabel = (s: string) => MED_STATUS_LABEL[s] || s;
const SYMPTOM_SEV_LABEL: Record<string, string> = { mild: '轻', moderate: '中', severe: '重' };
const symptomSeverityLabel = (s: string) => SYMPTOM_SEV_LABEL[s] || s || '—';
const ALLERGY_SEV_LABEL: Record<string, string> = { critical: '危急（曾致严重反应）', high: '较重', mild: '较轻' };
const allergySeverityLabel = (s: string) => ALLERGY_SEV_LABEL[s] || s || '—';
function fmtWhen(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

type SectionKey = 'visit' | 'labs' | 'currentMeds' | 'historyMeds' | 'symptoms' | 'reactions' | 'todos' | 'allergies' | 'reports' | 'questions';
const SECTION_OPTIONS: [SectionKey, string][] = [
  ['visit', '就诊信息'],
  ['labs', '检验结果（标记异常）'],
  ['currentMeds', '当前用药'],
  ['historyMeds', '历史用药'],
  ['symptoms', '近期症状'],
  ['reactions', '不良反应'],
  ['todos', '待复诊 / 待办'],
  ['allergies', '过敏'],
  ['reports', '相关报告来源'],
  ['questions', '待问医生问题'],
];
const DEFAULT_SECTIONS: Record<SectionKey, boolean> = {
  visit: true, labs: true, currentMeds: true, historyMeds: true, symptoms: true,
  reactions: true, todos: true, allergies: true, reports: true, questions: true,
};
const RECENT_DAY_OPTIONS: [number, string][] = [
  [14, '近 14 天'],
  [30, '近 30 天'],
  [90, '近 90 天'],
  [180, '近 180 天'],
  [365, '近 1 年'],
];

type QuestionDraft = SuggestedQuestion & { checked: boolean };

export function SummaryView({ go, presetVisit }: { go: (to: string) => void; presetVisit?: string }) {
  const { data } = useStore();
  const { setHead } = useHead();
  const identity = useArchiveIdentity();
  const memberLabel = identity.label;
  const visits = data?.visits ?? [];
  const ov = (data?.profileOverrides ?? {}) as Record<string, string>;

  const [visitId, setVisitId] = useState(presetVisit || '');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [recentDays, setRecentDays] = useState(DEFAULT_RECENT_DAYS);
  const [visible, setVisible] = useState<Record<SectionKey, boolean>>(() => ({ ...DEFAULT_SECTIONS }));
  // 手写问题与对自动建议的编辑分开保存；重新生成或修改条件时不清空手写问题
  const [questionEdits, setQuestionEdits] = useState<Record<string, { text?: string; checked?: boolean; removed?: boolean }>>({});
  const [customQuestions, setCustomQuestions] = useState<QuestionDraft[]>([]);
  // 只有点了「生成摘要」或带 ?visit= 预选时才出文档
  const initialScope: PrepScope = presetVisit && visits.some((v) => v.id === presetVisit)
    ? { mode: 'visit', visit: visits.find((v) => v.id === presetVisit)! }
    : { mode: 'none' };
  const [scope, setScope] = useState<PrepScope>(initialScope);
  const [builtDays, setBuiltDays] = useState(DEFAULT_RECENT_DAYS);
  const keyOf = (v: string, f: string, t: string, d: number) => `${v}|${f}|${t}|${d}`;
  const [builtKey, setBuiltKey] = useState(() => (initialScope.mode !== 'none' ? keyOf(presetVisit || '', '', '', DEFAULT_RECENT_DAYS) : ''));
  const [printNotice, setPrintNotice] = useState('');
  const presetResolvedRef = useRef(!presetVisit || !!data);

  // 带 ?visit= 直达时，若首次渲染档案尚未返回，等当前成员数据到位后再解析；
  // 只认当前成员数据里的就诊，找不到不猜测、不套用，避免跨成员泄露。
  useEffect(() => {
    if (presetResolvedRef.current || !presetVisit || !data) return;
    presetResolvedRef.current = true;
    const v = (data.visits || []).find((x) => x.id === presetVisit);
    if (!v) return;
    setVisitId(v.id);
    setScope({ mode: 'visit', visit: v });
    setBuiltDays(recentDays);
    setBuiltKey(keyOf(v.id, from, to, recentDays));
    setPrintNotice('');
  }, [data, presetVisit]);

  const prep = useMemo(() => {
    let scoped = scope;
    if (scope.mode === 'visit') {
      const cur = (data?.visits ?? []).find((x) => x.id === scope.visit.id);
      scoped = cur ? { mode: 'visit', visit: cur } : { mode: 'none' };
    }
    return buildPrep(data as unknown as PrepData, scoped, builtDays, todayISO());
  }, [data, scope, builtDays]);

  const currentKey = keyOf(visitId, from, to, recentDays);
  const stale = scope.mode !== 'none' && !!prep && builtKey !== currentKey;
  const canPrint = scope.mode !== 'none' && !!prep && !stale;
  const blockReason = stale
    ? '预览已过期：日期、就诊或近期时段已更改，请重新点「生成摘要」后再打印 / 导出 PDF。'
    : '请先生成摘要，再打印 / 导出 PDF。';
  const canPrintRef = useRef(false);
  const blockReasonRef = useRef('');
  canPrintRef.current = canPrint;
  blockReasonRef.current = blockReason;

  const printSummary = () => {
    if (!canPrintRef.current) {
      setPrintNotice(blockReasonRef.current);
      return;
    }
    setPrintNotice('');
    window.print();
  };

  useEffect(() => {
    setHead({
      eyebrow: `当前成员 · ${memberLabel}`,
      title: '就诊摘要与就诊前准备',
      sub: '整理近期检查、当前与历史用药、症状、不良反应、过敏与待问医生问题，勾选后预览打印或导出 PDF',
      actions: (
        <button className="btn btn-primary" type="button" disabled={!canPrint} title={canPrint ? '打印或另存为 PDF' : blockReason} onClick={printSummary}><Icon name="download" />打印 / 导出 PDF</button>
      ),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberLabel, canPrint]);

  // 所有打印入口共用状态检查：条件变化后禁止打印，Ctrl/Cmd+P 同样拦截，避免打印过期内容
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== 'p') return;
      if (canPrintRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      setPrintNotice(blockReasonRef.current);
    };
    const onBeforePrint = () => {
      if (canPrintRef.current) return;
      const doc = document.getElementById('summaryDoc');
      if (doc) doc.style.display = 'none';
    };
    const onAfterPrint = () => {
      const doc = document.getElementById('summaryDoc');
      if (doc && doc.style.display === 'none') doc.style.display = '';
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
    };
  }, []);

  const visitsSorted = () => visits.slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''));

  const genScope = (): PrepScope => {
    const v = visitId ? visits.find((x) => x.id === visitId) : null;
    if (v) return { mode: 'visit', visit: v };
    if (from || to) return { mode: 'range', from, to };
    const win = resolveRecentWindow(todayISO(), recentDays);
    return { mode: 'range', from: win.from, to: win.to };
  };

  const suggested = prep?.suggestedQuestions ?? [];
  const questionList: QuestionDraft[] = [
    ...suggested.flatMap((q) => {
      const edit = questionEdits[q.id];
      if (edit?.removed) return [];
      return [{ ...q, checked: edit?.checked ?? true, text: edit?.text ?? q.text }];
    }),
    ...customQuestions,
  ];
  const updateQuestion = (id: string, patch: Partial<QuestionDraft>) => {
    if (customQuestions.some((q) => q.id === id)) {
      setCustomQuestions((list) => list.map((q) => (q.id === id ? { ...q, ...patch } : q)));
      return;
    }
    setQuestionEdits((edits) => ({
      ...edits,
      [id]: {
        ...edits[id],
        ...(patch.checked !== undefined ? { checked: patch.checked } : {}),
        ...(patch.text !== undefined ? { text: patch.text } : {}),
      },
    }));
  };
  const addQuestion = () => {
    setCustomQuestions((list) => [
      ...list,
      { id: 'q-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text: '', source: '自己补充', checked: true },
    ]);
  };
  const removeQuestion = (id: string) => {
    if (customQuestions.some((q) => q.id === id)) {
      setCustomQuestions((list) => list.filter((q) => q.id !== id));
      return;
    }
    setQuestionEdits((edits) => ({ ...edits, [id]: { ...edits[id], removed: true } }));
  };

  const renderDoc = (p: PrepSummary) => {
    const name = ov['姓名／称呼'] || '【待填】';
    const birth = ov['出生日期'] || '【待填】';
    const gen = fmtWhen(new Date());
    const v0 = p.visits[0];
    const dateLabel = p.mode === 'visit' ? `${v0?.date || ''}　${v0?.visitType || ''}` : `${p.windowFrom || '最早'} 至 ${p.windowTo || '至今'}`;
    const windowText = p.mode === 'visit' ? `${p.windowFrom} 至 ${p.windowTo}` : `${p.windowFrom || '最早'} 至 ${p.windowTo || '至今'}`;
    const ls = p.labs;
    const abn = p.abnormalLabs;
    const linkedReportsText = p.reports.filter((r) => r.linked).map((r) => r.title).join('、')
      || (p.linkedReportIds.length ? '关联报告已不在报告列表' : '—');
    const shownQuestions = questionList.filter((q) => q.checked && q.text.trim());
    const medTable = (ms: Medication[], withPeriod: boolean) => (
      <table className="data sum-table">
        <thead><tr><th>药品</th><th>剂量</th><th>频次</th><th>用法</th><th>状态</th>{withPeriod ? <th>起止</th> : null}<th>用途</th></tr></thead>
        <tbody>{ms.map((m) => {
          const conflict = p.medConflicts[m.id];
          return (
            <tr key={m.id}>
              <td>{m.name}</td><td>{m.dose || '—'}</td><td>{m.frequency || '—'}</td><td>{m.route || '—'}</td>
              <td>{conflict ? <><span className="fl up">待核实</span><div className="hint">{conflict}</div></> : medStatusLabel(m.status)}</td>
              {withPeriod ? <td>{m.startDate || m.endDate ? `${m.startDate || '—'} 至 ${m.endDate || '—'}` : '—'}</td> : null}
              <td>{m.purpose || '—'}</td>
            </tr>
          );
        })}</tbody>
      </table>
    );

    return (
      <section className="card sum-doc" id="summaryDoc">
        <div className="sum-head">
          <div><h2>就诊摘要 <span className="chip chip-sm green" style={{ verticalAlign: 'middle' }}>就诊前准备</span></h2><p className="sum-sub">{dateLabel}{p.mode === 'visit' ? `　·　近期时段 ${windowText}` : ''}</p></div>
          <div className="sum-meta">当前成员：{memberLabel}<br />姓名：{name}　出生：{birth}<br />生成：{gen}</div>
        </div>

        {visible.visit && (
          <>
            <h3 className="sum-h">一、就诊信息</h3>
            {p.visits.length ? p.visits.map((v) => (
              <table className="data sum-table" key={v.id}><tbody>
                <tr><th>就诊日期</th><td>{v.date}{v.visitType ? `　·　${v.visitType}` : ''}</td><th>医院／科室</th><td>{v.hospital || '—'}{v.department ? `　·　${v.department}` : ''}</td></tr>
                <tr><th>接诊医生</th><td>{v.doctor || '—'}</td><th>关联报告</th><td>{linkedReportsText}</td></tr>
                <tr><th>主诉</th><td colSpan={3}>{v.chief || '待填'}</td></tr>
                <tr><th>诊断</th><td colSpan={3}>{v.diagnosis || '待填'}</td></tr>
                <tr><th>小结</th><td colSpan={3}>{v.summary || '待填'}</td></tr>
                {v.note ? <tr><th>备注</th><td colSpan={3}>{v.note}</td></tr> : null}
              </tbody></table>
            )) : <p className="hint">本时间段未登记就诊记录（就诊信息为待填）。</p>}
          </>
        )}

        {visible.labs && (
          <>
            <h3 className="sum-h">二、检验结果{abn.length ? `（异常 ${abn.length} 项）` : ''}</h3>
            <p className="hint" style={{ margin: '0 0 6px' }}>
              {p.mode === 'visit'
                ? `含本次关联报告检验及近 ${p.recentDays} 天（${windowText}）内已记录的检查。`
                : `所选日期范围（${windowText}）内已记录的检查。`}
            </p>
            {ls.length ? (
              <>
                <table className="data sum-table">
                  <thead><tr><th style={{ width: 88 }}>日期</th><th>项目</th><th style={{ textAlign: 'right' }}>结果</th><th style={{ width: 110 }}>参考范围</th><th style={{ width: 70 }}>提示</th></tr></thead>
                  <tbody>
                    {ls.map((r) => {
                      let flag;
                      if (isAbnormal(r)) flag = <span className="fl up">↑ 异常</span>;
                      else if (r.flag === 'N') flag = <span className="fl ok">正常</span>;
                      else if (typeof r.value === 'number' && Number.isFinite(r.value) && (r.low != null || r.high != null)) flag = <span className="fl ok">在区间</span>;
                      else flag = <span className="fl na">—</span>;
                      return (
                        <tr className={isAbnormal(r) ? 'sum-abn' : ''} key={r.id}>
                          <td>{r.date}</td>
                          <td>{r.name}{r.category ? <span className="cat-tag">{r.category}</span> : null}</td>
                          <td style={{ textAlign: 'right' }}>{labValueText(r)}{r.unit ? ' ' + r.unit : ''}</td>
                          <td>{fmtRef(r)}</td>
                          <td>{flag}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <p className="hint">共 {ls.length} 项，异常 {abn.length} 项（已置顶并标红）。</p>
              </>
            ) : <p className="hint">未关联检验结果（待填 / 未记录）。</p>}
          </>
        )}

        {(visible.currentMeds || visible.historyMeds) && (
          <>
            <h3 className="sum-h">三、用药</h3>
            {visible.currentMeds && (
              <>
                <p className="sum-sub" style={{ margin: '4px 0 6px' }}>当前用药（在服，共 {p.currentMeds.length} 项）</p>
                {p.currentMeds.length ? medTable(p.currentMeds, false) : <p className="hint">当前没有记录为「在服」的用药（未记录 / 待确认）。</p>}
                {Object.keys(p.medConflicts).length ? (
                  <p className="hint">另有 {Object.keys(p.medConflicts).length} 项记录状态为在服但起止日期矛盾，已移入下方并标为「待核实」，未计入当前用药。</p>
                ) : null}
              </>
            )}
            {visible.historyMeds && (
              <>
                <p className="sum-sub" style={{ margin: '12px 0 6px' }}>历史 / 非在服用药（已停 · 待确认 · 待核实，共 {p.historyMeds.length} 项）</p>
                {p.historyMeds.length ? medTable(p.historyMeds, true) : <p className="hint">所选范围 / 时段未记录历史用药。</p>}
              </>
            )}
          </>
        )}

        {visible.todos && (
          <>
            <h3 className="sum-h">四、待复诊 / 待办</h3>
            {p.todos.length
              ? <ul className="sum-todos">{p.todos.map((t) => <li key={t.id}>{t.flag ? <span style={{ color: 'var(--warn)' }}>重点</span> : null}{t.flag ? '　' : ''}{t.text}{t.dueDate ? `（${t.dueDate}）` : ''}{t.groupName ? `　·　${t.groupName}` : ''}</li>)}</ul>
              : <p className="hint">无待复诊 / 待办记录。</p>}
          </>
        )}

        {visible.symptoms && (
          <>
            <h3 className="sum-h">五、近期症状</h3>
            {p.symptoms.length ? (
              <table className="data sum-table">
                <thead><tr><th style={{ width: 88 }}>日期</th><th>部位 / 主题</th><th style={{ width: 56 }}>程度</th><th>诱因</th><th>备注</th></tr></thead>
                <tbody>
                  {p.symptoms.map((s) => (
                    <tr key={s.id}>
                      <td>{s.date || '—'}</td>
                      <td>{s.part || '—'}</td>
                      <td>{symptomSeverityLabel(s.severity)}</td>
                      <td>{s.trigger || '—'}</td>
                      <td>{s.note || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <p className="hint">{p.mode === 'visit' ? `近 ${p.recentDays} 天（${windowText}）` : windowText}未记录症状。</p>}
          </>
        )}

        {visible.reactions && (
          <>
            <h3 className="sum-h">六、不良反应</h3>
            {p.reactions.length ? (
              <table className="data sum-table">
                <thead><tr><th style={{ width: 88 }}>日期</th><th>药品</th><th>剂量</th><th>反应 / 备注</th></tr></thead>
                <tbody>
                  {p.reactions.map((r) => (
                    <tr key={r.id}>
                      <td>{r.date || '—'}</td>
                      <td>{r.medName}</td>
                      <td>{r.dose || '—'}</td>
                      <td>{r.note || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <p className="hint">所选范围内未记录用药不良反应（来自用药事件的 reaction 记录；未记录不代表没有）。</p>}
          </>
        )}

        {visible.allergies && (
          <>
            <h3 className="sum-h">七、过敏</h3>
            {p.allergies.length ? (
              <table className="data sum-table">
                <thead><tr><th>过敏原</th><th>类别</th><th>程度</th><th>反应</th><th>备注</th></tr></thead>
                <tbody>
                  {p.allergies.map((a) => (
                    <tr key={a.id}>
                      <td><b>{a.name || '—'}</b></td>
                      <td>{a.category || '—'}</td>
                      <td>{allergySeverityLabel(a.severity)}</td>
                      <td>{a.reaction || '—'}</td>
                      <td>{a.note || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <p className="hint">未记录过敏史；未记录不等于没有过敏，请据实补充。</p>}
          </>
        )}

        {visible.reports && (
          <>
            <h3 className="sum-h">八、相关报告来源</h3>
            {p.reports.length ? (
              <table className="data sum-table">
                <thead><tr><th style={{ width: 88 }}>日期</th><th>报告</th><th>医院 / 样本</th><th style={{ width: 70 }}>结果数</th><th style={{ width: 120 }}>来源关系</th></tr></thead>
                <tbody>
                  {p.reports.map((r) => (
                    <tr key={r.id}>
                      <td>{r.date}</td>
                      <td>{r.title}</td>
                      <td>{[r.hospital, r.specimen].filter((x) => x && x !== '医院未填' && x !== '样本未填').join(' · ') || '—'}</td>
                      <td>{r.resultCount} 项</td>
                      <td>{r.relation}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <p className="hint">未关联报告，所选范围内也没有带报告来源的检验记录。</p>}
          </>
        )}

        {visible.questions && (
          <>
            <h3 className="sum-h">九、待问医生问题</h3>
            {shownQuestions.length ? (
              <>
                <ol className="sum-todos">{shownQuestions.map((q) => <li key={q.id}>{q.text.trim()}</li>)}</ol>
                <p className="hint">以上问题由已记录内容整理或本人补充，仅用于就诊沟通，不代表诊断。</p>
              </>
            ) : <p className="hint">暂无已勾选或填写的待问问题。</p>}
          </>
        )}

        <p className="sum-foot">本摘要由「个人健康档案」依已记录内容自动汇总，未记录项不代表不存在；请以原始检验报告与医生意见为准。本页不生成诊断，所有内容仅在当前设备整理和打印，不会自动外传或上传。</p>
      </section>
    );
  };

  const prepWindowHint = prep
    ? prep.mode === 'visit'
      ? `本次整理：本次关联报告 + 近 ${prep.recentDays} 天（${prep.windowFrom} 至 ${prep.windowTo}，以就诊日/今天为终点）。`
      : `本次整理：按日期区间（${prep.windowFrom || '最早'} 至 ${prep.windowTo || '至今'}，含首尾）。`
    : '';

  return (
    <div className="stack">
      <section className="card no-print">
        <div className="card-head"><h2>选择摘要范围</h2><span className="hint"><ArchiveIdentity prefix="当前成员" /></span></div>
        <div className="summary-controls">
          <label className="sum-ctl">按就诊
            <select id="smVisit" value={visitId} onChange={(e) => { presetResolvedRef.current = true; setVisitId(e.target.value); setPrintNotice(''); }}>
              <option value="">— 不选（改用日期区间）—</option>
              {visitsSorted().map((v) => <option key={v.id} value={v.id}>{v.date}　{v.visitType || '就诊'}　{v.hospital || ''}</option>)}
            </select>
          </label>
          <label className="sum-ctl">日期区间
            <input type="date" id="smFrom" value={from} onChange={(e) => { presetResolvedRef.current = true; setFrom(e.target.value); setPrintNotice(''); }} /> <span>至</span>
            <input type="date" id="smTo" value={to} onChange={(e) => { presetResolvedRef.current = true; setTo(e.target.value); setPrintNotice(''); }} />
          </label>
          <label className="sum-ctl">近期时段
            <select id="smRecent" value={recentDays} onChange={(e) => { setRecentDays(Number(e.target.value)); setPrintNotice(''); }}>
              {RECENT_DAY_OPTIONS.map(([days, label]) => <option key={days} value={days}>{label}</option>)}
            </select>
          </label>
          <button className="btn btn-primary" type="button" onClick={() => { setScope(genScope()); setBuiltDays(recentDays); setBuiltKey(keyOf(visitId, from, to, recentDays)); setPrintNotice(''); }}>生成摘要</button>
          <button className="btn btn-ghost" type="button" onClick={() => { presetResolvedRef.current = true; setVisitId(''); setFrom(''); setTo(''); setScope({ mode: 'none' }); setBuiltKey(''); setPrintNotice(''); }}>清空</button>
        </div>
        {stale ? <p className="hint" role="alert" style={{ marginTop: 8, color: 'var(--warn)' }}>预览已过期：日期、就诊或近期时段已更改，下方仍是上一次的生成内容；请重新点「生成摘要」后再打印 / 导出 PDF。</p> : null}
        {printNotice ? <p className="hint" role="alert" style={{ marginTop: 8, color: 'var(--warn)' }}>{printNotice}</p> : null}
        {prepWindowHint ? <p className="hint" style={{ marginTop: 8 }}>{prepWindowHint}</p> : null}
        <p className="hint">摘要只汇总已记录内容，缺项显示「待填 / 未记录」，不生成诊断、不推测、不编造。选择就诊会连带该次关联报告与近期检查；不选就诊则按日期区间（含首尾）汇总，未填写日期区间时默认按所选近期时段（截至今天）生成。仅在当前设备预览、打印或另存 PDF，不会自动外传、上传或发送给第三方。</p>
      </section>

      <section className="card no-print">
        <div className="card-head"><h2>勾选展示项目与待问问题</h2><span className="hint">仅影响本次预览与打印，不写回档案</span></div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 16px' }}>
          {SECTION_OPTIONS.map(([key, label]) => (
            <label key={key} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--ink-2)', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={visible[key]}
                onChange={(e) => setVisible((v) => ({ ...v, [key]: e.target.checked }))}
              />
              {label}
            </label>
          ))}
        </div>
        <div className="form-actions" style={{ marginTop: 10 }}>
          <button className="btn btn-ghost" type="button" onClick={() => setVisible({ ...DEFAULT_SECTIONS })}>全选</button>
          <button className="btn btn-ghost" type="button" onClick={() => setVisible(Object.fromEntries(SECTION_OPTIONS.map(([k]) => [k, false])) as Record<SectionKey, boolean>)}>清空勾选</button>
          <button className="btn btn-secondary" type="button" disabled={!canPrint} title={canPrint ? '打印或另存为 PDF' : blockReason} onClick={printSummary}><Icon name="download" />预览打印 / 导出 PDF</button>
        </div>

        {prep ? (
          <div style={{ marginTop: 14 }}>
            <div className="card-head" style={{ marginBottom: 6 }}>
              <h2 style={{ fontSize: 12.5 }}>待问医生问题</h2>
              <span className="hint">勾选后才进入预览与打印；可修改、删除或补充，自动建议仅来自已记录内容</span>
            </div>
            {questionList.length ? questionList.map((q, idx) => (
              <div key={q.id} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 8 }}>
                <input
                  type="checkbox"
                  aria-label={`包含问题 ${idx + 1}`}
                  checked={q.checked}
                  onChange={(e) => updateQuestion(q.id, { checked: e.target.checked })}
                  style={{ marginTop: 6 }}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <input
                    value={q.text}
                    placeholder="输入要问医生的问题"
                    onChange={(e) => updateQuestion(q.id, { text: e.target.value })}
                    style={{ width: '100%', padding: '6px 8px', border: '1px solid var(--line)', borderRadius: 6, background: 'var(--paper)', fontSize: 12, color: 'var(--ink-2)' }}
                  />
                  <span className="hint">来源：{q.source || '自己补充'}</span>
                </div>
                <button className="btn btn-ghost" type="button" onClick={() => removeQuestion(q.id)} style={{ padding: '4px 8px' }}>删除</button>
              </div>
            )) : <p className="hint">暂无可自动整理的问题，可点下方补充自己的提问。</p>}
            <div className="form-actions" style={{ marginTop: 10 }}>
              <button className="btn btn-secondary" type="button" onClick={addQuestion}><Icon name="plus" />补充提问</button>
            </div>
            <p className="hint" style={{ marginTop: 6 }}>当前成员：<b>{memberLabel}</b>。问题可自行编辑，仅保存在本页用于本次就诊沟通，不会自动发送或外传。</p>
          </div>
        ) : <p className="hint" style={{ marginTop: 10 }}>选择一次就诊、填写日期区间，或直接按所选近期时段点「生成摘要」后，可编辑要问医生的问题并勾选要展示的项目。</p>}
      </section>

      {scope.mode === 'none' || !prep ? (
        <section className="card">
          <div className="empty">选择一次就诊、填写日期区间，或直接按所选近期时段（截至今天）点「生成摘要」。<br />
            {visits.length ? '' : <>当前还没有登记就诊记录，可先去<button className="link-btn" type="button" onClick={() => go('records')}>「就诊记录」</button>登记，或直接用日期区间汇总检验结果。</>}
          </div>
        </section>
      ) : renderDoc(prep)}
    </div>
  );
}
