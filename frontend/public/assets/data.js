'use strict';

// 仅定义通用字段和状态。个人信息来自当前档案，未知数值用 null。
const ARCHIVE = {
  updated: '',
  profile: {
    sex: '', age: '', birth: '', height: null, weight: null,
    weightNote: '', bmi: null, activity: '', limit: '',
    fields: [
      { k: '姓名／称呼', v: '未记录', ok: false },
      { k: '出生日期', v: '未记录', ok: false },
      { k: '年龄', v: '未记录', ok: false },
      { k: '生理性别（能量估算用）', v: '未记录', ok: false },
      { k: '身高', v: '未记录', ok: false },
      { k: '最近自报体重', v: '未记录', ok: false },
      { k: '腰围', v: '未记录', ok: false },
      { k: '日常活动', v: '未记录', ok: false },
      { k: '睡眠与作息', v: '未记录', ok: false },
      { k: '吸烟／饮酒', v: '未记录', ok: false },
      { k: '饮食习惯、外卖频率', v: '未记录', ok: false },
      { k: '药物／食物过敏及反应', v: '未记录', ok: false },
      { k: '既往手术／住院史', v: '未记录', ok: false },
      { k: '其他确诊疾病与家族史', v: '未记录', ok: false },
      { k: '当前全部药物／补充剂', v: '未记录', ok: false }
    ]
  },
  weight: {
    start: null, startDate: '', target: null, stageTarget: '', kcal: '',
    rules: [
      '同一台秤、相近衣着、晨起排尿后及进食前称重。',
      '首个完整 7 天的晨重均值作为趋势基线，自报体重不并入均值。',
      '体重以 kg 为主，可同时写斤（1 kg = 2 斤）。'
    ]
  },

  statuses: {
    active:   { label: '记录中', tone: 'green' },
    followup: { label: '待随访', tone: 'warn' },
    monitor:  { label: '监测中', tone: 'green' },
    history:  { label: '历史记录', tone: 'mute' },
    pending:  { label: '待补充', tone: 'amber' },
    stub:     { label: '仅目录', tone: 'amber' }
  },

  issues: [],
  timeline: [],
  meds: { current: [], history: [], note: '' },
  todos: [],
};

window.ARCHIVE = ARCHIVE;
