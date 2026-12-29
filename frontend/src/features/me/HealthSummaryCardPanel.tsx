// 个人健康概览卡面板：自主勾选展示项、维护血型/注意事项/紧急联系人、一键打印/导出 PDF 或 HTML。
import { useMemo, useState } from 'react';
import { api } from '../../api/client';
import type { Snapshot } from '../../api/types';
import { useStore } from '../../store/useStore';
import {
  buildHealthOverviewCard,
  DEFAULT_CARD_SECTIONS,
  readHealthCardExtra,
  renderHealthCardHtml,
  type EmergencyContact,
  type HealthCardSections,
} from './healthCardModel';

const SECTION_LABELS: { key: keyof HealthCardSections; label: string }[] = [
  { key: 'basic', label: '基础信息' },
  { key: 'conditions', label: '已确认疾病史' },
  { key: 'allergies', label: '过敏史' },
  { key: 'surgeries', label: '手术史' },
  { key: 'medications', label: '当前用药' },
  { key: 'precautions', label: '重要注意事项' },
  { key: 'emergency', label: '紧急联系人' },
  { key: 'updatedAt', label: '最近更新时间' },
];

export function HealthSummaryCardPanel({ data, memberLabel }: { data: Snapshot; memberLabel: string }) {
  const { reload } = useStore();
  const extra = useMemo(() => readHealthCardExtra(data.organizer), [data.organizer]);
  const card = useMemo(() => buildHealthOverviewCard(data, memberLabel), [data, memberLabel]);

  const [sections, setSections] = useState<HealthCardSections>(DEFAULT_CARD_SECTIONS);
  const [editing, setEditing] = useState(false);
  const [bloodType, setBloodType] = useState(extra.bloodType || '');
  const [precautions, setPrecautions] = useState(extra.precautions || '');
  const [contacts, setContacts] = useState<EmergencyContact[]>(
    extra.emergencyContacts && extra.emergencyContacts.length
      ? extra.emergencyContacts
      : [{ name: '', relation: '', phone: '' }],
  );
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const saveExtra = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const cleanedContacts = contacts.filter((c) => c.name.trim() || c.phone.trim());
      await api.putOrganizer(
        {
          healthCard: {
            bloodType: bloodType.trim(),
            precautions: precautions.trim(),
            emergencyContacts: cleanedContacts,
          },
        },
        data.snapshotVersion,
      );
      await reload();
      setEditing(false);
      setMsg('个人健康概览卡补充信息已保存');
    } catch (e) {
      setMsg(e instanceof Error ? e.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const printCard = () => {
    const html = renderHealthCardHtml(card, sections);
    const win = window.open('', '_blank', 'width=840,height=900');
    if (!win) {
      setMsg('浏览器拦截了弹窗，请使用「导出 HTML 卡片」后打印为 PDF');
      return;
    }
    win.document.open();
    win.document.write(html);
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 250);
  };

  const exportHtml = () => {
    const html = renderHealthCardHtml(card, sections);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `个人健康概览卡-${new Date().toISOString().slice(0, 10)}.html`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="card" id="health-overview-card" style={{ marginTop: 16 }}>
      <div className="card-head" style={{ flexWrap: 'wrap', gap: 8 }}>
        <div>
          <h2>个人健康概览卡</h2>
          <p className="hint" style={{ margin: 0 }}>异地就医/急诊速览卡，可自选展示项并一键打印或导出 PDF</p>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-secondary btn-mini" onClick={() => setEditing((v) => !v)}>
            {editing ? '收起编辑' : '维护血型 / 注意事项 / 紧急联系人'}
          </button>
          <button type="button" className="btn btn-primary btn-mini" onClick={printCard}>
            打印 / 导出 PDF
          </button>
          <button type="button" className="btn btn-secondary btn-mini" onClick={exportHtml}>
            导出 HTML 卡片
          </button>
        </div>
      </div>

      {msg ? <p className="hint" role="status" style={{ margin: '8px 0' }}>{msg}</p> : null}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, margin: '8px 0 12px', fontSize: 12 }}>
        <span className="hint">展示模块：</span>
        {SECTION_LABELS.map((s) => (
          <label key={s.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <input
              type="checkbox"
              checked={sections[s.key]}
              onChange={(e) => setSections((prev) => ({ ...prev, [s.key]: e.target.checked }))}
            />
            {s.label}
          </label>
        ))}
      </div>

      {editing ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 12, background: 'var(--bg-soft, #f9fafb)', borderRadius: 8, marginBottom: 12 }}>
          <label>
            血型（可选）
            <input type="text" value={bloodType} onChange={(e) => setBloodType(e.target.value)} placeholder="如：O 型 Rh+" />
          </label>
          <label>
            重要注意事项（如慢病提示、特殊禁忌、佩戴设备）
            <textarea rows={2} value={precautions} onChange={(e) => setPrecautions(e.target.value)} placeholder="如：对青霉素过敏；有低血糖史" />
          </label>
          <div>
            <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>紧急联系人</div>
            {contacts.map((c, idx) => (
              <div key={idx} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1.2fr auto', gap: 6, marginBottom: 6 }}>
                <input
                  placeholder="姓名"
                  value={c.name}
                  onChange={(e) => setContacts((prev) => prev.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)))}
                />
                <input
                  placeholder="关系（如配偶/父母）"
                  value={c.relation}
                  onChange={(e) => setContacts((prev) => prev.map((x, i) => (i === idx ? { ...x, relation: e.target.value } : x)))}
                />
                <input
                  placeholder="联系电话"
                  value={c.phone}
                  onChange={(e) => setContacts((prev) => prev.map((x, i) => (i === idx ? { ...x, phone: e.target.value } : x)))}
                />
                <button type="button" className="btn btn-secondary btn-mini" onClick={() => setContacts((prev) => prev.filter((_, i) => i !== idx))}>
                  删除
                </button>
              </div>
            ))}
            <button type="button" className="btn btn-secondary btn-mini" onClick={() => setContacts((prev) => [...prev, { name: '', relation: '', phone: '' }])}>
              ＋ 添加联系人
            </button>
          </div>
          <div className="form-actions">
            <button type="button" className="btn btn-primary btn-mini" disabled={busy} onClick={() => void saveExtra()}>
              保存卡片信息
            </button>
          </div>
        </div>
      ) : null}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
        {sections.basic ? (
          <div className="card" style={{ padding: 12 }}>
            <b>基础信息</b>
            <div style={{ marginTop: 6, fontSize: 12, display: 'flex', flexDirection: 'column', gap: 3 }}>
              {card.basic.map((b) => <div key={b.label}><span className="hint">{b.label}：</span>{b.value}</div>)}
            </div>
          </div>
        ) : null}
        {sections.conditions ? (
          <div className="card" style={{ padding: 12 }}>
            <b>已确认疾病史（{card.conditions.length}）</b>
            <div style={{ marginTop: 6, fontSize: 12 }}>{card.conditions.length ? card.conditions.join('、') : '暂无记录'}</div>
          </div>
        ) : null}
        {sections.allergies ? (
          <div className="card" style={{ padding: 12 }}>
            <b>过敏史（{card.allergies.length}）</b>
            <div style={{ marginTop: 6, fontSize: 12 }}>
              {card.allergies.length
                ? card.allergies.map((a, i) => <div key={i}><b>{a.name}</b>（{a.severity}）：{a.reaction}</div>)
                : '未记录已知过敏史'}
            </div>
          </div>
        ) : null}
        {sections.surgeries ? (
          <div className="card" style={{ padding: 12 }}>
            <b>手术 / 住院史（{card.surgeries.length}）</b>
            <div style={{ marginTop: 6, fontSize: 12 }}>
              {card.surgeries.length
                ? card.surgeries.map((s, i) => <div key={i}>{s.date} · {s.name}</div>)
                : '暂无记录'}
            </div>
          </div>
        ) : null}
        {sections.medications ? (
          <div className="card" style={{ padding: 12 }}>
            <b>当前在服药物（{card.medications.length}）</b>
            <div style={{ marginTop: 6, fontSize: 12 }}>
              {card.medications.length
                ? card.medications.map((m, i) => <div key={i}><b>{m.name}</b> {[m.dose, m.frequency].filter(Boolean).join(' ')}</div>)
                : '当前无在服药物'}
            </div>
          </div>
        ) : null}
        {sections.precautions ? (
          <div className="card" style={{ padding: 12 }}>
            <b>重要注意事项</b>
            <div style={{ marginTop: 6, fontSize: 12, whiteSpace: 'pre-wrap' }}>{card.precautions || '未填写'}</div>
          </div>
        ) : null}
        {sections.emergency ? (
          <div className="card" style={{ padding: 12 }}>
            <b>紧急联系人</b>
            <div style={{ marginTop: 6, fontSize: 12 }}>
              {card.emergencyContacts.length
                ? card.emergencyContacts.map((c, i) => <div key={i}><b>{c.name}</b>（{c.relation || '联系人'}）{c.phone}</div>)
                : '未填写'}
            </div>
          </div>
        ) : null}
      </div>
      {sections.updatedAt ? <p className="hint" style={{ marginTop: 10, fontSize: 12 }}>最近更新：{card.updatedAt}</p> : null}
    </section>
  );
}
