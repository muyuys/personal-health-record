// 日常健康总壳：复刻旧 renderDailyShell（js/app.views.records.js:1391）。
// 外层四段（体重与饮食 / 血压等体征 / 症状 / 睡眠）用有轨道的 .segmented；
// 体重与饮食段内层「体重 / 饮食 / 复盘」用无轨道 .filter-chip。两层层级必须能分开（027 §6.1）。
// 首次进入（无 seg 深链且无历史分段）先给常用测量入口，选择后直达对应新建表单，不默认落到减重。
// Task040：接入成员快捷偏好，提供连续录入与指定日期补录，最近分段按工作区与成员隔离。
import { useEffect, useState } from 'react';
import { Icon } from '../../components/icons';
import { useHead } from '../../components/head';
import { useRoute } from '../../store/useRoute';
import { useStore } from '../../store/useStore';
import { WeightSeg } from './WeightSeg';
import { VitalsSeg } from './VitalsSeg';
import { SymptomsSeg } from './SymptomsSeg';
import { SleepSeg } from './SleepSeg';
import { QuickMeasures } from './QuickMeasures';
import { QuickPreferences } from './QuickPreferences';
import { QuickEntry } from './QuickEntry';
import {
  DEFAULT_QUICK,
  dailySegStorageKey,
  readQuickPrefs,
  snapshotOrganizer,
  type QuickSeg,
} from './QuickShared';

const DAILY_SEG_META = [
  { k: 'body', label: '体重与饮食' },
  { k: 'vitals', label: '血压等体征' },
  { k: 'symptoms', label: '症状' },
  { k: 'sleep', label: '睡眠' },
] as const;
type OuterSeg = (typeof DAILY_SEG_META)[number]['k'];

function parseOuterSeg(raw: string | undefined | null): OuterSeg | null {
  if (raw === 'body' || raw === 'vitals' || raw === 'symptoms' || raw === 'sleep') return raw;
  return null;
}

function readSavedSeg(): OuterSeg | null {
  try {
    return parseOuterSeg(localStorage.getItem(dailySegStorageKey()));
  } catch {
    /* 隐私模式 */
    return null;
  }
}

export function DailyView() {
  const { route } = useRoute();
  const { setHead } = useHead();
  const { data, reload } = useStore();
  const urlSeg = parseOuterSeg(route.query.seg) ?? parseOuterSeg(route.param);
  const [seg, setSeg] = useState<OuterSeg>(() => urlSeg ?? readSavedSeg() ?? 'body');
  const [firstRun, setFirstRun] = useState<boolean>(() => !urlSeg && readSavedSeg() === null);
  // 仅记录「由首次入口触发、需自动打开新建表单」的分段；普通切分段或路由变化时清空
  const [autoNew, setAutoNew] = useState<OuterSeg | null>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const quick = readQuickPrefs(snapshotOrganizer(data)) ?? DEFAULT_QUICK;

  // 首次进入时设置总标题，避免沿用上一页标题；进入具体分段后由子段接管
  useEffect(() => {
    if (!firstRun) return;
    setHead({
      eyebrow: 'DAILY　日常健康',
      title: '日常健康',
      sub: '选择要记录的项目，直接打开新建表单；之后会记住你最近使用的分段',
      actions: <></>,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstRun]);

  // 路由携带合法 ?seg=（或二级路径参数）时，优先同步到当前分段并持久化
  useEffect(() => {
    const next = parseOuterSeg(route.query.seg) ?? parseOuterSeg(route.param);
    if (!next) return;
    setSeg(next);
    setFirstRun(false);
    setAutoNew(null);
    try {
      localStorage.setItem(dailySegStorageKey(), next);
    } catch {
      /* ignore */
    }
  }, [route]);

  const changeSeg = (s: OuterSeg, openNew = false) => {
    setFirstRun(false);
    setAutoNew(openNew ? s : null);
    setSeg(s);
    try {
      localStorage.setItem(dailySegStorageKey(), s);
    } catch {
      /* ignore */
    }
    const target = `#/daily?seg=${s}`;
    if (typeof window !== 'undefined' && window.location.hash !== target) {
      try {
        window.history.replaceState(null, '', target);
      } catch {
        /* ignore */
      }
    }
  };

  const pickQuick = (k: QuickSeg) => {
    setQuickOpen(false);
    setPrefsOpen(false);
    changeSeg(k, true);
  };

  return (
    <div className="stack" style={{ minWidth: 0, maxWidth: '100%', overflowX: 'hidden' }}>
      <div className="daily-nav" style={{ marginBottom: 'var(--sp-3)', minWidth: 0 }}>
        <div className="segmented" role="tablist" aria-label="日常健康分段">
          {DAILY_SEG_META.map((s) => (
            <button
              key={s.k}
              role="tab"
              type="button"
              aria-selected={!firstRun && s.k === seg}
              className={!firstRun && s.k === seg ? 'on' : ''}
              onClick={() => changeSeg(s.k)}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>
      {firstRun ? (
        <section className="card">
          <div className="card-head"><h2>今天记录什么？</h2><span className="link">常用测量</span></div>
          <QuickMeasures quick={quick} onPick={pickQuick} />
          <p className="hint" style={{ marginTop: 12 }}>选择后直接打开对应新建表单；下次进入会回到最近使用的分段，也可以从上方分段随时切换。</p>
        </section>
      ) : (
        <section className="card">
          <div className="card-head"><h2>快捷测量</h2><span className="link">按成员偏好排序</span></div>
          <QuickMeasures quick={quick} onPick={pickQuick} />
        </section>
      )}
      <div className="form-actions" style={{ marginTop: 0 }}>
        <button
          className={'btn ' + (quickOpen ? 'btn-primary' : 'btn-secondary')}
          type="button"
          onClick={() => setQuickOpen((v) => !v)}
        >
          {quickOpen ? '收起连续录入' : '连续录入 / 指定日期补录'}
        </button>
        <button
          className={'btn ' + (prefsOpen ? 'btn-primary' : '')}
          type="button"
          onClick={() => setPrefsOpen((v) => !v)}
        >
          {prefsOpen ? '收起快捷偏好' : '设置快捷测量'}
        </button>
      </div>
      {prefsOpen && (
        <QuickPreferences
          data={data}
          current={quick}
          reload={reload}
          onClose={() => setPrefsOpen(false)}
        />
      )}
      {quickOpen && <QuickEntry onClose={() => setQuickOpen(false)} />}
      {!firstRun && (
        <>
          {seg === 'body' && <WeightSeg openNew={autoNew === 'body'} />}
          {seg === 'vitals' && <VitalsSeg openNew={autoNew === 'vitals'} />}
          {seg === 'symptoms' && <SymptomsSeg openNew={autoNew === 'symptoms'} />}
          {seg === 'sleep' && <SleepSeg openNew={autoNew === 'sleep'} />}
        </>
      )}
    </div>
  );
}

export { Icon };
