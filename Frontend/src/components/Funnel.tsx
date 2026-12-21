import type { Funnel as FunnelData } from '../lib/types';

/** Each stage, and how to describe the units that have reached the stage before it but not this one. */
const STAGES: { key: Exclude<keyof FunnelData, 'inTransit'>; label: string; waiting: string }[] = [
  { key: 'ordered', label: 'Ordered', waiting: '' },
  { key: 'allocated', label: 'Vendor assigned', waiting: 'without a vendor' },
  { key: 'raised', label: 'PO raised', waiting: 'not raised yet' },
  { key: 'accepted', label: 'Accepted', waiting: 'awaiting vendor' },
  { key: 'dispatched', label: 'Dispatched', waiting: 'with vendors' },
  { key: 'received', label: 'Received', waiting: 'not received' },
];

const n = (v: number) => v.toLocaleString('en-IN');

/**
 * Where a sales order's units are, from Coco Blue's order to our main warehouse. Each stage counts units that have
 * got at least that far; the note under a stage is what is held up just before it.
 */
export function Funnel({ data, compact, rows }: { data: FunnelData; compact?: boolean; rows?: boolean }) {
  const base = data.ordered || 1;
  return (
    <ol className={rows ? 'overview-pipeline-list' : compact ? 'funnel funnel-compact' : 'funnel'} aria-label="Order progress">
      {STAGES.map((s, i) => {
        const value = data[s.key];
        const prev = i ? data[STAGES[i - 1].key] : value;
        const gap = Math.max(prev - value, 0);
        const pct = Math.round((value / base) * 100);
        const done = data.ordered > 0 && value >= data.ordered;
        // units on the road are the part of "not received" nobody needs to chase yet
        const note = s.key === 'received' && data.inTransit ? `${n(data.inTransit)} in transit` : gap ? `${n(gap)} ${s.waiting}` : '';
        if (rows) {
          const inTransit = s.key === 'received' && data.inTransit > 0;
          return (
            <li key={s.key} className={`overview-pipeline-grid overview-pipeline-stage overview-stage-${s.key}`}>
              <strong>{s.label}</strong>
              <span className="overview-pipeline-track" aria-hidden="true">
                <span style={{ width: `${Math.max(0, Math.min(pct, 100))}%` }} />
              </span>
              <span className="overview-pipeline-share" aria-label={`${pct}% of ordered units`}>{pct}%</span>
              <strong className="overview-pipeline-units" aria-label={`${n(value)} units`}>{n(value)}</strong>
              <span className={`overview-pipeline-note${inTransit ? ' in-transit' : note ? ' pending' : ''}`}>
                {note || (s.key === 'allocated' && done ? 'All units assigned' : '—')}
              </span>
            </li>
          );
        }
        return (
          <li key={s.key} className={done ? 'funnel-stage done' : value ? 'funnel-stage' : 'funnel-stage idle'}>
            <span className="funnel-label">{s.label}</span>
            <strong className="funnel-value">
              {n(value)}
              {i > 0 && <span className="funnel-pct">{pct}%</span>}
            </strong>
            <span className="funnel-bar" aria-hidden="true">
              <span style={{ width: `${Math.min(pct, 100)}%` }} />
            </span>
            {!compact && <span className={note && s.key !== 'received' ? 'funnel-note warn' : 'funnel-note'}>{i === 0 ? 'units' : note || (done ? 'all done' : '—')}</span>}
          </li>
        );
      })}
    </ol>
  );
}
