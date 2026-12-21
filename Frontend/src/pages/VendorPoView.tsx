import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, downloadFile } from '../lib/api';
import { useLive } from '../lib/live';
import { formatDate, formatDateOnly } from '../lib/dates';
import { useAuth } from '../auth/AuthContext';
import { BackLink } from '../components/BackLink';
import { Modal } from '../components/Modal';
import { DispatchModal } from '../components/DispatchModal';
import { poDeadline } from '../lib/tat';
import { DispatchStatus, PoStatus, isOpenPo, type DispatchStatusValue, type PoStatusValue } from '../components/PoStatus';
import { PayStatus, PayUtrModal } from '../components/PayUtrModal';

interface Line {
  id: string;
  sku: string;
  asin: string | null;
  title: string | null;
  hsn: string | null;
  qty: number;
  whRate: number | null;
  amount: number | null;
  received: number;
  inTransit: number;
  outstanding: number;
  dispatchable: number;
}

interface DispatchRow {
  id: string;
  number: string;
  status: DispatchStatusValue;
  challanNo: string | null;
  vehicleNo: string | null;
  note: string | null;
  dispatchedAt: string;
  skus: number;
  units: number;
  claim: number | null;
  payable: number | null;
  paid: number;
  due: number | null;
  payStatus: 'WAITING_GRN' | 'DUE' | 'PART_PAID' | 'PAID';
  payments: { id: string; amount: number; utr: string; paidAt: string; note: string | null }[];
  grn: { id: string; number: string; receivedAt: string; note: string | null; units: number } | null;
}

/** Days a shipment took from the vendor to our GRN, or has been on the way so far. */
function transitOf(d: DispatchRow) {
  const end = d.grn ? Date.parse(d.grn.receivedAt) : Date.now();
  const days = Math.max(0, Math.floor((end - Date.parse(d.dispatchedAt)) / 86_400_000));
  const text = days === 0 ? 'same day' : `${days} ${days === 1 ? 'day' : 'days'}`;
  return d.grn ? text : `${days === 0 ? 'today' : text} so far`;
}

interface Po {
  id: string;
  number: string;
  status: PoStatusValue;
  raisedAt: string | null;
  acceptedAt: string | null;
  createdAt: string;
  salesOrder: { id: string; poNo: string };
  vendor: { id: string; name: string; warehouseName: string | null; phone: string | null; gstin: string | null; gstPercent: number | null; poChannel: string | null; tatDays: number | null };
  expectedDate: string | null;
  lines: Line[];
  totals: { units: number; subtotal: number | null; gstPercent: number | null; gst: number | null; total: number | null };
  money: { poValue: number | null; receivedValue: number | null; paid: number; due: number | null };
  dispatches: DispatchRow[];
  ppoEnabled?: boolean;
}

const money = (n: number | null) => (n === null ? '—' : n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

export function VendorPoView() {
  const { id } = useParams();
  const navigate = useNavigate();
  const role = useAuth().user?.role;
  const isVendor = role === 'VENDOR';
  const canRaise = role === 'ADMIN';
  const canPay = role === 'ADMIN' || role === 'ACCOUNTS';
  // the vendor sends its own dispatches; our team can record one for a vendor that does not use its login
  const canDispatch = isVendor || role === 'ADMIN' || role === 'PURCHASE';
  const [po, setPo] = useState<Po | null>(null);
  const [dispatching, setDispatching] = useState(false);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState<'raise' | 'accept' | null>(null);
  const [acceptQty, setAcceptQty] = useState<Record<string, string>>({});
  const [acceptReason, setAcceptReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<'items' | 'dispatches'>('items');
  const [paying, setPaying] = useState<DispatchRow | null>(null);

  const load = () =>
    api<{ purchaseOrder: Po }>(`/vendor-pos/${id}`)
      .then((r) => setPo(r.purchaseOrder))
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load the purchase order'));

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useLive(load);

  async function act(action: 'raise' | 'accept') {
    setBusy(true);
    setError('');
    try {
      const partial = action === 'accept' && po && po.ppoEnabled === false;
      const body = partial
        ? {
            lines: po.lines.map((line) => ({ allocationId: line.id, acceptedQty: Number(acceptQty[line.id] ?? line.qty) })),
            reason: acceptReason,
          }
        : {};
      await api(`/vendor-pos/${id}/${action}`, { method: 'POST', body });
      setConfirming(null);
      try {
        const r = await api<{ purchaseOrder: Po }>(`/vendor-pos/${id}`);
        setPo(r.purchaseOrder);
      } catch {
        // a vendor who accepts zero units has no purchase order left to open
        navigate('/purchase-orders');
      }
    } catch (e) {
      setConfirming(null);
      setError(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  if (!po) return error ? <div className="alert">{error}</div> : <div className="splash">Loading…</div>;

  const { vendor, totals } = po;
  // received / outstanding only mean something once the vendor has accepted
  const tracking = po.status !== 'DRAFT' && po.status !== 'RAISED';
  const leftToDispatch = po.lines.reduce((n, l) => n + l.dispatchable, 0);
  // expected delivery minus TAT, green / yellow / red as it nears until everything has been dispatched
  const deadline = poDeadline({ status: po.status, expectedDate: po.expectedDate, tatDays: vendor.tatDays, leftToSend: leftToDispatch });
  const pill = deadline.alert && <span className={`tat-pill ${deadline.alert.tone}`}>{deadline.alert.tone === 'idle' ? `${deadline.alert.text} · all sent` : deadline.alert.text}</span>;
  const facts: [string, ReactNode][] = [
    ['Vendor', vendor.name],
    ['Warehouse', vendor.warehouseName],
    ['GSTIN', vendor.gstin],
    ['Phone', vendor.phone],
    ['PO channel', vendor.poChannel],
    ['Expected delivery', po.expectedDate ? formatDateOnly(po.expectedDate) : null],
    ['TAT', vendor.tatDays === null ? null : `${vendor.tatDays} ${vendor.tatDays === 1 ? 'day' : 'days'}`],
    ['Due by', pill],
    ['Created', formatDate(po.createdAt)],
    ['Raised', po.raisedAt ? formatDate(po.raisedAt) : null],
    ['Accepted', po.acceptedAt ? formatDate(po.acceptedAt) : null],
  ];

  return (
    <>
      <BackLink to="/purchase-orders">Purchase Orders</BackLink>
      <header className="page-head tone-violet">
        <h1 className="po-title">
          {po.number}
          <PoStatus status={po.status} large />
        </h1>
        <p>
          {isVendor ? 'Purchase order raised to you' : (
            <>
              {vendor.name} · from sales order <Link to={`/sales-orders/${po.salesOrder.id}`}>{po.salesOrder.poNo}</Link>
            </>
          )}
        </p>
      </header>

      <div className="no-print" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 20 }}>
        {canRaise && po.status === 'DRAFT' && (
          <button className="btn" onClick={() => setConfirming('raise')}>
            Raise PO
          </button>
        )}
        {isVendor && po.status === 'RAISED' && (
          <button className="btn" onClick={() => {
            setAcceptQty(Object.fromEntries(po.lines.map((line) => [line.id, String(line.qty)])));
            setAcceptReason('');
            setConfirming('accept');
          }}>
            Accept PO
          </button>
        )}
        {isVendor && tracking && (
          <Link className="btn" to={`/dispatches/po/${po.id}`}>
            {isOpenPo(po.status) && leftToDispatch > 0 ? 'Dispatch goods' : 'View dispatches'}
          </Link>
        )}
        {!isVendor && canDispatch && isOpenPo(po.status) && leftToDispatch > 0 && (
          <button className="btn" onClick={() => setDispatching(true)}>
            Dispatch goods
          </button>
        )}
        <button className="btn btn-quiet" onClick={() => downloadFile(`/vendor-pos/${po.id}/download`, `${po.number}-${vendor.name}.xlsx`).catch((e) => setError(e.message))}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />
          </svg>
          Download Excel
        </button>
        <button className="btn btn-quiet" onClick={() => window.print()}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M7 9V3h10v6M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2M7 14h10v7H7z" />
          </svg>
          Print
        </button>
      </div>
      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}

      {confirming && (
        <Modal title={confirming === 'raise' ? `Raise ${po.number}?` : `Accept ${po.number}?`} onClose={() => setConfirming(null)}>
          {confirming === 'accept' && po.ppoEnabled === false ? (
            <div className="stack" style={{ marginBottom: 20 }}>
              <p className="muted">Enter how many units you can supply. Anything you leave goes to another vendor.</p>
              {po.lines.map((line) => (
                <label key={line.id} className="field">
                  <span>{line.sku} · up to {line.qty}</span>
                  <input className="input" type="number" min={0} max={line.qty} value={acceptQty[line.id] ?? String(line.qty)} onChange={(e) => setAcceptQty((cur) => ({ ...cur, [line.id]: e.target.value }))} />
                </label>
              ))}
              <label className="field">
                <span>Reason, if you cannot supply everything</span>
                <input className="input" value={acceptReason} onChange={(e) => setAcceptReason(e.target.value)} />
              </label>
            </div>
          ) : (
            <p className="muted" style={{ marginBottom: 20 }}>
              {confirming === 'raise'
                ? `${vendor.name} will be able to see this purchase order in their login and accept it.`
                : `You confirm that you will supply all ${totals.units} units on this purchase order.`}
            </p>
          )}
          <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}>
            <button className="btn" disabled={busy} onClick={() => act(confirming)}>
              {confirming === 'raise' ? 'Raise PO' : 'Accept PO'}
            </button>
            <button type="button" className="btn btn-danger" onClick={() => setConfirming(null)}>
              Cancel
            </button>
          </div>
        </Modal>
      )}

      {dispatching && (
        <DispatchModal
          po={po}
          onClose={() => setDispatching(false)}
          onDone={async () => {
            setDispatching(false);
            await load();
          }}
        />
      )}

      {paying?.grn && paying.due !== null && (
        <PayUtrModal
          grnId={paying.grn.id}
          grnNumber={paying.grn.number}
          vendorName={vendor.name}
          due={paying.due}
          onClose={() => setPaying(null)}
          onDone={async () => {
            setPaying(null);
            await load();
          }}
        />
      )}

      <div className="card po-facts">
        {facts.filter(([label, value]) => value || !['Raised', 'Accepted', 'Raise by'].includes(label)).map(([label, value]) => (
          <div key={label}>
            <div className="po-fact-label">{label}</div>
            <div>{value || '—'}</div>
          </div>
        ))}
      </div>

      {tracking && (
        <div className="tabs no-print" role="tablist" style={{ marginTop: 24 }}>
          <button role="tab" aria-selected={tab === 'items'} className={tab === 'items' ? 'tab active' : 'tab'} onClick={() => setTab('items')}>
            Items ({po.lines.length})
          </button>
          <button role="tab" aria-selected={tab === 'dispatches'} className={tab === 'dispatches' ? 'tab active' : 'tab'} onClick={() => setTab('dispatches')}>
            Dispatches ({po.dispatches.length})
          </button>
        </div>
      )}

      {/* the items always print, whichever tab is open */}
      <div className={tracking && tab !== 'items' ? 'print-only' : undefined}>
      <div className="card table-wrap" style={{ marginTop: tracking ? 0 : 24 }}>
        <table className="dense cards">
          <thead>
            <tr>
              <th>SKU</th>
              <th>ASIN</th>
              <th>Item name</th>
              {!tracking && <th>HSN</th>}
              <th>Qty</th>
              {tracking && <th>{isVendor ? 'GRN qty' : 'Received'}</th>}
              {tracking && <th>In transit</th>}
              {tracking && <th>Outstanding</th>}
              <th>Wh TP (₹)</th>
              <th>Amount (₹)</th>
            </tr>
          </thead>
          <tbody>
            {po.lines.map((l) => (
              <tr key={l.id}>
                <td style={{ fontWeight: 500 }}>{l.sku}</td>
                <td className="muted">{l.asin ?? '—'}</td>
                <td className="muted" title={l.title ?? undefined} style={{ maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis' }}>{l.title ?? '—'}</td>
                {!tracking && <td className="muted">{l.hsn ?? '—'}</td>}
                <td>{l.qty}</td>
                {tracking && <td>{l.received}</td>}
                {tracking && <td className="muted">{l.inTransit || '—'}</td>}
                {tracking && <td>{l.outstanding ? <strong>{l.outstanding}</strong> : <span className="muted">0</span>}</td>}
                <td>{money(l.whRate)}</td>
                <td>{money(l.amount)}</td>
              </tr>
            ))}
            {!po.lines.length && (
              <tr>
                <td colSpan={tracking ? 8 : 7} className="muted">
                  No lines on this purchase order.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="card po-totals">
        <div>
          <span>Total units</span>
          <strong>{totals.units}</strong>
        </div>
        <div>
          <span>Subtotal</span>
          <strong>₹{money(totals.subtotal)}</strong>
        </div>
        <div>
          <span>{totals.gstPercent === null ? 'GST' : `GST @ ${totals.gstPercent}%`}</span>
          <strong>{totals.gst === null ? '—' : `₹${money(totals.gst)}`}</strong>
        </div>
        <div className="po-grand">
          <span>PO value</span>
          <strong>₹{money(totals.total)}</strong>
        </div>
      </div>
      {tracking && (
        <div className="money-strip">
          <div className="card">
            <span>PO value</span>
            <strong>₹{money(po.money.poValue)}</strong>
          </div>
          <div className="card">
            <span>Received (GRN)</span>
            <strong>₹{money(po.money.receivedValue)}</strong>
          </div>
          <div className="card">
            <span>Paid</span>
            <strong>₹{money(po.money.paid)}</strong>
          </div>
          <div className="card">
            <span>Balance due</span>
            <strong>₹{money(po.money.due)}</strong>
          </div>
        </div>
      )}
      </div>

      {tracking && tab === 'dispatches' && (
        <section className="no-print">
          <div className="card table-wrap">
            <table className="cards nowrap">
              <thead>
                <tr>
                  <th>Dispatch</th>
                  <th>Sent</th>
                  <th>Challan</th>
                  <th>SKUs</th>
                  <th>Units sent</th>
                  <th>{isVendor ? 'GRN qty' : 'Received'}</th>
                  <th>Short</th>
                  <th>Transit</th>
                  <th>GRN</th>
                  <th>Status</th>
                  <th>Payable (₹)</th>
                  <th>Paid (₹)</th>
                  <th>UTR</th>
                  <th>Payment</th>
                  {canPay && <th>Action</th>}
                </tr>
              </thead>
              <tbody>
                {po.dispatches.map((d) => {
                  const short = d.grn ? d.units - d.grn.units : null;
                  const note = [d.note, d.grn?.note ? `GRN: ${d.grn.note}` : null].filter(Boolean).join(' · ');
                  return (
                    <tr key={d.id}>
                      <td>
                        <Link className="record-link" to={`/dispatches/${d.id}`}>{d.number}</Link>
                        {note && <span className="cell-subtext" title={note} style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis' }}>{note}</span>}
                      </td>
                      <td className="muted">{formatDate(d.dispatchedAt)}</td>
                      <td className="muted">{d.challanNo ?? '—'}</td>
                      <td>{d.skus}</td>
                      <td>{d.units}</td>
                      <td>{d.grn ? d.grn.units : '—'}</td>
                      <td>{short ? <span className="short-pill">{short}</span> : <span className="muted">{short === null ? '—' : 0}</span>}</td>
                      <td className="muted">{transitOf(d)}</td>
                      <td className="muted">{d.grn ? <>{d.grn.number}<span className="cell-subtext">{formatDate(d.grn.receivedAt)}</span></> : '—'}</td>
                      <td><DispatchStatus status={d.status} /></td>
                      <td>{d.payStatus === 'WAITING_GRN' ? <span className="muted" title={d.claim === null ? undefined : `Claim ₹${money(d.claim)}`}>Waiting</span> : money(d.payable)}</td>
                      <td>{d.grn ? money(d.paid) : '—'}</td>
                      <td className="muted">{d.payments.length ? d.payments.map((p) => p.utr).join(', ') : '—'}</td>
                      <td><PayStatus status={d.payStatus} /></td>
                      {canPay && (
                        <td>
                          {d.grn && d.due && d.due > 0 ? (
                            <button type="button" className="btn btn-sm" onClick={() => setPaying(d)}>Record UTR</button>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
                {!po.dispatches.length && (
                  <tr>
                    <td colSpan={canPay ? 15 : 14} className="muted">Nothing has been dispatched on this purchase order yet.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
