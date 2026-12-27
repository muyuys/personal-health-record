// 全局搜索弹层：跨就诊、报告、用药、健康主题、检验指标实时检索，点击直达。
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../../components/icons';
import { useModal } from '../../components/Modal';
import { useStore } from '../../store/useStore';
import { ARCHIVE } from '../../lib/archive';
import { useReportModal } from '../reports/ReportModal';
import { useMedModal } from '../meds/MedModal';
import { labValueRaw, medStatusLabel } from '../records/recordsEvents';
import type { Lab, Medication, Report, Visit } from '../../api/types';

interface AIssue {
  id: string;
  name: string;
  head?: string;
  need?: string;
  userNote?: string;
  lastDate?: string;
  evidence?: { type: string; text: string }[];
}

const ISSUES: AIssue[] = (ARCHIVE.issues ?? []) as unknown as AIssue[];

interface Props {
  go: (to: string) => void;
  close: () => void;
}

const LIMIT_PER_GROUP = 8;

export function GlobalSearchModal({ go, close }: Props) {
  const { data, reload } = useStore();
  const openReport = useReportModal();
  const openMed = useMedModal();
  const [kw, setKw] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const q = kw.trim().toLowerCase();

  const results = useMemo(() => {
    if (!q) {
      return {
        visits: [] as Visit[],
        reports: [] as Report[],
        meds: [] as Medication[],
        themes: [] as AIssue[],
        labs: [] as Lab[],
      };
    }

    const visits = (data?.visits ?? []).filter((v) =>
      [v.date, v.hospital, v.department, v.doctor, v.visitType, v.chief, v.diagnosis, v.summary, v.note]
        .join(' ')
        .toLowerCase()
        .includes(q),
    );

    const reports = (data?.reports ?? []).filter((r) =>
      [r.date, r.title, r.hospital, r.panel, r.specimen, r.note].join(' ').toLowerCase().includes(q),
    );

    const meds = (data?.medications ?? []).filter((m) =>
      [m.name, m.dose, m.frequency, m.route, m.purpose, m.note, medStatusLabel(m.status)]
        .join(' ')
        .toLowerCase()
        .includes(q),
    );

    const themes = ISSUES.filter((issue) =>
      [
        issue.name,
        issue.head,
        issue.need,
        issue.userNote,
        ...(issue.evidence ?? []).map((e) => e.text),
      ]
        .join(' ')
        .toLowerCase()
        .includes(q),
    );

    // 检验指标按名称去重（保留最新日期的一条）
    const labMap = new Map<string, Lab>();
    for (const l of data?.labs ?? []) {
      const text = [l.name, l.stdName, l.category, l.stdCategory, l.source, l.note].join(' ').toLowerCase();
      if (!text.includes(q)) continue;
      const key = (l.stdName || l.name || l.id).toLowerCase();
      const prev = labMap.get(key);
      if (!prev || String(l.date || '').localeCompare(String(prev.date || '')) > 0) {
        labMap.set(key, l);
      }
    }
    const labs = Array.from(labMap.values()).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

    return { visits, reports, meds, themes, labs };
  }, [data, q]);

  const total =
    results.visits.length +
    results.reports.length +
    results.meds.length +
    results.themes.length +
    results.labs.length;

  const openVisitItem = (v: Visit) => {
    close();
    go('visit/' + v.id);
  };

  const openReportItem = (r: Report) => {
    openReport({
      mode: 'view',
      report: r,
      onSaved: () => void reload(),
      onDeleted: () => void reload(),
      goMetric: (name) => {
        close();
        go(name ? `metrics?key=${encodeURIComponent(name)}` : 'metrics');
      },
    });
  };

  const openMedItem = (m: Medication) => {
    openMed({
      mode: 'view',
      med: m,
      onSaved: () => void reload(),
      onDeleted: () => void reload(),
    });
  };

  const openThemeItem = (issue: AIssue) => {
    close();
    go('theme/' + issue.id);
  };

  const openLabItem = () => {
    close();
    go('labs-all');
  };

  return (
    <>
      <div className="modal-head">
        <div>
          <h2>搜索档案</h2>
          <p>检索就诊、报告、用药、健康主题与检验指标（快捷键 /）</p>
        </div>
        <button className="modal-close" type="button" aria-label="关闭" onClick={close}>
          <Icon name="close" />
        </button>
      </div>

      <div className="field" style={{ marginBottom: 'var(--sp-4)' }}>
        <input
          ref={inputRef}
          type="search"
          value={kw}
          placeholder="输入医院、诊断、药名、报告名、主题或检验指标…"
          autoComplete="off"
          onChange={(e) => setKw(e.target.value)}
        />
      </div>

      <div style={{ maxHeight: 'min(56vh, 460px)', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 'var(--sp-4)' }}>
        {!q ? (
          <div style={{ padding: 'var(--sp-4) 0' }}>
            <p className="hint" style={{ textAlign: 'center' }}>
              输入关键词即可实时检索全部本机档案
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--sp-2)', justifyContent: 'center', marginTop: 'var(--sp-3)' }}>
              <span className="chip chip-sm">就诊 {data?.visits.length ?? 0}</span>
              <span className="chip chip-sm">报告 {data?.reports.length ?? 0}</span>
              <span className="chip chip-sm">用药 {data?.medications.length ?? 0}</span>
              <span className="chip chip-sm">主题 {ISSUES.length}</span>
              <span className="chip chip-sm">检验 {data?.labs.length ?? 0}</span>
            </div>
          </div>
        ) : total === 0 ? (
          <div className="empty-state" style={{ padding: 'var(--sp-5) var(--sp-3)' }}>
            <div className="es-icon"><Icon name="search" /></div>
            <p className="es-title">没有找到与「{kw.trim()}」相关的档案</p>
            <p className="es-desc">试试更短的关键词，或换医院、药名、指标名检索。</p>
          </div>
        ) : (
          <>
            {results.visits.length > 0 && (
              <section>
                <div className="section-head" style={{ marginTop: 0, marginBottom: 'var(--sp-2)' }}>
                  <h3>就诊记录</h3>
                  <span className="hint">{results.visits.length} 条</span>
                </div>
                <div className="card" style={{ padding: 'var(--sp-1) var(--sp-3)' }}>
                  {results.visits.slice(0, LIMIT_PER_GROUP).map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      className="row"
                      style={{ width: '100%', textAlign: 'left', background: 'transparent', border: 0, cursor: 'pointer' }}
                      onClick={() => openVisitItem(v)}
                    >
                      <div className="row-main">
                        <p className="row-title">
                          {[v.department, v.hospital].filter(Boolean).join(' · ') || v.visitType || '就诊记录'}
                        </p>
                        <p className="row-sub">
                          {[v.date || '日期未确认', v.diagnosis || v.summary || v.chief].filter(Boolean).join(' · ')}
                        </p>
                      </div>
                      <span className="chip chip-sm">{v.visitType || '就诊'}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {results.reports.length > 0 && (
              <section>
                <div className="section-head" style={{ marginTop: 0, marginBottom: 'var(--sp-2)' }}>
                  <h3>检查报告</h3>
                  <span className="hint">{results.reports.length} 份</span>
                </div>
                <div className="card" style={{ padding: 'var(--sp-1) var(--sp-3)' }}>
                  {results.reports.slice(0, LIMIT_PER_GROUP).map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      className="row"
                      style={{ width: '100%', textAlign: 'left', background: 'transparent', border: 0, cursor: 'pointer' }}
                      onClick={() => openReportItem(r)}
                    >
                      <div className="row-main">
                        <p className="row-title">{r.title || '未命名报告'}</p>
                        <p className="row-sub">
                          {[r.date || '日期未确认', r.hospital, r.panel].filter(Boolean).join(' · ')}
                        </p>
                      </div>
                      <span className="chip chip-sm">报告</span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {results.meds.length > 0 && (
              <section>
                <div className="section-head" style={{ marginTop: 0, marginBottom: 'var(--sp-2)' }}>
                  <h3>用药记录</h3>
                  <span className="hint">{results.meds.length} 条</span>
                </div>
                <div className="card" style={{ padding: 'var(--sp-1) var(--sp-3)' }}>
                  {results.meds.slice(0, LIMIT_PER_GROUP).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      className="row"
                      style={{ width: '100%', textAlign: 'left', background: 'transparent', border: 0, cursor: 'pointer' }}
                      onClick={() => openMedItem(m)}
                    >
                      <div className="row-main">
                        <p className="row-title">{m.name}</p>
                        <p className="row-sub">
                          {[m.dose, m.frequency, m.route, m.purpose].filter(Boolean).join(' · ') || '剂量与频次未记录'}
                        </p>
                      </div>
                      <span className="chip chip-sm">{medStatusLabel(m.status) || '用药'}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {results.themes.length > 0 && (
              <section>
                <div className="section-head" style={{ marginTop: 0, marginBottom: 'var(--sp-2)' }}>
                  <h3>健康主题</h3>
                  <span className="hint">{results.themes.length} 个</span>
                </div>
                <div className="card" style={{ padding: 'var(--sp-1) var(--sp-3)' }}>
                  {results.themes.slice(0, LIMIT_PER_GROUP).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className="row"
                      style={{ width: '100%', textAlign: 'left', background: 'transparent', border: 0, cursor: 'pointer' }}
                      onClick={() => openThemeItem(t)}
                    >
                      <div className="row-main">
                        <p className="row-title">{t.name}</p>
                        <p className="row-sub">{t.head || t.need || t.lastDate || '健康主题'}</p>
                      </div>
                      <span className="chip chip-sm">主题</span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {results.labs.length > 0 && (
              <section>
                <div className="section-head" style={{ marginTop: 0, marginBottom: 'var(--sp-2)' }}>
                  <h3>检验指标</h3>
                  <span className="hint">{results.labs.length} 项</span>
                </div>
                <div className="card" style={{ padding: 'var(--sp-1) var(--sp-3)' }}>
                  {results.labs.slice(0, LIMIT_PER_GROUP).map((l) => (
                    <button
                      key={l.id}
                      type="button"
                      className="row"
                      style={{ width: '100%', textAlign: 'left', background: 'transparent', border: 0, cursor: 'pointer' }}
                      onClick={openLabItem}
                    >
                      <div className="row-main">
                        <p className="row-title">{l.stdName || l.name}</p>
                        <p className="row-sub">
                          {[
                            l.date || '日期未确认',
                            `${labValueRaw(l)}${l.unit ? ' ' + l.unit : ''}`,
                            l.stdCategory || l.category,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>
                      <span className="chip chip-sm">检验</span>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </div>

      <div className="form-actions" style={{ marginTop: 'var(--sp-4)', justifyContent: 'flex-end' }}>
        <button className="btn btn-secondary" type="button" onClick={close}>
          关闭
        </button>
      </div>
    </>
  );
}

export function useGlobalSearchModal(go: (to: string) => void) {
  const { openModal, closeModal } = useModal();
  return () => {
    openModal(<GlobalSearchModal go={go} close={closeModal} />, 'wide');
  };
}
