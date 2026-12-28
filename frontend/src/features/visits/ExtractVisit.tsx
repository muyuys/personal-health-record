// 就诊描述智能整理：结果逐项可编辑勾选后填入已有表单，不自动保存、不自动创建用药或提醒。
// 模型不可用时使用本地按标签分行整理，不发送任何内容。
import { useState } from 'react';
import { Icon } from '../../components/icons';
import type { VisitExtractResult } from '../../api/client';

export interface VisitExtractDraftPatch {
  diagnosis: string;
  note: string;
}

const FIELD_LIMIT = 300;

const str = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

export function normalizeExtractResult(
  raw: Partial<VisitExtractResult> | null | undefined,
  sourceText: string,
): VisitExtractResult {
  const rawMeds = raw && Array.isArray(raw.medications) ? raw.medications : [];
  const medications = rawMeds
    .map((m: any) => {
      const name = str(m?.name);
      const dose = str(m?.dose);
      const frequency = str(m?.frequency);
      const rawText = str(m?.raw) || [name, dose, frequency].filter(Boolean).join(' ');
      return { name, dose, frequency, raw: rawText };
    })
    .filter((m) => m.raw || m.name);
  const rawExams = raw && Array.isArray(raw.exams) ? raw.exams : [];
  const exams = rawExams.map((item) => str(item)).filter(Boolean);
  return {
    ok: true,
    diagnosis: str(raw?.diagnosis),
    exams,
    medications,
    followUp: str(raw?.followUp),
    sourceText: str(raw?.sourceText) || sourceText.trim(),
    engine: raw?.engine === 'local' ? 'local' : 'model',
    reviewRequired: true,
  };
}

type SectionKey = 'diagnosis' | 'exams' | 'medications' | 'followUp';

const LOCAL_LABEL_SOURCE =
  '(?:^|[\\n\\r；;。，])\\s*[【\\[]?\\s*(初步诊断|医生诊断|明确诊断|诊断|辅助检查|检查项目|检查结果|检查|检验|用药|药物|处方|复诊安排|复诊|复查|随访)\\s*[】\\]]?\\s*[：:]';

const labelSection = (label: string): SectionKey => {
  if (label.includes('诊断')) return 'diagnosis';
  if (label === '用药' || label === '药物' || label === '处方') return 'medications';
  if (label.includes('复') || label === '随访') return 'followUp';
  return 'exams';
};

export function localExtractVisit(text: string): VisitExtractResult {
  const sourceText = text.trim();
  const sections: Record<SectionKey, string[]> = { diagnosis: [], exams: [], medications: [], followUp: [] };
  const labelRe = new RegExp(LOCAL_LABEL_SOURCE, 'g');
  const matches: { label: string; start: number; contentStart: number }[] = [];
  let match: RegExpExecArray | null;
  while ((match = labelRe.exec(sourceText))) {
    matches.push({ label: match[1], start: match.index, contentStart: labelRe.lastIndex });
  }
  matches.forEach((item, index) => {
    const end = index + 1 < matches.length ? matches[index + 1].start : sourceText.length;
    const content = sourceText.slice(item.contentStart, end).replace(/^[\s；;。，]+|[\s；;。，]+$/g, '');
    const lines = content.split(/\r?\n+/).map((line) => line.trim()).filter(Boolean);
    if (!lines.length) return;
    const key = labelSection(item.label);
    if (key === 'exams' || key === 'medications') {
      sections[key].push(...lines);
    } else {
      sections[key].push(lines.join('；'));
    }
  });
  return {
    ok: true,
    diagnosis: sections.diagnosis.join('；'),
    exams: sections.exams,
    medications: sections.medications.map((raw) => ({ name: '', dose: '', frequency: '', raw })),
    followUp: sections.followUp.join('；'),
    sourceText,
    engine: 'local',
    reviewRequired: true,
  };
}

type Row = { id: string; checked: boolean; text: string };
type Rows = Record<SectionKey, Row[]>;

const SECTIONS: { key: SectionKey; title: string; target: string; empty: string }[] = [
  { key: 'diagnosis', title: '诊断原文', target: '医生明确诊断', empty: '原文未提及明确诊断，可留空或在表单中补充' },
  { key: 'exams', title: '检查', target: '医嘱 / 备注', empty: '原文未提及检查' },
  { key: 'medications', title: '用药', target: '医嘱 / 备注', empty: '原文未提及用药（不会自动创建用药或处方）' },
  { key: 'followUp', title: '复诊安排', target: '医嘱 / 备注', empty: '原文未提及复诊安排（不会自动创建提醒）' },
];

const initialRows = (result: VisitExtractResult): Rows => ({
  diagnosis: result.diagnosis.trim() ? [{ id: 'diagnosis-0', checked: true, text: result.diagnosis.trim() }] : [],
  exams: result.exams
    .map((text, i) => ({ id: `exam-${i}`, checked: true, text: text.trim() }))
    .filter((row) => row.text),
  medications: result.medications
    .map((m, i) => ({
      id: `med-${i}`,
      checked: true,
      text: (m.raw || [m.name, m.dose, m.frequency].filter(Boolean).join(' ')).trim(),
    }))
    .filter((row) => row.text),
  followUp: result.followUp.trim() ? [{ id: 'followup-0', checked: true, text: result.followUp.trim() }] : [],
});

interface ResultModalProps {
  result: VisitExtractResult;
  notice: string;
  currentDiagnosis: string;
  currentNote: string;
  onApply: (patch: VisitExtractDraftPatch) => void;
  close: () => void;
}

export function ExtractResultModal({
  result,
  notice,
  currentDiagnosis,
  currentNote,
  onApply,
  close,
}: ResultModalProps) {
  const [rows, setRows] = useState<Rows>(() => initialRows(result));
  const [error, setError] = useState<string | null>(null);

  const update = (key: SectionKey, id: string, text: string) => {
    setRows((prev) => ({ ...prev, [key]: prev[key].map((row) => (row.id === id ? { ...row, text } : row)) }));
  };
  const toggle = (key: SectionKey, id: string) => {
    setRows((prev) => ({ ...prev, [key]: prev[key].map((row) => (row.id === id ? { ...row, checked: !row.checked } : row)) }));
  };

  const mergeField = (current: string, parts: string[]) => {
    const cur = current.trim();
    const additions = parts
      .map((part) => part.trim())
      .filter((part, index, arr) => part && arr.indexOf(part) === index && !cur.includes(part));
    if (!additions.length) return current;
    return cur ? `${cur}；${additions.join('；')}` : additions.join('；');
  };

  const apply = () => {
    const selected = (key: SectionKey) =>
      rows[key].filter((row) => row.checked).map((row) => row.text.trim()).filter(Boolean);
    const diagParts = selected('diagnosis');
    const noteParts = [...selected('exams'), ...selected('medications'), ...selected('followUp')];
    if (!diagParts.length && !noteParts.length) {
      setError('请至少勾选一项要填入表单的内容。');
      return;
    }
    const nextDiagnosis = mergeField(currentDiagnosis, diagParts);
    const nextNote = mergeField(currentNote, noteParts);
    if (nextDiagnosis.length > FIELD_LIMIT) {
      setError(`医生明确诊断填入后共 ${nextDiagnosis.length} 字，超过 ${FIELD_LIMIT} 字上限，请取消勾选或精简后再填入。`);
      return;
    }
    if (nextNote.length > FIELD_LIMIT) {
      setError(`医嘱 / 备注填入后共 ${nextNote.length} 字，超过 ${FIELD_LIMIT} 字上限，请取消勾选或精简后再填入。`);
      return;
    }
    if (nextDiagnosis === currentDiagnosis && nextNote === currentNote) {
      setError('勾选的内容已在表单中，无需重复填入。');
      return;
    }
    onApply({ diagnosis: nextDiagnosis, note: nextNote });
    close();
  };

  const total = (Object.keys(rows) as SectionKey[]).reduce((count, key) => count + rows[key].length, 0);

  return (
    <>
      <div className="modal-head">
        <div>
          <h2>整理就诊描述</h2>
          <p>{notice}</p>
        </div>
        <button className="modal-close" type="button" aria-label="关闭" onClick={close}>
          <Icon name="close" />
        </button>
      </div>

      <div className="notice notice--info" style={{ marginBottom: 'var(--sp-4)' }}>
        <Icon name="info" />
        <p>请逐项核对并编辑，勾选确认后才会填入「医生明确诊断」和「医嘱 / 备注」。不会改动上方原文，不会自动保存，也不会自动创建用药、处方或提醒。</p>
      </div>

      {total === 0 && (
        <p className="hint" style={{ margin: '0 0 var(--sp-3)' }}>
          未识别到标签内容。
          {result.engine === 'local'
            ? '本地整理支持按行书写标签，例如：诊断：示例诊断；检查：示例检查；用药：示例药物；复诊：2周后复查。'
            : '可以关闭后在表单里手动填写。'}
        </p>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--sp-4)' }}>
        {SECTIONS.map((section) => (
          <div key={section.key}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, marginBottom: 6 }}>
              <b style={{ fontSize: 13 }}>{section.title}</b>
              <span className="hint" style={{ margin: 0 }}>填入「{section.target}」</span>
            </div>
            {rows[section.key].length === 0 ? (
              <p className="hint" style={{ margin: 0 }}>{section.empty}</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {rows[section.key].map((row) => (
                  <div
                    key={row.id}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 8,
                      padding: '6px 8px',
                      border: '1px solid var(--line-soft)',
                      borderRadius: 'var(--r-sm)',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={row.checked}
                      aria-label={`勾选${section.title}`}
                      onChange={() => toggle(section.key, row.id)}
                      style={{ marginTop: 5, flexShrink: 0 }}
                    />
                    <input
                      value={row.text}
                      aria-label={`${section.title}内容`}
                      onChange={(e) => update(section.key, row.id, e.target.value)}
                      style={{ flex: 1, minWidth: 0 }}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      <details style={{ marginTop: 'var(--sp-4)' }}>
        <summary className="hint" style={{ cursor: 'pointer', margin: 0 }}>查看原文（保留在就诊描述中，不会被改动）</summary>
        <pre style={{ margin: '6px 0 0', whiteSpace: 'pre-wrap', fontSize: 12, maxHeight: 180, overflow: 'auto' }}>
          {result.sourceText || '（空）'}
        </pre>
      </details>

      {error && <p className="field-err" role="alert" style={{ marginTop: 'var(--sp-3)' }}>{error}</p>}

      <div className="form-actions" style={{ marginTop: 'var(--sp-5)' }}>
        <button className="btn btn-primary" type="button" onClick={apply}>填入就诊表单</button>
        <button className="btn btn-secondary" type="button" onClick={close}>取消</button>
      </div>
    </>
  );
}
