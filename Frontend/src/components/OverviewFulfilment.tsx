import { useEffect, useRef, useState } from 'react';
import { outstandingByStage } from '../lib/outstanding';
import type { Funnel } from '../lib/types';

const n = (value: number) => value.toLocaleString('en-IN');

/** A share of the whole. Rounding must not hide a few units as 0%, or show 100% while others remain. */
const share = (units: number, total: number) => {
  const percent = Math.round((units / total) * 100);
  if (units > 0 && percent === 0) return '<1%';
  return `${units < total ? Math.min(percent, 99) : percent}%`;
};

/** How long the ring takes to move to another status; matches the transition in overview.css. */
const MOVE_MS = 600;

/** Counts from the last value to the new one, in step with the ring. */
function useCountTo(value: number) {
  const [shown, setShown] = useState(value);
  const current = useRef(value);
  useEffect(() => {
    const from = current.current;
    if (from === value) return;
    const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : MOVE_MS;
    const began = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const t = duration ? Math.min(1, Math.max(0, now - began) / duration) : 1;
      current.current = t === 1 ? value : from + (value - from) * (1 - (1 - t) ** 3);
      setShown(current.current);
      if (t < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return shown;
}

/** Every ordered unit, split into what the warehouse has received and where the rest is waiting. Picking a status shows its share in the ring. */
export function OverviewFulfilment({ ordered, open }: { ordered: number | null; open: Funnel }) {
  const [picked, setPicked] = useState('done');
  const { outstanding, stages } = outstandingByStage(open);
  const total = ordered ?? 0;
  const received = Math.max(0, total - outstanding);
  const segments = [
    { key: 'done', label: 'Received (GRN)', units: received },
    ...[...stages].sort((a, b) => b.units - a.units).filter((stage) => stage.units > 0),
  ];
  const slices = segments.map((segment, i) => ({
    ...segment,
    start: segments.slice(0, i).reduce((sum, s) => sum + s.units, 0),
  }));
  // a status with no units left drops off the list, so fall back to Received
  const active = slices.find((s) => s.key === picked) ?? slices[0];
  const activeLabel = active.key === 'done' ? 'Received' : active.label;
  const counted = useCountTo(active.units);
  /** Where a slice sits on the ring, which is 100 long. */
  const arc = (s: (typeof slices)[number]) => ({ strokeDasharray: `${(s.units / total) * 100} 100`, strokeDashoffset: (-s.start / total) * 100 });

  return (
    <section className="card overview-panel overview-fulfilment" aria-labelledby="overview-fulfilment-title">
      <header className="overview-panel-head">
        <div>
          <h2 id="overview-fulfilment-title">Fulfilment snapshot</h2>
          {total > 0 && <p>Share of all {n(total)} ordered units</p>}
        </div>
      </header>
      {total === 0 ? (
        <p className="overview-panel-message" role="status">{ordered == null ? 'Loading…' : 'No units ordered yet.'}</p>
      ) : (
        <div className="overview-fulfilment-body">
          <div className="overview-donut">
            <svg viewBox="0 0 120 120" aria-hidden="true">
              <circle className="overview-donut-track" cx="60" cy="60" r="48" />
              {slices.filter((s) => s.units > 0).map((s) => (
                <circle
                  key={s.key}
                  className={`overview-slice overview-slice-${s.key}`}
                  onClick={() => setPicked(s.key)}
                  cx="60"
                  cy="60"
                  r="48"
                  pathLength={100}
                  style={arc(s)}
                />
              ))}
              {/* the bright arc: one element, so it glides from the last status to the next */}
              <circle className={`overview-slice-active overview-slice-${active.key}`} cx="60" cy="60" r="48" pathLength={100} style={arc(active)} />
            </svg>
            <div className="overview-donut-center" aria-hidden="true">
              <strong>{share(counted, total)}</strong>
              <span key={active.key}>{activeLabel}</span>
            </div>
            <span className="sr-only" aria-live="polite">{share(active.units, total)} {activeLabel}</span>
          </div>
          <ul className="overview-legend" aria-label="Ordered units by status">
            {slices.map((s) => (
              <li key={s.key}>
                <button type="button" aria-pressed={s === active} onClick={() => setPicked(s.key)}>
                  <span className={`overview-legend-dot overview-slice-${s.key}`} aria-hidden="true" />
                  <span>{s.label}</span>
                  <strong>{n(s.units)}</strong>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
