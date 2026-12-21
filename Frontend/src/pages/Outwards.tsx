import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { formatDate } from '../lib/dates';
import { useLive } from '../lib/live';
import { useAuth } from '../auth/AuthContext';
import { Modal } from '../components/Modal';
import { TableLoading } from '../components/TableFeedback';

interface OutwardRow {
  id: string;
  number: string;
  challanNo: string | null;
  vehicleNo: string | null;
  sentAt: string;
  salesOrder: { id: string; poNo: string };
  units: number;
  lineCount: number;
}

interface ReadyLine {
  id: string;
  sku: string;
  asin: string | null;
  title: string | null;
  ordered: number;
  outwarded: number;
  remaining: number;
  warehouseReservedQty: number;
  warehouseQty: number;
  available: number;
}

interface ReadyOrder {
  id: string;
  poNo: string;
  confirmedAt: string | null;
  availableUnits: number;
  lineCount: number;
  lines: ReadyLine[];
}

export function Outwards() {
  const role = useAuth().user?.role;
  const canCreate = role === 'WAREHOUSE';
  const navigate = useNavigate();
  const [rows, setRows] = useState<OutwardRow[] | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const [ready, setReady] = useState<ReadyOrder[] | null>(null);
  const [orderId, setOrderId] = useState('');
  const [challanNo, setChallanNo] = useState('');
  const [vehicleNo, setVehicleNo] = useState('');
  const [note, setNote] = useState('');
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');

  const load = () =>
    api<{ outwards: OutwardRow[] }>('/outwards')
      .then((r) => { setRows(r.outwards); setError(''); })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load outwards'));

  useEffect(() => { load(); }, []);
  useLive(load);

  const needle = q.trim().toLowerCase();
  const shown = useMemo(() => {
    const list = rows ?? [];
    if (!needle) return list;
    return list.filter((r) =>
      [r.number, r.salesOrder.poNo, r.challanNo ?? '', r.vehicleNo ?? ''].some((v) => v.toLowerCase().includes(needle)),
    );
  }, [rows, needle]);

  const selected = ready?.find((o) => o.id === orderId) ?? null;

  async function openCreate() {
    setCreating(true);
    setFormError('');
    setOrderId('');
    setChallanNo('');
    setVehicleNo('');
    setNote('');
    setCounts({});
    setReady(null);
    try {
      const r = await api<{ salesOrders: ReadyOrder[] }>('/outwards/ready');
      setReady(r.salesOrders);
      if (r.salesOrders[0]) {
        setOrderId(r.salesOrders[0].id);
        setCounts(Object.fromEntries(r.salesOrders[0].lines.map((l) => [l.id, String(l.available)])));
      }
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Could not load sales orders ready to share');
    }
  }

  function pickOrder(id: string) {
    setOrderId(id);
    const order = ready?.find((o) => o.id === id);
    setCounts(Object.fromEntries((order?.lines ?? []).map((l) => [l.id, String(l.available)])));
  }

  async function submit() {
    if (!selected || busy) return;
    const lines = selected.lines
      .map((l) => ({ lineId: l.id, qty: Number(counts[l.id]) || 0 }))
      .filter((l) => l.qty > 0);
    if (!lines.length) {
      setFormError('Enter at least one quantity to share to Cocoblue');
      return;
    }
    const over = selected.lines.find((l) => (Number(counts[l.id]) || 0) > l.available);
    if (over) {
      setFormError(`${over.sku}: cannot share more than the ${over.available} available`);
      return;
    }
    setBusy(true);
    setFormError('');
    try {
      const made = await api<{ id: string; number: string }>('/outwards', {
        body: { salesOrderId: selected.id, challanNo, vehicleNo, note, lines },
      });
      setCreating(false);
      await load();
      navigate(`/outwards/${made.id}`);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Could not save outward GRN');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <header className="page-head tone-teal">
        <h1>Outward (GRN)</h1>
        <p>{canCreate
          ? 'Share stock from the DA AFK main warehouse to Cocoblue against a confirmed sales order. Leftover stock stays for the next segregation.'
          : 'Outward GRNs created by the warehouse when stock is shared from DA AFK to Cocoblue.'}</p>
      </header>

      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}

      <div className="list-toolbar">
        <span className="muted">{rows ? `${shown.length} ${shown.length === 1 ? 'outward' : 'outwards'}` : ''}</span>
        <input className="input search-box" type="search" aria-label="Search outwards" placeholder="Search outward, sales order or challan" value={q} onChange={(e) => setQ(e.target.value)} />
        {canCreate && <button type="button" className="btn" onClick={() => void openCreate()}>New outward</button>}
      </div>

      {rows === null && !error && <TableLoading label="Loading outwards…" />}
      {rows && !shown.length && (
        <div className="card empty-list" style={{ marginTop: 16 }}>
          {needle ? 'No outwards match your search.' : canCreate ? 'No outward GRNs yet. After inward GRN, share units to Cocoblue here.' : 'No outward GRNs yet. The warehouse creates them after inward GRN.'}
        </div>
      )}
      {!!shown.length && (
        <div className="card table-wrap" style={{ marginTop: 16 }}>
          <table className="dense cards">
            <thead>
              <tr>
                <th>Outward</th>
                <th>Sales order</th>
                <th>Sent</th>
                <th>Challan</th>
                <th>Vehicle / LR</th>
                <th>Units</th>
                <th>SKUs</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id}>
                  <td><Link className="record-link" to={`/outwards/${r.id}`}>{r.number}</Link></td>
                  <td>{role === 'WAREHOUSE' ? r.salesOrder.poNo : <Link className="record-link" to={`/sales-orders/${r.salesOrder.id}`}>{r.salesOrder.poNo}</Link>}</td>
                  <td>{formatDate(r.sentAt)}</td>
                  <td className="muted">{r.challanNo ?? '—'}</td>
                  <td className="muted">{r.vehicleNo ?? '—'}</td>
                  <td>{r.units}</td>
                  <td>{r.lineCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {creating && (
        <Modal title="New outward GRN to Cocoblue" onClose={() => { if (!busy) setCreating(false); }}>
          {formError && <div className="alert" style={{ marginBottom: 14 }}>{formError}</div>}
          {ready === null ? (
            <p className="muted">Loading sales orders…</p>
          ) : !ready.length ? (
            <p className="muted">No confirmed sales order has warehouse stock ready to share yet. Complete an inward GRN first, or wait until stock is reserved on segregation.</p>
          ) : (
            <div className="stack">
              <div className="field">
                <label htmlFor="out-so">Sales order (Cocoblue)</label>
                <select id="out-so" className="input" value={orderId} onChange={(e) => pickOrder(e.target.value)}>
                  {ready.map((o) => (
                    <option key={o.id} value={o.id}>{o.poNo} · {o.availableUnits} units ready · {o.lineCount} SKUs</option>
                  ))}
                </select>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className="field">
                  <label htmlFor="out-challan">Challan / invoice no.</label>
                  <input id="out-challan" className="input" value={challanNo} onChange={(e) => setChallanNo(e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="out-vehicle">Vehicle / LR</label>
                  <input id="out-vehicle" className="input" value={vehicleNo} onChange={(e) => setVehicleNo(e.target.value)} />
                </div>
              </div>
              <div className="field">
                <label htmlFor="out-note">Note</label>
                <input id="out-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
              </div>
              {selected && (
                <div className="card table-wrap">
                  <table className="dense">
                    <thead>
                      <tr>
                        <th>SKU</th>
                        <th>Ordered</th>
                        <th>Already shared</th>
                        <th>Available</th>
                        <th>Share now</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selected.lines.map((l) => (
                        <tr key={l.id}>
                          <td>
                            <strong>{l.sku}</strong>
                            {l.title && <div className="muted" style={{ fontSize: 12 }}>{l.title}</div>}
                          </td>
                          <td>{l.ordered}</td>
                          <td>{l.outwarded}</td>
                          <td>{l.available}</td>
                          <td>
                            <input
                              className="input"
                              type="number"
                              min={0}
                              max={l.available}
                              style={{ width: 90, textAlign: 'right' }}
                              aria-label={`Share qty for ${l.sku}`}
                              value={counts[l.id] ?? ''}
                              onChange={(e) => setCounts({ ...counts, [l.id]: e.target.value })}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => setCreating(false)}>Cancel</button>
                <button type="button" className="btn" disabled={busy || !selected} onClick={() => void submit()}>
                  {busy ? 'Saving…' : 'Save outward GRN'}
                </button>
              </div>
            </div>
          )}
        </Modal>
      )}
    </>
  );
}
