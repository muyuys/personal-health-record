// 个人健康概览卡模型：汇总基础信息、确诊疾病史、过敏史、手术史、当前在服药、重要注意事项与紧急联系人。
import type { Snapshot } from '../../api/types';
import { medEventsFromOrganizer } from '../meds/medEvents';
import { getActiveMedications } from '../meds/medLifecycle';

export interface EmergencyContact {
  name: string;
  relation: string;
  phone: string;
}

export interface HealthCardExtra {
  bloodType?: string;
  precautions?: string;
  emergencyContacts?: EmergencyContact[];
}

export interface HealthCardSections {
  basic: boolean;
  conditions: boolean;
  allergies: boolean;
  surgeries: boolean;
  medications: boolean;
  precautions: boolean;
  emergency: boolean;
  updatedAt: boolean;
}

export const DEFAULT_CARD_SECTIONS: HealthCardSections = {
  basic: true,
  conditions: true,
  allergies: true,
  surgeries: true,
  medications: true,
  precautions: true,
  emergency: true,
  updatedAt: true,
};

export interface HealthOverviewCard {
  basic: { label: string; value: string }[];
  conditions: string[];
  allergies: { name: string; severity: string; reaction: string }[];
  surgeries: { date: string; name: string; hospital: string }[];
  medications: { name: string; dose: string; frequency: string; purpose: string }[];
  precautions: string;
  emergencyContacts: EmergencyContact[];
  updatedAt: string;
}

function clean(v: unknown): string {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

export function readHealthCardExtra(organizer: unknown): HealthCardExtra {
  if (!organizer || typeof organizer !== 'object') return {};
  const raw = (organizer as Record<string, unknown>).healthCard;
  if (!raw || typeof raw !== 'object') return {};
  const rec = raw as Record<string, unknown>;
  const contacts: EmergencyContact[] = [];
  if (Array.isArray(rec.emergencyContacts)) {
    for (const c of rec.emergencyContacts) {
      if (!c || typeof c !== 'object') continue;
      const item = c as Record<string, unknown>;
      const name = clean(item.name);
      const relation = clean(item.relation);
      const phone = clean(item.phone);
      if (name || phone) contacts.push({ name, relation, phone });
    }
  }
  return {
    bloodType: clean(rec.bloodType),
    precautions: clean(rec.precautions),
    emergencyContacts: contacts,
  };
}

export function buildHealthOverviewCard(data: Snapshot, memberLabel = ''): HealthOverviewCard {
  const ov = (data.profileOverrides || {}) as Record<string, string>;
  const extra = readHealthCardExtra(data.organizer);
  const latestWeight = (data.weights || [])
    .filter((w) => typeof w.kg === 'number' && Number.isFinite(w.kg))
    .slice()
    .sort((a, b) => clean(b.date).localeCompare(clean(a.date)))[0];

  const basic: { label: string; value: string }[] = [
    { label: '姓名 / 称呼', value: clean(ov['姓名／称呼']) || memberLabel || '未记录' },
    { label: '出生日期', value: clean(ov['出生日期']) || '未记录' },
    { label: '生理性别', value: clean(ov['生理性别（能量估算用）']) || '未记录' },
    { label: '身高', value: clean(ov['身高']) || '未记录' },
    { label: '近期体重', value: latestWeight ? `${latestWeight.kg} kg（${latestWeight.date}）` : '未记录' },
    { label: '血型', value: extra.bloodType || '未记录' },
  ];

  // 已确认的疾病史：从就诊诊断汇总去重
  const condSet = new Set<string>();
  for (const v of data.visits || []) {
    const diag = clean(v.diagnosis);
    if (diag) condSet.add(diag);
  }
  const conditions = Array.from(condSet);

  const allergies = (data.allergies || []).map((a) => ({
    name: clean(a.name) || '未命名过敏原',
    severity: a.severity === 'critical' ? '危急' : clean(a.severity) || '一般',
    reaction: clean(a.reaction) || '未记录反应',
  }));

  const surgeries = (data.surgeries || [])
    .slice()
    .sort((a, b) => clean(b.date).localeCompare(clean(a.date)))
    .map((s) => ({
      date: clean(s.date) || '日期未记录',
      name: clean(s.name) || '未命名手术',
      hospital: clean(s.hospital) || '',
    }));

  // 严格复用统一用药状态规则：排除已停药与已暂停药品
  const medEvents = medEventsFromOrganizer(data.organizer);
  const activeMeds = getActiveMedications(data.medications || [], medEvents);
  const medications = activeMeds.map((m) => ({
    name: clean(m.name) || '未命名药品',
    dose: clean(m.dose),
    frequency: clean(m.frequency),
    purpose: clean(m.purpose),
  }));

  const updatedAt = data.savedAt
    ? new Date(data.savedAt).toISOString().slice(0, 16).replace('T', ' ')
    : new Date().toISOString().slice(0, 16).replace('T', ' ');

  return {
    basic,
    conditions,
    allergies,
    surgeries,
    medications,
    precautions: extra.precautions || '',
    emergencyContacts: extra.emergencyContacts || [],
    updatedAt,
  };
}

function esc(s: string): string {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
}

export function renderHealthCardHtml(card: HealthOverviewCard, sections: HealthCardSections): string {
  const blocks: string[] = [];
  if (sections.basic) {
    blocks.push(
      `<section><h2>基础信息</h2><div class="grid">${card.basic
        .map((b) => `<div><span class="k">${esc(b.label)}</span><b>${esc(b.value)}</b></div>`)
        .join('')}</div></section>`,
    );
  }
  if (sections.conditions) {
    blocks.push(
      `<section><h2>已确认的疾病史</h2>${
        card.conditions.length ? `<ul>${card.conditions.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : '<p class="empty">暂无记录</p>'
      }</section>`,
    );
  }
  if (sections.allergies) {
    blocks.push(
      `<section><h2>过敏史</h2>${
        card.allergies.length
          ? `<ul>${card.allergies.map((a) => `<li><b>${esc(a.name)}</b>（${esc(a.severity)}）— ${esc(a.reaction)}</li>`).join('')}</ul>`
          : '<p class="empty">未记录已知过敏史</p>'
      }</section>`,
    );
  }
  if (sections.surgeries) {
    blocks.push(
      `<section><h2>手术 / 住院史</h2>${
        card.surgeries.length
          ? `<ul>${card.surgeries.map((s) => `<li>${esc(s.date)} · ${esc(s.name)}${s.hospital ? `（${esc(s.hospital)}）` : ''}</li>`).join('')}</ul>`
          : '<p class="empty">暂无记录</p>'
      }</section>`,
    );
  }
  if (sections.medications) {
    blocks.push(
      `<section><h2>当前在服药物</h2>${
        card.medications.length
          ? `<ul>${card.medications.map((m) => `<li><b>${esc(m.name)}</b> ${esc([m.dose, m.frequency, m.purpose].filter(Boolean).join(' · '))}</li>`).join('')}</ul>`
          : '<p class="empty">当前无在服药物记录</p>'
      }</section>`,
    );
  }
  if (sections.precautions) {
    blocks.push(
      `<section><h2>重要注意事项</h2><p>${card.precautions ? esc(card.precautions).replace(/\n/g, '<br/>') : '<span class="empty">未填写</span>'}</p></section>`,
    );
  }
  if (sections.emergency) {
    blocks.push(
      `<section><h2>紧急联系人</h2>${
        card.emergencyContacts.length
          ? `<ul>${card.emergencyContacts.map((c) => `<li><b>${esc(c.name)}</b>（${esc(c.relation || '联系人')}）${esc(c.phone)}</li>`).join('')}</ul>`
          : '<p class="empty">未填写</p>'
      }</section>`,
    );
  }
  const foot = sections.updatedAt ? `<footer>最近更新：${esc(card.updatedAt)} · 仅供就医参考，请以医生现场核实为准</footer>` : '';

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>个人健康概览卡</title>
<style>
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;max-width:760px;margin:24px auto;padding:0 20px;color:#1f2937;line-height:1.6}
h1{font-size:22px;margin:0 0 12px;border-bottom:2px solid #173F33;padding-bottom:8px;color:#173F33}
section{margin:14px 0;padding:12px 14px;border:1px solid #e5e7eb;border-radius:8px;break-inside:avoid}
h2{font-size:15px;margin:0 0 8px;color:#173F33}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.k{display:block;font-size:12px;color:#6b7280}
ul{margin:0;padding-left:18px}
.empty{color:#9ca3af;margin:0}
footer{margin-top:16px;font-size:12px;color:#6b7280;text-align:right}
@media print{body{margin:0;max-width:none}}
</style></head><body><h1>个人健康概览卡</h1>${blocks.join('')}${foot}</body></html>`;
}
