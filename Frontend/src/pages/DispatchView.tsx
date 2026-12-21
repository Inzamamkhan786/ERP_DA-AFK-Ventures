import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, downloadFile } from '../lib/api';
import { useLive } from '../lib/live';
import { formatDate, formatDateTime } from '../lib/dates';
import { useAuth } from '../auth/AuthContext';
import { BackLink } from '../components/BackLink';
import { Modal } from '../components/Modal';
import { DispatchStatus, type DispatchStatusValue } from '../components/PoStatus';

interface Line {
  allocationId: string;
  sku: string;
  asin: string | null;
  title: string | null;
  ordered: number;
  dispatched: number;
  received: number | null;
  outstanding: number;
}

interface Dispatch {
  id: string;
  number: string;
  status: DispatchStatusValue;
  challanNo: string | null;
  vehicleNo: string | null;
  note: string | null;
  invoiceFileName: string | null;
  dispatchedAt: string;
  purchaseOrder: { id: string; number: string };
  vendor: { id: string; name: string; warehouseName: string | null };
  salesOrder: { id: string; poNo: string };
  grn: { id: string; number: string; receivedAt: string; note: string | null } | null;
  lines: Line[];
}

export function DispatchView() {
  const { id } = useParams();
  const role = useAuth().user?.role;
  const isVendor = role === 'VENDOR';
  // vendors and the warehouse talk about GRNs rather than "received"
  const grnWords = isVendor || role === 'WAREHOUSE';
  const canGrn = role === 'ADMIN' || role === 'WAREHOUSE';
  const [d, setD] = useState<Dispatch | null>(null);
  const [error, setError] = useState('');
  // the warehouse's count per item, prefilled with what the vendor says it sent
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = () =>
    api<{ dispatch: Dispatch }>(`/dispatches/${id}`)
      .then((r) => {
        setD(r.dispatch);
        // a live reload must not wipe the quantities the warehouse is in the middle of typing
        setCounts((typed) => (Object.keys(typed).length ? typed : Object.fromEntries(r.dispatch.lines.map((l) => [l.allocationId, String(l.dispatched)]))));
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load the dispatch'));

  useEffect(() => {
    setCounts({});
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useLive(load);

  if (!d) return error ? <div className="alert">{error}</div> : <div className="splash">Loading…</div>;

  const grnOpen = canGrn && d.status === 'IN_TRANSIT';
  const countOf = (l: Line) => Number(counts[l.allocationId]) || 0;
  const over = d.lines.find((l) => countOf(l) > l.dispatched);
  const sent = d.lines.reduce((n, l) => n + l.dispatched, 0);
  const counted = d.lines.reduce((n, l) => n + (grnOpen ? countOf(l) : l.received ?? 0), 0);

  async function saveGrn() {
    setBusy(true);
    setError('');
    try {
      await api(`/dispatches/${id}/grn`, { body: { note, lines: d!.lines.map((l) => ({ allocationId: l.allocationId, receivedQty: countOf(l) })) } });
      setConfirming(false);
      await load();
    } catch (e) {
      setConfirming(false);
      setError(e instanceof Error ? e.message : 'Could not save the GRN');
    } finally {
      setBusy(false);
    }
  }

  const facts: [string, ReactNode][] = [
    ['Vendor', d.vendor.name],
    ['From warehouse', d.vendor.warehouseName],
    ['Challan / invoice no.', d.challanNo],
    ['Invoice', (
      <button type="button" className="table-action" onClick={() => void downloadFile(`/dispatches/${d.id}/invoice`, d.invoiceFileName || `INV-${d.number}.pdf`).catch((e) => setError(e instanceof Error ? e.message : 'Could not download invoice'))}>
        Download invoice{d.invoiceFileName ? ` (${d.invoiceFileName})` : ''}
      </button>
    )],
    ['Vehicle / LR', d.vehicleNo],
    ['Sent', formatDate(d.dispatchedAt)],
    ['Note', d.note],
    ['GRN', d.grn?.number ?? null],
    [grnWords ? 'GRN date' : 'Received', d.grn ? formatDateTime(d.grn.receivedAt) : null],
    ['GRN note', d.grn?.note ?? null],
  ];

  return (
    <>
      {isVendor ? <BackLink to={`/dispatches/po/${d.purchaseOrder.id}`}>{d.purchaseOrder.number}</BackLink> : <BackLink to="/dispatches">Inward</BackLink>}
      <header className="page-head tone-teal">
        <h1 className="po-title">
          {d.number}
          <DispatchStatus status={d.status} large />
        </h1>
        <p>
          Against {role === 'WAREHOUSE' ? d.purchaseOrder.number : <Link to={`/purchase-orders/${d.purchaseOrder.id}`}>{d.purchaseOrder.number}</Link>}
          {!isVendor && role !== 'WAREHOUSE' && (
            <>
              {' '}· sales order <Link to={`/sales-orders/${d.salesOrder.id}`}>{d.salesOrder.poNo}</Link>
            </>
          )}
        </p>
      </header>

      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}

      <div className="card po-facts">
        {facts.filter(([label, value]) => value || !['Note', 'Invoice', 'GRN', 'Received', 'GRN date', 'GRN note'].includes(label)).map(([label, value]) => (
          <div key={label}>
            <div className="po-fact-label">{label}</div>
            <div>{value || '—'}</div>
          </div>
        ))}
      </div>

      {grnOpen && <p className="muted" style={{ margin: '24px 0 10px' }}>Count what arrived and enter it under {grnWords ? 'GRN qty' : 'Received'}. Anything short or damaged goes back to outstanding with the vendor.</p>}

      <div className="card table-wrap" style={{ marginTop: grnOpen ? 0 : 24 }}>
        <table className="dense cards">
          <thead>
            <tr>
              <th>SKU</th>
              <th>ASIN</th>
              <th>Item name</th>
              <th>PO qty</th>
              <th>Sent</th>
              <th>{grnWords ? 'GRN qty' : 'Received'}</th>
              <th>Short</th>
              <th>PO outstanding</th>
            </tr>
          </thead>
          <tbody>
            {d.lines.map((l) => {
              const got = grnOpen ? countOf(l) : l.received;
              const short = got === null ? null : l.dispatched - got;
              return (
                <tr key={l.allocationId}>
                  <td style={{ fontWeight: 500 }}>{l.sku}</td>
                  <td className="muted">{l.asin ?? '—'}</td>
                  <td className="muted" title={l.title ?? undefined} style={{ maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis' }}>{l.title ?? '—'}</td>
                  <td>{l.ordered}</td>
                  <td>{l.dispatched}</td>
                  <td>
                    {grnOpen ? (
                      <input
                        className="input"
                        type="number"
                        min={0}
                        max={l.dispatched}
                        aria-label={`Units of ${l.sku} received`}
                        style={{ width: 90, textAlign: 'right' }}
                        value={counts[l.allocationId] ?? ''}
                        onChange={(e) => setCounts({ ...counts, [l.allocationId]: e.target.value })}
                      />
                    ) : (
                      got ?? '—'
                    )}
                  </td>
                  <td>{short ? <strong style={{ color: 'var(--danger, #b91c1c)' }}>{short}</strong> : <span className="muted">{short === null ? '—' : 0}</span>}</td>
                  <td>{l.outstanding}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="card po-totals">
        <div>
          <span>Units sent</span>
          <strong>{sent}</strong>
        </div>
        <div>
          <span>{grnOpen ? 'Counted' : grnWords ? 'GRN qty' : 'Units received'}</span>
          <strong>{d.status === 'RECEIVED' || grnOpen ? counted : '—'}</strong>
        </div>
        <div className="po-grand">
          <span>Short</span>
          <strong>{d.status === 'RECEIVED' || grnOpen ? sent - counted : '—'}</strong>
        </div>
      </div>

      {grnOpen && (
        <div style={{ marginTop: 20 }}>
          <div className="field" style={{ marginBottom: 14, maxWidth: 520 }}>
            <label htmlFor="grn-note">GRN note</label>
            <input id="grn-note" className="input" placeholder="e.g. 2 cartons damaged" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          {over && <div className="alert" style={{ marginBottom: 14 }}>{over.sku}: received cannot be more than the {over.dispatched} sent.</div>}
          <button className="btn" disabled={!!over} onClick={() => setConfirming(true)}>
            Save GRN
          </button>
        </div>
      )}

      {confirming && (
        <Modal title={`GRN ${d.number}?`} onClose={() => setConfirming(false)}>
          <p className="muted" style={{ marginBottom: 20 }}>
            {counted} of {sent} units received{sent - counted ? `; ${sent - counted} short will stay outstanding with ${d.vendor.name}` : ''}. A GRN cannot be changed once saved.
          </p>
          <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}>
            <button className="btn" disabled={busy} onClick={saveGrn}>
              {busy ? 'Saving…' : 'Save GRN'}
            </button>
            <button type="button" className="btn btn-danger" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
