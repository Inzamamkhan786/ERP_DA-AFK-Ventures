import { useId, useState, type CSSProperties } from 'react';
import { outstandingByStage, type StageKey } from '../lib/outstanding';
import type { Funnel } from '../lib/types';

const formatUnits = (value: number) => value.toLocaleString('en-IN');

export function OverviewBacklog({ data }: { data: Funnel | null }) {
  const tooltipId = useId();
  const [activeStage, setActiveStage] = useState<StageKey | null>(null);
  const closeStage = (key: StageKey) => setActiveStage((active) => active === key ? null : active);
  const { outstanding, stages } = data ? outstandingByStage(data) : { outstanding: 0, stages: [] };
  const peak = Math.max(0, ...stages.map((stage) => stage.units));
  const inTransit = Math.min(data?.inTransit ?? 0, stages.at(-1)?.units ?? 0);
  const rawStep = Math.max(1, peak / 5);
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const step = ([1, 2, 5, 10].find((factor) => factor * magnitude >= rawStep) ?? 10) * magnitude;
  const tickCount = Math.max(1, Math.ceil(peak / step));
  const scale = step * tickCount;

  return (
    <section className="card overview-panel overview-backlog" aria-labelledby="overview-backlog-title">
      <header className="overview-panel-head">
        <div>
          <h2 id="overview-backlog-title">Outstanding units by stage</h2>
          <p>Where open sales order units are currently waiting</p>
        </div>
        {data && (
          <div className="overview-backlog-total">
            <strong>{formatUnits(outstanding)}</strong>
            <span>outstanding units</span>
          </div>
        )}
      </header>
      {!data || outstanding === 0 ? (
        <p className="overview-panel-message" role="status">{data ? 'No outstanding units.' : 'Loading…'}</p>
      ) : (
        <div className="overview-backlog-chart">
          <div className="overview-backlog-axis" aria-hidden="true">
            {Array.from({ length: tickCount + 1 }, (_, i) => (
              <div key={i}><span>{formatUnits((tickCount - i) * step)}</span></div>
            ))}
          </div>
          <ul className="overview-backlog-stages" aria-label="Outstanding units in each stage">
            {stages.map(({ key, label, description, units }) => (
              <li
                key={key}
                className={units === 0 ? 'overview-backlog-zero' : units === peak ? 'overview-backlog-peak' : undefined}
                onPointerEnter={(event) => {
                  if (event.pointerType === 'mouse') setActiveStage(key);
                }}
                onPointerLeave={(event) => {
                  if (event.pointerType === 'mouse' && !event.currentTarget.matches(':has(:focus-visible)')) closeStage(key);
                }}
              >
                <span className="overview-backlog-label">{label}</span>
                <div className="overview-backlog-column">
                  <div className="overview-backlog-bar" style={{ '--bar-share': `${100 * units / scale}%` } as CSSProperties}>
                    <strong className="overview-backlog-count">{formatUnits(units)}</strong>
                  </div>
                </div>
                {key === 'received' && inTransit > 0 && <span className="overview-backlog-transit">{formatUnits(inTransit)} in transit</span>}
                <button
                  type="button"
                  className="overview-backlog-help"
                  aria-label={`${label}, ${formatUnits(units)} units`}
                  aria-describedby={`${tooltipId}-${key}`}
                  onFocus={() => setActiveStage(key)}
                  onBlur={() => closeStage(key)}
                  onClick={() => setActiveStage(key)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') closeStage(key);
                  }}
                />
                <span
                  id={`${tooltipId}-${key}`}
                  role="tooltip"
                  className="overview-backlog-tooltip"
                  hidden={activeStage !== key}
                >
                  <strong>{label}</strong>
                  {description}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
