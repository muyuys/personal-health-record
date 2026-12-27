// 日常健康总壳：复刻旧 renderDailyShell（js/app.views.records.js:1391）。
// 外层四段（体重与饮食 / 血压等体征 / 症状 / 睡眠）用有轨道的 .segmented；
// 体重与饮食段内层「体重 / 饮食 / 复盘」用无轨道 .filter-chip。两层层级必须能分开（027 §6.1）。
import { useEffect, useState } from 'react';
import { Icon } from '../../components/icons';
import { useRoute } from '../../store/useRoute';
import { WeightSeg } from './WeightSeg';
import { VitalsSeg } from './VitalsSeg';
import { SymptomsSeg } from './SymptomsSeg';
import { SleepSeg } from './SleepSeg';

const LS_DAILY_SEG = 'personal-health-daily-seg-v1';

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

function readSavedSeg(): OuterSeg {
  try {
    const s = parseOuterSeg(localStorage.getItem(LS_DAILY_SEG));
    if (s) return s;
  } catch {
    /* 隐私模式 */
  }
  return 'body';
}

export function DailyView() {
  const { route } = useRoute();
  const urlSeg = parseOuterSeg(route.query.seg) ?? parseOuterSeg(route.param);
  const [seg, setSeg] = useState<OuterSeg>(() => urlSeg ?? readSavedSeg());

  // 路由携带合法 ?seg=（或二级路径参数）时，优先同步到当前分段并持久化
  useEffect(() => {
    const next = parseOuterSeg(route.query.seg) ?? parseOuterSeg(route.param);
    if (!next) return;
    setSeg(next);
    try {
      localStorage.setItem(LS_DAILY_SEG, next);
    } catch {
      /* ignore */
    }
  }, [route]);

  const changeSeg = (s: OuterSeg) => {
    setSeg(s);
    try {
      localStorage.setItem(LS_DAILY_SEG, s);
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

  return (
    <div className="stack" style={{ minWidth: 0, maxWidth: '100%', overflowX: 'hidden' }}>
      <div className="daily-nav" style={{ marginBottom: 'var(--sp-3)', minWidth: 0 }}>
        <div className="segmented" role="tablist" aria-label="日常健康分段">
          {DAILY_SEG_META.map((s) => (
            <button
              key={s.k}
              role="tab"
              type="button"
              aria-selected={s.k === seg}
              className={s.k === seg ? 'on' : ''}
              onClick={() => changeSeg(s.k)}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>
      {seg === 'body' && <WeightSeg />}
      {seg === 'vitals' && <VitalsSeg />}
      {seg === 'symptoms' && <SymptomsSeg />}
      {seg === 'sleep' && <SleepSeg />}
    </div>
  );
}

export { Icon };
