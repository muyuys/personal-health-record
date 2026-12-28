// 首页「重点关注」：展示关注检验指标的近期变化、日期与超界提示，点击进入指标明细。
import { useMemo } from 'react';
import { Icon } from '../../components/icons';
import type { Lab, Report } from '../../api/types';
import {
  collectFocusItems,
  formatFocusNumber,
  type FocusRecord,
  type FocusSeries,
} from './FocusModel';

function FlagBadge({ record }: { record: FocusRecord }) {
  if (!record.flag) return null;
  const arrow = record.flag.kind === 'high' ? '↑ ' : record.flag.kind === 'low' ? '↓ ' : '';
  return (
    <em className={`focus-flag focus-flag--${record.flag.kind}`}>
      {arrow}{record.flag.label}
    </em>
  );
}

function deltaText(series: FocusSeries): string {
  if (series.delta === null) return '';
  const sign = series.delta > 0 ? '+' : '';
  return `${sign}${formatFocusNumber(series.delta)}${series.unit ? ` ${series.unit}` : ''}`;
}

function ValueText({ record, unit }: { record: FocusRecord; unit: string }) {
  return (
    <span className={'focus-value' + (record.flag ? ' is-abnormal' : '')}>
      <b>{record.valueText}</b>
      {unit ? <small className="focus-unit">{unit}</small> : null}
      <FlagBadge record={record} />
    </span>
  );
}

function SeriesView({ series }: { series: FocusSeries }) {
  const latest = series.latest;
  return (
    <span className="focus-series">
      <span className="focus-series-meta">
        {series.specimen}{series.unit ? ` · ${series.unit}` : ''}
      </span>
      {latest ? (
        <>
          <span className="focus-latest-row">
            <ValueText record={latest} unit={series.unit} />
            <time className="focus-date" dateTime={latest.date}>
              {latest.date}
              {latest.time ? <small>{latest.time}</small> : null}
            </time>
          </span>
          <span className="focus-change">
            {series.delta !== null ? (
              <>
                较上次{series.previous ? `（${series.previous.date}）` : ''}{' '}
                <b className={series.delta > 0 ? 'is-up' : series.delta < 0 ? 'is-down' : ''}>
                  {deltaText(series)}
                </b>
              </>
            ) : series.previousUncertain ? (
              '此前同日结果先后未确定，暂不比较'
            ) : series.previous ? (
              '上次结果无法直接比较'
            ) : (
              '首次记录'
            )}
          </span>
        </>
      ) : (
        <span className="focus-candidates">
          <span className="focus-candidate-list">
            {series.candidates.map((record) => (
              <span key={record.id} className={'focus-candidate' + (record.flag ? ' is-abnormal' : '')}>
                <ValueText record={record} unit={series.unit} />
              </span>
            ))}
          </span>
          <span className="focus-candidate-note">
            <time dateTime={series.candidates[0]?.date || ''}>{series.candidates[0]?.date || ''}</time>
            {' · '}当日多条，先后未确定，并列展示
          </span>
        </span>
      )}
    </span>
  );
}

export function FocusSection({
  focusNames,
  labs,
  reports,
  onOpenMetric,
  onOpenSettings,
}: {
  focusNames: string[];
  labs: Lab[];
  reports: Report[];
  onOpenMetric: (name: string) => void;
  onOpenSettings: () => void;
}) {
  const items = useMemo(
    () => collectFocusItems(labs, reports, focusNames),
    [labs, reports, focusNames],
  );
  const hasFocus = items.length > 0;

  return (
    <section className="home-focus" aria-labelledby="home-focus-title">
      <div className="section-head home-sec-head">
        <div className="home-sec-title">
          <h2 id="home-focus-title">重点关注</h2>
          {hasFocus ? <p className="home-sec-sub">重点指标近期变化</p> : null}
        </div>
        {hasFocus ? (
          <button className="btn-plain" type="button" onClick={onOpenSettings}>
            我的设置 →
          </button>
        ) : null}
      </div>
      {!hasFocus ? (
        <div className="card home-focus-entry">
          <p>还没有关注指标，可在我的设置中选择需要留意的检验项目。</p>
          <button className="btn-plain" type="button" onClick={onOpenSettings}>
            去我的设置 →
          </button>
        </div>
      ) : (
        <div className="focus-list">
          {items.map((item) => (
            <button
              key={item.name}
              className="card focus-card"
              type="button"
              aria-label={`查看${item.name}指标明细`}
              onClick={() => onOpenMetric(item.name)}
            >
              <span className="focus-card-head">
                <span className="focus-name">{item.name}</span>
                <span className="focus-more">
                  明细 <Icon name="chevron" />
                </span>
              </span>
              {item.series.length === 0 ? (
                <span className="focus-empty">暂无检验记录</span>
              ) : (
                item.series.map((series) => <SeriesView key={series.key} series={series} />)
              )}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
