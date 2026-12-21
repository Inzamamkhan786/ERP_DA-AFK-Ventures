import { useEffect, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { api, downloadFile } from '../lib/api';
import { useLive } from '../lib/live';
import { formatDate, formatDateOnly, formatDateTime } from '../lib/dates';
import { BackLink } from '../components/BackLink';
import { DispatchModal } from '../components/DispatchModal';
import { DispatchStatus, PoStatus, isOpenPo, type DispatchStatusValue, type PoStatusValue } from '../components/PoStatus';
import { poDeadline } from '../lib/tat';

interface Line {
  id: string;
  sku: string;
  asin: string | null;
  title: string | null;
  qty: number;
  received: number;
  inTransit: number;
  dispatchable: number;
}

interface Item {
  allocationId: string;
  sku: string;
  asin: string | null;
  title: string | null;
  sent: number;
  received: number | null;
}

interface DispatchRow {
  id: string;
  number: string;
  status: DispatchStatusValue;
  challanNo: string | null;
  vehicleNo: string | null;
  note: string | null;
  invoiceFileName: string | null;
  dispatchedAt: string;
  units: number;
  grn: { id: string; number: string; receivedAt: string; note: string | null; units: number } | null;
  items: Item[];
}

interface Po {
  id: string;
  number: string;
  status: PoStatusValue;
  raisedAt: string | null;
  acceptedAt: string | null;
  salesOrder: { id: string; poNo: string };
  vendor: { name: string; warehouseName: string | null; tatDays: number | null };
  expectedDate: string | null;
  lines: Line[];
  totals: { units: number };
  dispatches: DispatchRow[];
}

/** "D2" from "PO-SO-001-001-D2": the short name a dispatch tab shows. */
const shortName = (number: string) => number.match(/-(D\d+)$/)?.[1] ?? number;

/** Days a shipment took from us to the warehouse GRN, or has been on the way so far. */
function transitOf(d: DispatchRow) {
  const end = d.grn ? Date.parse(d.grn.receivedAt) : Date.now();
  const days = Math.max(0, Math.floor((end - Date.parse(d.dispatchedAt)) / 86_400_000));
  const text = days === 0 ? 'same day' : `${days} ${days === 1 ? 'day' : 'days'}`;
  return d.grn ? text : `${days === 0 ? 'today' : text} so far`;
}

function Facts({ facts }: { facts: [string, ReactNode][] }) {
  return (
    <div className="card po-facts">
      {facts.filter(([, value]) => value).map(([label, value]) => (
        <div key={label}>
          <div className="po-fact-label">{label}</div>
          <div>{value}</div>
        </div>
      ))}
    </div>
  );
}

/**
 * One purchase order for the vendor: its details first, then a tab for the items and one tab per dispatch, each with the
 * SKUs and ASINs that went in that shipment and what the warehouse counted in.
 */
export function VendorPoDispatches() {
  const { id } = useParams();
  const [po, setPo] = useState<Po | null>(null);
  const [error, setError] = useState('');
  // 'items' is the PO overview; otherwise the id of the dispatch being looked at
  const [tab, setTab] = useState('items');
  const [dispatching, setDispatching] = useState(false);

  const load = () =>
    api<{ purchaseOrder: Po }>(`/vendor-pos/${id}`)
      .then((r) => { setPo(r.purchaseOrder); setError(''); })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load the purchase order'));

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  // when the warehouse does a GRN, the numbers and the dispatch tab update by themselves
  useLive(load);

  if (!po) return error ? <div className="alert">{error}</div> : <div className="splash">Loading…</div>;

  const left = po.lines.reduce((n, l) => n + l.dispatchable, 0);
  const onTheWay = po.lines.reduce((n, l) => n + l.inTransit, 0);
  const received = po.lines.reduce((n, l) => n + l.received, 0);
  const canDispatch = isOpenPo(po.status) && left > 0;
  const deadline = poDeadline({ status: po.status, expectedDate: po.expectedDate, tatDays: po.vendor.tatDays, leftToSend: left });
  // oldest dispatch first, so the tabs read D1, D2, D3…
  const dispatches = [...po.dispatches].reverse();
  const current = dispatches.find((d) => d.id === tab) ?? null;

  const summary: [string, number, string][] = [
    ['Ordered', po.totals.units, 'units on this PO'],
    ['On the way', onTheWay, 'sent, GRN pending'],
    ['GRN done', received, 'counted at the warehouse'],
    ['Left to send', left, 'for a new dispatch'],
  ];

  return (
    <>
      <BackLink to="/dispatches">Dispatches</BackLink>
      <header className="page-head tone-teal">
        <h1 className="po-title">
          {po.number}
          <PoStatus status={po.status} large />
        </h1>
        <p>Sales order {po.salesOrder.poNo}</p>
      </header>

      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}

      <Facts
        facts={[
          ['Ship to', 'DA AFK main warehouse'],
          ['Expected delivery', po.expectedDate ? formatDateOnly(po.expectedDate) : null],
          ['Due by', deadline.alert && <span className={`tat-pill ${deadline.alert.tone}`}>{deadline.alert.tone === 'idle' ? `${deadline.alert.text} · all sent` : deadline.alert.text}</span>],
          ['Accepted', po.acceptedAt ? formatDate(po.acceptedAt) : null],
        ]}
      />

      <div className="po-metrics" style={{ marginTop: 20 }}>
        {summary.map(([label, value, note]) => (
          <div key={label} className="po-metric" style={{ cursor: 'default' }}>
            <span className="po-metric-label">{label}</span>
            <strong className="po-metric-value">{value.toLocaleString('en-IN')}</strong>
            <span className="po-metric-note">{note}</span>
          </div>
        ))}
      </div>

      <div className="tabs" role="tablist" style={{ alignItems: 'center' }}>
        <button role="tab" aria-selected={tab === 'items'} className={tab === 'items' ? 'tab active' : 'tab'} onClick={() => setTab('items')}>
          Items ({po.lines.length})
        </button>
        {dispatches.map((d) => (
          <button key={d.id} role="tab" aria-selected={tab === d.id} className={tab === d.id ? 'tab active' : 'tab'} onClick={() => setTab(d.id)} title={d.number}>
            {shortName(d.number)} · {d.units}
          </button>
        ))}
        {canDispatch && (
          <button className="btn" style={{ marginLeft: 'auto', marginBottom: 6 }} onClick={() => setDispatching(true)}>
            + New dispatch
          </button>
        )}
      </div>

      {tab === 'items' || !current ? (
        <>
          <p className="muted" style={{ margin: '18px 0 10px' }}>
            {dispatches.length
              ? 'Everything on this PO. Open a dispatch tab above to see what was in that shipment.'
              : canDispatch
                ? 'Nothing sent yet. Use New dispatch to send goods; you can send in as many dispatches as you need.'
                : 'Everything on this PO.'}
          </p>
          <div className="card table-wrap">
            <table className="dense cards">
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>ASIN</th>
                  <th>Item name</th>
                  <th>Ordered</th>
                  <th>On the way</th>
                  <th>GRN qty</th>
                  <th>Left to send</th>
                </tr>
              </thead>
              <tbody>
                {po.lines.map((l) => (
                  <tr key={l.id}>
                    <td style={{ fontWeight: 500 }}>{l.sku}</td>
                    <td className="muted">{l.asin ?? '—'}</td>
                    <td className="muted" title={l.title ?? undefined} style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis' }}>{l.title ?? '—'}</td>
                    <td>{l.qty}</td>
                    <td className="muted">{l.inTransit || '—'}</td>
                    <td>{l.received}</td>
                    <td>{l.dispatchable ? <strong>{l.dispatchable}</strong> : <span className="muted">0</span>}</td>
                  </tr>
                ))}
                {!po.lines.length && (
                  <tr>
                    <td colSpan={7} className="muted">No items on this purchase order.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <DispatchDetail d={current} />
      )}

      {dispatching && (
        <DispatchModal
          po={po}
          onClose={() => setDispatching(false)}
          onDone={async (made) => {
            setDispatching(false);
            await load();
            setTab(made.id);
          }}
        />
      )}
    </>
  );
}

/** One dispatch: its details, then the SKUs and ASINs it carried and what the warehouse counted. */
function DispatchDetail({ d }: { d: DispatchRow }) {
  const counted = d.grn !== null;
  const short = counted ? d.units - (d.grn?.units ?? 0) : null;
  const note = [d.note, d.grn?.note ? `GRN: ${d.grn.note}` : null].filter(Boolean).join(' · ');

  return (
    <div style={{ marginTop: 18 }}>
      <div className="card" style={{ padding: '14px 22px', marginBottom: 18, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 17 }}>{d.number}</strong>
        <DispatchStatus status={d.status} />
        <span className="muted" style={{ marginLeft: 'auto' }}>{transitOf(d)}</span>
      </div>

      <Facts
        facts={[
          ['Sent', formatDate(d.dispatchedAt)],
          ['Challan / invoice no.', d.challanNo],
          ['Invoice', (
            <button type="button" className="table-action" onClick={() => void downloadFile(`/dispatches/${d.id}/invoice`, d.invoiceFileName || `INV-${d.number}.pdf`)}>
              Download invoice{d.invoiceFileName ? ` (${d.invoiceFileName})` : ''}
            </button>
          )],
          ['Vehicle / LR', d.vehicleNo],
          ['GRN', d.grn ? <>{d.grn.number}</> : null],
          ['GRN date', d.grn ? formatDateTime(d.grn.receivedAt) : null],
          ['Note', note || null],
        ]}
      />

      <div className="card table-wrap" style={{ marginTop: 18 }}>
        <table className="dense cards">
          <thead>
            <tr>
              <th>SKU</th>
              <th>ASIN</th>
              <th>Item name</th>
              <th>Sent</th>
              <th>GRN qty</th>
              <th>Short</th>
            </tr>
          </thead>
          <tbody>
            {d.items.map((i) => {
              const gap = i.received === null ? null : i.sent - i.received;
              return (
                <tr key={i.allocationId}>
                  <td style={{ fontWeight: 500 }}>{i.sku}</td>
                  <td className="muted">{i.asin ?? '—'}</td>
                  <td className="muted" title={i.title ?? undefined} style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis' }}>{i.title ?? '—'}</td>
                  <td>{i.sent}</td>
                  <td>{i.received ?? '—'}</td>
                  <td>{gap ? <span className="short-pill">{gap}</span> : <span className="muted">{gap === null ? '—' : 0}</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="card po-totals">
        <div>
          <span>Units sent</span>
          <strong>{d.units}</strong>
        </div>
        <div>
          <span>GRN qty</span>
          <strong>{d.grn ? d.grn.units : '—'}</strong>
        </div>
        <div className="po-grand">
          <span>Short</span>
          <strong>{short === null ? '—' : short}</strong>
        </div>
      </div>
    </div>
  );
}
