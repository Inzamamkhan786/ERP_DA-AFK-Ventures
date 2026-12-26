import { Fragment, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, downloadFile } from '../lib/api';
import { useLive } from '../lib/live';
import { formatDate } from '../lib/dates';
import { DispatchStatus, PoStatus, type DispatchStatusValue, type PoStatusValue } from '../components/PoStatus';
import { Modal } from '../components/Modal';
import { ReceiptProgress, TableLoading } from '../components/TableFeedback';
import { poDeadline } from '../lib/tat';
import { InwardReport } from './InwardReport';

interface PoRow {
  id: string;
  number: string;
  status: PoStatusValue;
  tatDays: number | null;
  salesOrder: { id: string; poNo: string; expectedDate: string | null };
  units: number;
  dispatched: number;
  received: number;
  inTransit: number;
  dispatches: number;
}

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

interface PoDetail {
  id: string;
  number: string;
  lines: Line[];
  dispatches: {
    id: string;
    number: string;
    status: DispatchStatusValue;
    invoiceFileName: string | null;
    dispatchedAt: string;
    units: number;
    grn: { units: number } | null;
  }[];
}

interface DispatchRecord {
  id: string;
  number: string;
  status: DispatchStatusValue;
  invoiceFileName: string | null;
  dispatchedAt: string;
  purchaseOrder: { id: string; number: string };
  units: number;
  grn: { units: number } | null;
}

/** Units the warehouse counted short at GRN. Unknown until the GRN is done. */
function shortQty(dispatch: { units: number; grn: { units: number } | null }) {
  if (!dispatch.grn) return null;
  return Math.max(dispatch.units - dispatch.grn.units, 0);
}

function ShortCell({ dispatch }: { dispatch: { units: number; grn: { units: number } | null } }) {
  const short = shortQty(dispatch);
  if (short === null) return <span className="muted">—</span>;
  return short ? <span className="short-pill">{short}</span> : <span className="muted">0</span>;
}

type View = 'open' | 'done' | 'all' | 'records';
type Pending = { kind: 'one' | 'all'; orders: { po: PoRow; units: number; lines: { allocationId: string; qty: number }[] }[] };

const ACCEPTED = new Set<PoStatusValue>(['ACCEPTED', 'PART_RECEIVED', 'RECEIVED']);
const leftToSend = (r: PoRow) => Math.max(r.units - r.received - r.inTransit, 0);

function quantity(value: string | undefined) {
  if (value === undefined || value.trim() === '') return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : NaN;
}

/** Vendor dispatch page: compact purchase orders that open to enter quantities, one at a time or all together. */
export function VendorDispatches() {
  const [params, setParams] = useSearchParams();
  const reportTab = params.get('tab') === 'report';
  const [rows, setRows] = useState<PoRow[] | null>(null);
  const [records, setRecords] = useState<DispatchRecord[]>([]);
  const [details, setDetails] = useState<Record<string, PoDetail>>({});
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [qty, setQty] = useState<Record<string, string>>({});
  const [view, setView] = useState<View>('open');
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ id: string; number: string; invoiceFileName: string | null }[]>([]);

  const load = () =>
    Promise.all([
      api<{ purchaseOrders: PoRow[] }>('/vendor-pos'),
      api<{ dispatches: DispatchRecord[] }>('/dispatches'),
    ])
      .then(([pos, dispatches]) => {
        setRows(pos.purchaseOrders.filter((p) => ACCEPTED.has(p.status)));
        setRecords(dispatches.dispatches);
        setError('');
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load purchase orders'));

  useEffect(() => {
    load();
  }, []);
  useLive(load);

  const loadDetail = (id: string) =>
    api<{ purchaseOrder: PoDetail }>(`/vendor-pos/${id}`)
      .then((r) => setDetails((current) => ({ ...current, [id]: r.purchaseOrder })))
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load the purchase order'));

  useEffect(() => {
    open.forEach((id) => { void loadDetail(id); });
    // refresh quantities left to send when dispatches change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  const toggle = (id: string) => {
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else {
        next.add(id);
        void loadDetail(id);
      }
      return next;
    });
  };

  const needle = q.trim().toLowerCase();
  const inView = (r: PoRow, v: View) => v === 'all' || v === 'records' || (v === 'done' ? r.status === 'RECEIVED' : r.status !== 'RECEIVED');
  const shown = useMemo(
    () => (rows ?? []).filter((r) => inView(r, view) && (!needle || [r.number, r.salesOrder.poNo].some((v) => v.toLowerCase().includes(needle)))),
    [rows, view, needle],
  );
  const shownRecords = useMemo(
    () => records.filter((dispatch) => !needle || [dispatch.number, dispatch.purchaseOrder.number].some((value) => value.toLowerCase().includes(needle))),
    [records, needle],
  );
  const countOf = (v: View) => (v === 'records' ? records.length : (rows ?? []).filter((r) => inView(r, v)).length);
  const tabs: [View, string][] = [['open', 'Open orders'], ['done', 'Completed'], ['all', 'All'], ['records', 'Dispatch records']];
  const recordsView = view === 'records';

  const selectionFor = (po: PoRow) => {
    const detail = details[po.id];
    if (!detail) return null;
    const lines = detail.lines
      .filter((line) => line.dispatchable > 0)
      .map((line) => ({ allocationId: line.id, qty: quantity(qty[line.id]), line }));
    return lines;
  };

  const problemFor = (po: PoRow) => {
    const lines = selectionFor(po);
    if (!lines) return null;
    const invalid = lines.find(({ qty: n, line }) => !Number.isInteger(n) || n < 0 || n > line.dispatchable);
    if (invalid) return `${invalid.line.sku}: enter a whole number from 0 to ${invalid.line.dispatchable}.`;
    return null;
  };

  const enteredFor = (po: PoRow) => {
    const lines = selectionFor(po) ?? [];
    const sending = lines.filter((line) => Number.isInteger(line.qty) && line.qty > 0);
    return {
      po,
      units: sending.reduce((n, line) => n + line.qty, 0),
      lines: sending.map(({ allocationId, qty: n }) => ({ allocationId, qty: n })),
    };
  };

  const readyOrders = (rows ?? [])
    .filter((po) => leftToSend(po) > 0 && (po.status === 'ACCEPTED' || po.status === 'PART_RECEIVED'))
    .map(enteredFor)
    .filter((order) => order.units > 0 && !problemFor(order.po));
  const readyUnits = readyOrders.reduce((n, order) => n + order.units, 0);

  const askOne = (po: PoRow) => {
    const problem = problemFor(po);
    if (problem) { setError(problem); return; }
    const order = enteredFor(po);
    if (!order.units) { setError(`Enter the quantity to dispatch for ${po.number}.`); return; }
    setError('');
    setPending({ kind: 'one', orders: [order] });
  };

  const askAll = () => {
    const invalid = (rows ?? []).map(problemFor).find(Boolean);
    if (invalid) { setError(invalid); return; }
    if (!readyOrders.length) { setError('Enter the quantity for at least one purchase order before using Dispatch all.'); return; }
    setError('');
    setPending({ kind: 'all', orders: readyOrders });
  };

  async function confirmDispatch() {
    if (!pending) return;
    setBusy(true);
    setError('');
    try {
      const result = await api<{ dispatches: { id: string; number: string; invoiceFileName: string | null }[] }>('/vendor-pos/dispatch-batch', {
        body: {
          orders: pending.orders.map((order) => ({ vendorPoId: order.po.id, lines: order.lines })),
        },
      });
      const sent = new Set(pending.orders.flatMap((order) => order.lines.map((line) => line.allocationId)));
      setQty((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !sent.has(id))));
      setMade(result.dispatches);
      setNotice(`Dispatched ${pending.orders.length} purchase ${pending.orders.length === 1 ? 'order' : 'orders'}. The invoice for each dispatch is saved.`);
      setPending(null);
      await load();
      await Promise.all([...open].map((id) => loadDetail(id)));
    } catch (e) {
      setPending(null);
      setError(e instanceof Error ? e.message : 'Could not save the dispatch');
    } finally {
      setBusy(false);
    }
  }

  const downloadInvoice = (id: string, name: string | null, number: string) =>
    downloadFile(`/dispatches/${id}/invoice`, name || `INV-${number}.pdf`).catch((e) => setError(e instanceof Error ? e.message : 'Could not download invoice'));

  return (
    <>
      <header className="page-head tone-teal">
        <h1>Dispatches</h1>
        <p>{reportTab
          ? 'Units received at the warehouse on your purchase-order GRNs, and which items those units were.'
          : 'Click a purchase order to enter the quantity to send. Dispatch that order on its own, or use Dispatch all for every order you entered a quantity for. Each dispatch gets an invoice.'}</p>
      </header>

      <div className="tabs" role="tablist" aria-label="Dispatch view" style={{ marginBottom: 18 }}>
        <button type="button" role="tab" aria-selected={!reportTab} className={!reportTab ? 'tab active' : 'tab'} onClick={() => setParams({}, { replace: true })}>
          Dispatches
        </button>
        <button type="button" role="tab" aria-selected={reportTab} className={reportTab ? 'tab active' : 'tab'} onClick={() => setParams({ tab: 'report' }, { replace: true })}>
          Inward report
        </button>
      </div>

      {reportTab ? <InwardReport key="PO" model="PO" embedded /> : (
      <>
      <div className="tabs" role="tablist">
        {tabs.map(([v, label]) => (
          <button key={v} role="tab" aria-selected={view === v} className={view === v ? 'tab active' : 'tab'} onClick={() => setView(v)}>
            {label}{rows ? ` (${countOf(v)})` : ''}
          </button>
        ))}
      </div>

      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}
      {notice && (
        <div className="card" style={{ marginBottom: 18, padding: '12px 16px', display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }} role="status">
          <span>{notice}</span>
          {made.map((dispatch) => (
            <button key={dispatch.id} type="button" className="table-action" onClick={() => void downloadInvoice(dispatch.id, dispatch.invoiceFileName, dispatch.number)}>
              Download invoice {dispatch.number}
            </button>
          ))}
        </div>
      )}

      <div className="list-toolbar">
        <span className="muted">
          {rows ? (recordsView ? `${shownRecords.length} ${shownRecords.length === 1 ? 'dispatch' : 'dispatches'}` : `${shown.length} purchase orders`) : ''}
        </span>
        {!recordsView && (
          <button type="button" className="btn" disabled={busy || !readyOrders.length} onClick={askAll}>
            Dispatch all{readyOrders.length ? ` (${readyOrders.length} ${readyOrders.length === 1 ? 'PO' : 'POs'}, ${readyUnits} units)` : ''}
          </button>
        )}
        <input className="input search-box" type="search" aria-label={recordsView ? 'Search dispatch records' : 'Search purchase orders'} placeholder={recordsView ? 'Search dispatch or PO' : 'Search PO or sales order'} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      {rows === null && !error && <TableLoading label={recordsView ? 'Loading dispatch records…' : 'Loading purchase orders…'} />}
      {rows && !recordsView && (
        <div className="card table-wrap">
          <table className="dense cards">
            <thead>
              <tr>
                <th>Purchase order</th>
                <th>Due by</th>
                <th>Ordered</th>
                <th>GRN qty</th>
                <th>Left to send</th>
                <th>Dispatches</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const left = leftToSend(r);
                const expanded = open.has(r.id);
                const detail = details[r.id];
                const { alert } = poDeadline({ status: r.status, expectedDate: r.salesOrder.expectedDate, tatDays: r.tatDays, leftToSend: left });
                const canSend = left > 0 && (r.status === 'ACCEPTED' || r.status === 'PART_RECEIVED');
                const entered = enteredFor(r).units;
                return (
                  <Fragment key={r.id}>
                    <tr>
                      <td>
                        <button type="button" className="table-action" aria-expanded={expanded} onClick={() => toggle(r.id)} style={{ textAlign: 'left' }}>
                          {expanded ? '−' : '+'} {r.number}
                        </button>
                        <span className="cell-subtext">Sales order {r.salesOrder.poNo}</span>
                        {entered > 0 && <span className="cell-subtext">Sending {entered} units</span>}
                      </td>
                      <td>{alert ? <span className={`tat-pill ${alert.tone}`}>{alert.tone === 'idle' ? `${alert.text} · all sent` : alert.text}</span> : <span className="muted">—</span>}</td>
                      <td>{r.units}</td>
                      <td><ReceiptProgress received={r.received} total={r.units} /></td>
                      <td>{left ? <strong>{left}</strong> : <span className="muted">0</span>}</td>
                      <td>
                        {r.dispatches || <span className="muted">0</span>}
                        {r.inTransit > 0 && <span className="cell-subtext">{r.inTransit} on the way</span>}
                      </td>
                      <td><PoStatus status={r.status} /></td>
                    </tr>
                    {expanded && (
                      <tr>
                        <td colSpan={7} style={{ background: 'var(--bg-hover, transparent)' }}>
                          {!detail && <span className="muted">Loading items…</span>}
                          {detail && (
                            <div style={{ padding: '6px 0 10px' }}>
                              <table className="dense">
                                <thead>
                                  <tr>
                                    <th>SKU</th>
                                    <th>ASIN</th>
                                    <th>Ordered</th>
                                    <th>Left to send</th>
                                    <th style={{ width: 130 }}>Quantity to send</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {detail.lines.map((line) => (
                                    <tr key={line.id}>
                                      <td>
                                        <strong>{line.sku}</strong>
                                        {line.title && <span className="cell-subtext">{line.title}</span>}
                                      </td>
                                      <td className="muted">{line.asin ?? '—'}</td>
                                      <td>{line.qty}</td>
                                      <td>{line.dispatchable}</td>
                                      <td>
                                        {line.dispatchable > 0 && canSend ? (
                                          <input
                                            className="input"
                                            type="number"
                                            min={0}
                                            max={line.dispatchable}
                                            step={1}
                                            inputMode="numeric"
                                            aria-label={`Quantity of ${line.sku} to send`}
                                            placeholder="0"
                                            style={{ width: 100, textAlign: 'right' }}
                                            value={qty[line.id] ?? ''}
                                            onChange={(e) => setQty((current) => ({ ...current, [line.id]: e.target.value }))}
                                          />
                                        ) : <span className="muted">—</span>}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 12 }}>
                                {canSend && (
                                  <button type="button" className="btn" disabled={busy || entered <= 0} onClick={() => askOne(r)}>
                                    Dispatch {r.number}{entered > 0 ? ` (${entered} units)` : ''}
                                  </button>
                                )}
                                {!canSend && <span className="muted">Nothing is left to send on this purchase order.</span>}
                                <Link className="record-link" to={`/dispatches/po/${r.id}`}>View dispatch records</Link>
                              </div>
                              {!!detail.dispatches.length && (
                                <div style={{ marginTop: 14 }}>
                                  <strong>Dispatches and invoices</strong>
                                  <table className="dense" style={{ marginTop: 6 }}>
                                    <thead>
                                      <tr>
                                        <th>Dispatch</th>
                                        <th>Sent</th>
                                        <th>Units</th>
                                        <th>GRN qty</th>
                                        <th>Short</th>
                                        <th>Status</th>
                                        <th>Invoice</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {[...detail.dispatches].reverse().map((dispatch) => (
                                        <tr key={dispatch.id}>
                                          <td><Link className="record-link" to={`/dispatches/${dispatch.id}`}>{dispatch.number}</Link></td>
                                          <td>{formatDate(dispatch.dispatchedAt)}</td>
                                          <td>{dispatch.units}</td>
                                          <td>{dispatch.grn ? dispatch.grn.units : <span className="muted">—</span>}</td>
                                          <td><ShortCell dispatch={dispatch} /></td>
                                          <td><DispatchStatus status={dispatch.status} /></td>
                                          <td>
                                            <button type="button" className="table-action" onClick={() => void downloadInvoice(dispatch.id, dispatch.invoiceFileName, dispatch.number)}>
                                              Download invoice
                                            </button>
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
              {!shown.length && (
                <tr>
                  <td colSpan={7} className="muted">
                    {needle ? 'No purchase orders match your search.' : view === 'done' ? 'No purchase order is fully delivered yet.' : 'No accepted purchase orders yet. Accept a purchase order to start dispatching.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {rows && recordsView && (
        <div className="card table-wrap">
          <table className="dense cards">
            <thead>
              <tr>
                <th>Dispatch</th>
                <th>Purchase order</th>
                <th>Sent</th>
                <th>Units</th>
                <th>GRN qty</th>
                <th>Short</th>
                <th>Status</th>
                <th>Invoice</th>
              </tr>
            </thead>
            <tbody>
              {shownRecords.map((dispatch) => (
                <tr key={dispatch.id}>
                  <td><Link className="record-link" to={`/dispatches/${dispatch.id}`}>{dispatch.number}</Link></td>
                  <td>{dispatch.purchaseOrder.number}</td>
                  <td>{formatDate(dispatch.dispatchedAt)}</td>
                  <td>{dispatch.units}</td>
                  <td>{dispatch.grn ? dispatch.grn.units : <span className="muted">—</span>}</td>
                  <td><ShortCell dispatch={dispatch} /></td>
                  <td><DispatchStatus status={dispatch.status} /></td>
                  <td>
                    <button type="button" className="table-action" onClick={() => void downloadInvoice(dispatch.id, dispatch.invoiceFileName, dispatch.number)}>
                      Download invoice
                    </button>
                  </td>
                </tr>
              ))}
              {!shownRecords.length && <tr><td colSpan={8} className="muted">{needle ? 'No dispatch records match your search.' : 'No dispatches yet.'}</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      </>
      )}

      {pending && (
        <Modal title={pending.kind === 'all' ? 'Dispatch all selected purchase orders?' : `Dispatch ${pending.orders[0].po.number}?`} onClose={() => !busy && setPending(null)}>
          <p className="muted" style={{ marginBottom: 12 }}>
            {pending.orders.reduce((n, order) => n + order.units, 0)} units will be sent to the DA AFK main warehouse. An invoice is generated for each dispatch.
          </p>
          <ul style={{ margin: '0 0 18px', paddingLeft: 18 }}>
            {pending.orders.map((order) => (
              <li key={order.po.id}>{order.po.number}: {order.units} units</li>
            ))}
          </ul>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => setPending(null)}>Cancel</button>
            <button type="button" className="btn" disabled={busy} onClick={() => void confirmDispatch()}>{busy ? 'Dispatching…' : 'Confirm dispatch'}</button>
          </div>
        </Modal>
      )}
    </>
  );
}
