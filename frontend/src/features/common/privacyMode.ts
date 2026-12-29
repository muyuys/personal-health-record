// 隐私保护模式：一键隐藏敏感信息、合成数据演示模式、自动锁定、导出脱敏、AI 发送前预览与成员独立口令校验。
import type { Snapshot } from '../../api/types';

export interface DesensitizeOptions {
  maskName: boolean;
  maskHospital: boolean;
  maskDoctor: boolean;
  maskNotes: boolean;
  maskEmergency: boolean;
}

export const DEFAULT_DESENSITIZE_OPTIONS: DesensitizeOptions = {
  maskName: true,
  maskHospital: true,
  maskDoctor: true,
  maskNotes: false,
  maskEmergency: true,
};

export interface PrivacyRuntimeState {
  masked: boolean;
  demoMode: boolean;
  autoLockMinutes: number;
  aiPreviewBeforeSend: boolean;
  locked: boolean;
  pinHash: string;
}

const state: PrivacyRuntimeState = {
  masked: false,
  demoMode: false,
  autoLockMinutes: 0,
  aiPreviewBeforeSend: false,
  locked: false,
  pinHash: '',
};

const listeners = new Set<() => void>();

function notify() {
  for (const fn of listeners) fn();
}

export function subscribePrivacy(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getPrivacyState(): PrivacyRuntimeState {
  return { ...state };
}

export function setPrivacyMask(on: boolean): void {
  state.masked = on;
  if (typeof document !== 'undefined') {
    document.body.classList.toggle('privacy-masked', on);
  }
  notify();
}

export function setDemoMode(on: boolean): void {
  state.demoMode = on;
  notify();
}

export function setAutoLockMinutes(minutes: number): void {
  state.autoLockMinutes = Math.max(0, Math.min(240, Math.round(minutes)));
  notify();
}

export function setAiPreviewBeforeSend(on: boolean): void {
  state.aiPreviewBeforeSend = on;
  notify();
}

export function hashPin(pin: string): string {
  const s = `health-pin-v1:${String(pin || '').trim()}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b);
  }
  return ((h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0'));
}

export function setSessionPin(pin: string): void {
  const cleaned = pin.trim();
  state.pinHash = cleaned ? hashPin(cleaned) : '';
  if (!cleaned) state.locked = false;
  notify();
}

export function lockSession(): void {
  state.locked = true;
  notify();
}

export function unlockSession(pin: string): boolean {
  if (!state.pinHash || hashPin(pin) === state.pinHash) {
    state.locked = false;
    notify();
    return true;
  }
  return false;
}

export function verifyMemberPin(pin: string, expectedHash: string | undefined): boolean {
  if (!expectedHash) return true;
  return hashPin(pin) === expectedHash;
}

/** 导出脱敏：根据用户勾选字段对快照副本进行不可逆脱敏处理（绝不修改原库）。 */
export function desensitizeSnapshotForExport(snapshot: Snapshot, options: DesensitizeOptions): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(snapshot || {})) as Record<string, any>;
  if (options.maskName && copy.profileOverrides && typeof copy.profileOverrides === 'object') {
    if ('姓名／称呼' in copy.profileOverrides) copy.profileOverrides['姓名／称呼'] = '已脱敏';
    if ('出生日期' in copy.profileOverrides) copy.profileOverrides['出生日期'] = '已脱敏';
  }
  if (Array.isArray(copy.visits)) {
    for (const v of copy.visits) {
      if (options.maskHospital && v.hospital) v.hospital = '某医院（已脱敏）';
      if (options.maskDoctor && v.doctor) v.doctor = '某医生（已脱敏）';
      if (options.maskNotes && v.note) v.note = '（备注已脱敏）';
    }
  }
  if (Array.isArray(copy.reports)) {
    for (const r of copy.reports) {
      if (options.maskHospital && r.hospital) r.hospital = '某医院（已脱敏）';
      if (options.maskNotes && r.note) r.note = '（备注已脱敏）';
    }
  }
  if (options.maskNotes && Array.isArray(copy.labs)) {
    for (const l of copy.labs) {
      if (l.note) l.note = '（备注已脱敏）';
    }
  }
  if (options.maskEmergency && copy.organizer?.healthCard) {
    copy.organizer.healthCard.emergencyContacts = [];
  }
  return copy;
}

/** 构造 100% 合成演示数据，用于演示模式展示而不暴露任何真实个人档案。 */
export function buildSyntheticDemoSnapshot(): Snapshot {
  return {
    savedAt: Date.now(),
    snapshotVersion: 'demo-synthetic-v1',
    profileOverrides: { '姓名／称呼': '演示成员（合成数据）', '生理性别（能量估算用）': '男', '身高': '175 cm' },
    visits: [
      { id: 'demo-v1', date: '2026-11-18', hospital: '示例市立医院', department: '心内科', visitType: '复诊', diagnosis: '轻度血脂异常（示例）', chief: '年度体检复查', summary: '建议 3 个月后复查血脂四项', note: '合成演示记录' },
    ],
    reports: [
      { id: 'demo-r1', date: '2026-11-18', title: '年度体检生化（示例）', hospital: '示例市立医院', panel: '生化', specimen: '血清', file: '' },
    ],
    labs: [
      { id: 'demo-l1', date: '2026-11-18', category: '生化', name: '空腹血糖', value: 5.4, unit: 'mmol/L', low: 3.9, high: 6.1, flag: 'N', reportId: 'demo-r1' },
      { id: 'demo-l2', date: '2026-11-18', category: '生化', name: '低密度脂蛋白', value: 3.6, unit: 'mmol/L', low: 0, high: 3.4, flag: 'H', reportId: 'demo-r1' },
    ],
    medications: [
      { id: 'demo-m1', name: '示例调脂药', status: 'active', dose: '10mg', frequency: '每晚一次', startDate: '2026-11-19', purpose: '血脂管理（示例）' },
    ],
    vitals: [
      { id: 'demo-vt1', date: '2026-12-20', measuredTime: '07:30', systolic: 118, diastolic: 76, pulse: 68, note: '晨起静息（示例）' },
    ],
    weights: [{ id: 'demo-w1', date: '2026-12-20', kg: 68.5, waist: 82 }],
    body: [],
    symptoms: [],
    allergies: [{ id: 'demo-a1', name: '花粉（示例）', severity: 'mild', reaction: '打喷嚏' }],
    familyHistory: [],
    surgeries: [],
    dietDays: [],
    dietWeeks: [],
    sleepLogs: [],
    todoItems: [{ id: 'demo-t1', text: '复查血脂四项（示例）', dueDate: '2027-02-18', kind: 'lab' }],
    done: {},
    issueStatus: {},
    organizer: {},
  } as unknown as Snapshot;
}
