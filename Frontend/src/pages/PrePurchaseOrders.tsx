import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { api } from '../lib/api';
import { formatDate } from '../lib/dates';
import { useLive } from '../lib/live';
import { warehouseLabel, type PoLine, type PoVendorOption } from '../lib/types';
import { Modal } from '../components/Modal';
import { TableLoading } from '../components/TableFeedback';
import { Segregation } from './Segregation';

type Status = 'PENDING' | 'ACCEPTED' | 'PARTIAL' | 'REJECTED';

interface Request {
  id: string;
  status: Status;
  requestedQty: number;
  acceptedQty: number | null;
  reason: string | null;
  sentAt: string;
  respondedAt: string | null;
  vendor: { id: string; name: string; warehouseName?: string | null };
  salesOrder: { id: string; poNo: string; expectedDate: string | null; status: 'UNCONFIRMED' | 'CONFIRMED' };
  line: { id: string; sku: string; title: string | null; asin: string | null; qty: number };
}

type View = 'PENDING' | 'REPLIED' | 'all';

const LOOK: Record<Status, { label: string; className: string }> = {
  PENDING: { label: 'Waiting for reply', className: 'po-pill po-pill-raised' },
  ACCEPTED: { label: 'Confirmed', className: 'po-pill po-pill-accepted' },
  PARTIAL: { label: 'Partly confirmed', className: 'po-pill po-pill-draft' },
  REJECTED: { label: 'Declined', className: 'po-pill po-pill-draft' },
};

type StaffPpo = {
  key: string;
  vendor: Request['vendor'];
  salesOrder: Request['salesOrder'];
  lines: Request[];
  pendingCount: number;
  sentAt: string;
};

function groupStaffPpos(rows: Request[]): StaffPpo[] {
  const map = new Map<string, StaffPpo>();
  for (const row of rows) {
    const key = `${row.salesOrder.id}:${row.vendor.id}`;
    const current = map.get(key) ?? {
      key,
      vendor: row.vendor,
      salesOrder: row.salesOrder,
      lines: [],
      pendingCount: 0,
      sentAt: row.sentAt,
    };
    current.lines.push(row);
    if (row.status === 'PENDING') current.pendingCount += 1;
    if (row.sentAt > current.sentAt) current.sentAt = row.sentAt;
    map.set(key, current);
  }
  return [...map.values()]
    .map((ppo) => ({
      ...ppo,
      lines: [...ppo.lines].sort((a, b) => a.line.sku.localeCompare(b.line.sku)),
    }))
    .sort((a, b) => b.sentAt.localeCompare(a.sentAt) || warehouseLabel(a.vendor).localeCompare(warehouseLabel(b.vendor)));
}

/**
 * Pre Purchase Orders: the quantity requests sent to vendors before any purchase order exists. Vendors confirm what they
 * can supply here; our team follows every request and reply. Confirming the sales order then turns the answers into POs.
 */
export function PrePurchaseOrders() {
  const isVendor = useAuth().user?.role === 'VENDOR';
  return (
    <>
      <header className="page-head tone-violet">
        <h1>Pre Purchase Orders</h1>
        <p>
          {isVendor
            ? 'For each SKU, enter how many units you can supply. If you enter fewer than requested, choose a reason.'
            : 'Each card is a request sent to one vendor. After every vendor replies, create the purchase orders.'}
        </p>
      </header>
      {isVendor ? <VendorView /> : <StaffView />}
    </>
  );
}

interface MyRequest {
  id: string;
  status: Status;
  requestedQty: number;
  acceptedQty: number | null;
  reason: string | null;
  sentAt: string;
  respondedAt: string | null;
  salesOrder: { id?: string; poNo: string; expectedDate: string | null };
  line: { sku: string; title: string | null; asin: string | null; qty: number };
}

/** The vendor's own page: open PPOs (multi-SKU forms) and history of PPOs already answered. */
function VendorView() {
  const [rows, setRows] = useState<MyRequest[] | null>(null);
  const [tab, setTab] = useState<'pending' | 'replied'>('pending');
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const load = () =>
    api<{ requests: MyRequest[] }>('/segregation/mine')
      .then((r) => { setRows(r.requests); setError(''); })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load Pre Purchase Orders'));

  useEffect(() => {
    load();
  }, []);
  // new requests from us appear here without a refresh
  useLive(load);

  const openPpoCount = useMemo(() => {
    const keys = new Set((rows ?? []).filter((r) => r.status === 'PENDING').map((r) => r.salesOrder.id ?? r.salesOrder.poNo));
    return keys.size;
  }, [rows]);

  const repliedGroups = useMemo(() => {
    const map = new Map<string, { poNo: string; lines: MyRequest[]; repliedAt: string }>();
    for (const r of (rows ?? []).filter((row) => row.status !== 'PENDING')) {
      const key = r.salesOrder.id ?? r.salesOrder.poNo;
      const current = map.get(key) ?? { poNo: r.salesOrder.poNo, lines: [], repliedAt: r.respondedAt ?? r.sentAt };
      current.lines.push(r);
      if ((r.respondedAt ?? r.sentAt) > current.repliedAt) current.repliedAt = r.respondedAt ?? r.sentAt;
      map.set(key, current);
    }
    return [...map.values()].sort((a, b) => b.repliedAt.localeCompare(a.repliedAt));
  }, [rows]);

  return (
    <div className="ppo-page-body">
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'pending'} className={tab === 'pending' ? 'tab active' : 'tab'} onClick={() => setTab('pending')}>
          Waiting for your reply{rows ? ` (${openPpoCount})` : ''}
        </button>
        <button role="tab" aria-selected={tab === 'replied'} className={tab === 'replied' ? 'tab active' : 'tab'} onClick={() => setTab('replied')}>
          Replied{rows ? ` (${repliedGroups.length})` : ''}
        </button>
      </div>

      {error && <div className="alert" style={{ marginTop: 20, marginBottom: 8 }}>{error}</div>}

      {tab === 'pending' ? (
        <Segregation showRecent={false} />
      ) : rows === null && !error ? (
        <div className="ppo-page-panel"><TableLoading label="Loading your replies…" /></div>
      ) : (
        <div className="ppo-page-panel" style={{ display: 'grid', gap: 16 }}>
          {repliedGroups.map((group) => {
            const key = group.poNo;
            const open = expanded[key] === true;
            const confirmed = group.lines.reduce((n, r) => n + (r.acceptedQty ?? 0), 0);
            return (
            <section className="card ppo-vendor-card" key={key}>
              <header className="ppo-vendor-card-head">
                <button
                  type="button"
                  className="ppo-vendor-card-toggle"
                  aria-expanded={open}
                  onClick={() => setExpanded((current) => ({ ...current, [key]: !open }))}
                >
                  <span className="ppo-vendor-card-chevron" aria-hidden>{open ? '▾' : '▸'}</span>
                  <span>
                    <h3>Pre Purchase Order · {group.poNo}</h3>
                    <p className="muted">
                      {group.lines.length} {group.lines.length === 1 ? 'SKU' : 'SKUs'} · {confirmed} units confirmed · last reply {formatDate(group.repliedAt)}
                    </p>
                  </span>
                </button>
              </header>
              {open && (
              <div className="table-wrap">
                <table className="cards nowrap">
                  <thead>
                    <tr>
                      <th>SKU</th>
                      <th>ASIN</th>
                      <th>Requested</th>
                      <th>You confirmed</th>
                      <th>Status</th>
                      <th>Replied</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.lines.map((r) => {
                      const look = LOOK[r.status];
                      return (
                        <tr key={r.id}>
                          <td style={{ fontWeight: 500 }}>
                            {r.line.sku}
                            {r.line.title && <span className="cell-subtext" title={r.line.title} style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.line.title}</span>}
                          </td>
                          <td className="muted">{r.line.asin ?? '—'}</td>
                          <td>{r.requestedQty}</td>
                          <td>
                            {r.acceptedQty ?? '—'}
                            {r.reason && <span className="cell-subtext" title={r.reason} style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.reason}</span>}
                          </td>
                          <td><span className={look.className}>{look.label}</span></td>
                          <td className="muted">{r.respondedAt ? formatDate(r.respondedAt) : '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              )}
            </section>
            );
          })}
          {!repliedGroups.length && (
            <div className="card empty-list muted ppo-empty">You haven't replied to any Pre Purchase Order yet.</div>
          )}
        </div>
      )}
    </div>
  );
}

type ReadyOrder = {
  id: string;
  poNo: string;
  vendorCount: number;
  skuCount: number;
  acceptedUnits: number;
};

function StaffView() {
  const navigate = useNavigate();
  const role = useAuth().user?.role;
  const isAdmin = role === 'ADMIN';
  const canCreatePos = role === 'ADMIN' || role === 'PURCHASE';
  const [rows, setRows] = useState<Request[] | null>(null);
  const [view, setView] = useState<View>('PENDING');
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [reassigning, setReassigning] = useState<Request | null>(null);
  const [replacementVendorId, setReplacementVendorId] = useState('');
  const [replacementOptions, setReplacementOptions] = useState<PoVendorOption[]>([]);
  const [reassignError, setReassignError] = useState('');
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState<ReadyOrder | null>(null);

  const load = () =>
    api<{ requests: Request[] }>('/segregation')
      .then((r) => { setRows(r.requests); setError(''); })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load Pre Purchase Orders'));

  useEffect(() => {
    load();
  }, []);
  // a vendor's reply shows up here the moment they send it
  useLive(load);

  const needle = q.trim().toLowerCase();
  const allGroups = useMemo(() => groupStaffPpos(rows ?? []), [rows]);

  /** Sales orders where every PPO is replied and POs can still be created. */
  const readyOrders = useMemo(() => {
    const bySo = new Map<string, Request[]>();
    for (const row of rows ?? []) {
      const list = bySo.get(row.salesOrder.id) ?? [];
      list.push(row);
      bySo.set(row.salesOrder.id, list);
    }
    const ready: ReadyOrder[] = [];
    for (const [, list] of bySo) {
      const so = list[0]!.salesOrder;
      if (so.status !== 'UNCONFIRMED') continue;
      if (!list.length || list.some((r) => r.status === 'PENDING')) continue;
      const vendors = new Set(list.map((r) => r.vendor.id));
      const skus = new Set(list.map((r) => r.line.id));
      ready.push({
        id: so.id,
        poNo: so.poNo,
        vendorCount: vendors.size,
        skuCount: skus.size,
        acceptedUnits: list.reduce((n, r) => n + (r.acceptedQty ?? 0), 0),
      });
    }
    return ready.sort((a, b) => a.poNo.localeCompare(b.poNo));
  }, [rows]);

  const matchesSearch = (ppo: StaffPpo) =>
    !needle
    || [ppo.salesOrder.poNo, warehouseLabel(ppo.vendor), ppo.vendor.name, ...ppo.lines.flatMap((r) => [r.line.sku, r.line.asin ?? '', r.line.title ?? ''])]
      .some((v) => v.toLowerCase().includes(needle));

  const inView = (ppo: StaffPpo, v: View) =>
    v === 'all' || (v === 'PENDING' ? ppo.pendingCount > 0 : ppo.pendingCount === 0);

  const shown = useMemo(
    () => allGroups.filter((ppo) => inView(ppo, view) && matchesSearch(ppo)),
    [allGroups, view, needle],
  );
  const countOf = (v: View) => allGroups.filter((ppo) => inView(ppo, v)).length;
  const tabs: [View, string][] = [['PENDING', 'Waiting for reply'], ['REPLIED', 'Replied'], ['all', 'All']];

  async function createPurchaseOrders() {
    if (!creating || busy) return;
    setBusy(true);
    setError('');
    setOk('');
    try {
      const result = await api<{ purchaseOrders: number }>(`/purchase-orders/${creating.id}/confirm`, { method: 'POST' });
      setCreating(null);
      setOk(`Created ${result.purchaseOrders} purchase ${result.purchaseOrders === 1 ? 'order' : 'orders'} for ${creating.poNo}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create purchase orders');
      setCreating(null);
    } finally {
      setBusy(false);
    }
  }

  async function openReassign(request: Request) {
    setReassigning(request);
    setReplacementVendorId('');
    setReassignError('');
    setReplacementOptions([]);
    setBusy(true);
    try {
      const result = await api<{
        purchaseOrder: { lines: PoLine[] };
        segregationRequests: { lineId: string; vendor: { id: string } }[];
      }>(`/purchase-orders/${request.salesOrder.id}`);
      const line = result.purchaseOrder.lines.find((l) => l.id === request.line.id);
      const options = (line?.options ?? []).filter(
        (option) =>
          option.eligible
          && !result.segregationRequests.some((r) => r.lineId === request.line.id && r.vendor.id === option.vendorId),
      );
      setReplacementOptions(options);
    } catch (err) {
      setReassignError(err instanceof Error ? err.message : 'Could not load replacement vendors');
    } finally {
      setBusy(false);
    }
  }

  async function reassignVendor() {
    if (!reassigning || !replacementVendorId || busy) return;
    setBusy(true);
    setReassignError('');
    try {
      await api(`/segregation/${reassigning.id}/reassign`, {
        method: 'POST',
        body: { vendorId: replacementVendorId },
      });
      setReassigning(null);
      await load();
    } catch (err) {
      setReassignError(err instanceof Error ? err.message : 'Could not change the vendor');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ppo-page-body">
      {/* vendor replies as notifications, with Mark read (admin) */}
      <Segregation />

      {canCreatePos && readyOrders.length > 0 && (
        <div style={{ display: 'grid', gap: 12, marginTop: 20 }}>
          {readyOrders.map((order) => (
            <section
              key={order.id}
              className="card"
              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, padding: '16px 20px', flexWrap: 'wrap' }}
            >
              <div>
                <strong style={{ fontWeight: 600, display: 'block' }}>
                  Every vendor has replied for sales order{' '}
                  <Link className="record-link" to={`/sales-orders/${order.id}`}>{order.poNo}</Link>
                </strong>
                <p className="muted" style={{ margin: '6px 0 0' }}>
                  {order.vendorCount} {order.vendorCount === 1 ? 'vendor' : 'vendors'} · {order.skuCount} {order.skuCount === 1 ? 'SKU' : 'SKUs'} · {order.acceptedUnits} confirmed units.
                  Create purchase orders to finish this sales order.
                </p>
              </div>
              <button className="btn" type="button" disabled={busy} onClick={() => { setOk(''); setCreating(order); }}>
                Create purchase orders
              </button>
            </section>
          ))}
        </div>
      )}

      <div className="tabs" role="tablist" style={{ marginTop: 20 }}>
        {tabs.map(([v, label]) => (
          <button key={v} role="tab" aria-selected={view === v} className={view === v ? 'tab active' : 'tab'} onClick={() => setView(v)}>
            {label}{rows ? ` (${countOf(v)})` : ''}
          </button>
        ))}
      </div>

      {ok && <div className="alert alert-ok" style={{ marginTop: 20, marginBottom: 8 }}>
        {ok}{' '}
        <button type="button" className="table-action" onClick={() => navigate('/purchase-orders')}>Open Purchase Orders →</button>
      </div>}
      {error && <div className="alert" style={{ marginTop: 20, marginBottom: 8 }}>{error}</div>}

      <div className="list-toolbar" style={{ marginTop: 22 }}>
        <span className="muted">{rows ? `${shown.length} ${shown.length === 1 ? 'request' : 'requests'}` : ''}</span>
        <input className="input search-box" type="search" aria-label="Search Pre Purchase Orders" placeholder="Search sales order, vendor, SKU or ASIN" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      {rows === null && !error && <TableLoading label="Loading Pre Purchase Orders…" />}
      {rows && (
        <div style={{ display: 'grid', gap: 16, marginTop: 8 }}>
          {shown.map((ppo) => {
            const open = expanded[ppo.key] === true;
            const units = ppo.lines.reduce((sum, line) => sum + line.requestedQty, 0);
            return (
              <section className="card ppo-vendor-card" key={ppo.key}>
                <header className="ppo-vendor-card-head">
                  <button
                    type="button"
                    className="ppo-vendor-card-toggle"
                    aria-expanded={open}
                    onClick={() => setExpanded((current) => ({ ...current, [ppo.key]: !open }))}
                  >
                    <span className="ppo-vendor-card-chevron" aria-hidden>{open ? '▾' : '▸'}</span>
                    <span>
                      <strong>{warehouseLabel(ppo.vendor)}</strong>
                      <span className="muted"> · Sales order </span>
                      <Link className="record-link" to={`/sales-orders/${ppo.salesOrder.id}`} onClick={(e) => e.stopPropagation()}>{ppo.salesOrder.poNo}</Link>
                      <span className="cell-subtext">
                        {ppo.lines.length} {ppo.lines.length === 1 ? 'SKU' : 'SKUs'} · {units} units
                        {ppo.pendingCount ? ` · ${ppo.pendingCount} waiting for reply` : ' · all SKUs replied'}
                        {' · sent '}{formatDate(ppo.sentAt)}
                      </span>
                    </span>
                  </button>
                  {ppo.pendingCount > 0
                    ? <span className={LOOK.PENDING.className}>{LOOK.PENDING.label}</span>
                    : <span className={LOOK.ACCEPTED.className}>Replied</span>}
                </header>
                {open && (
                  <div className="table-wrap">
                    <table className="cards nowrap">
                      <thead>
                        <tr>
                          <th>SKU</th>
                          <th>ASIN</th>
                          <th>Requested</th>
                          <th>Accepted</th>
                          <th>Status</th>
                          <th>Reason</th>
                          {isAdmin && <th>Action</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {ppo.lines.map((r) => {
                          const look = LOOK[r.status];
                          const shortAccepted = r.acceptedQty !== null && r.acceptedQty < r.requestedQty;
                          const extraAccepted = r.acceptedQty !== null && r.acceptedQty > r.requestedQty;
                          return (
                            <tr key={r.id}>
                              <td style={{ fontWeight: 500 }}>
                                {r.line.sku}
                                {r.line.title && <span className="cell-subtext" title={r.line.title} style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.line.title}</span>}
                              </td>
                              <td className="muted">{r.line.asin ?? '—'}</td>
                              <td>{r.requestedQty}</td>
                              <td>
                                {r.acceptedQty ?? '—'}
                                {extraAccepted ? ` (${r.acceptedQty! - r.requestedQty} extra arranged)` : ''}
                              </td>
                              <td><span className={look.className}>{look.label}</span></td>
                              <td className="muted">{shortAccepted ? (r.reason ?? '—') : '—'}</td>
                              {isAdmin && (
                                <td>
                                  {r.status === 'PENDING' && r.salesOrder.status === 'UNCONFIRMED' && (
                                    <button className="btn btn-quiet btn-sm" type="button" onClick={() => void openReassign(r)}>
                                      Change vendor
                                    </button>
                                  )}
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            );
          })}
          {!shown.length && (
            <div className="card empty-list muted ppo-empty">
              {needle ? 'No Pre Purchase Orders match your search.' : view === 'PENDING' ? 'No vendor reply is waiting right now.' : 'No Pre Purchase Orders yet. Open a sales order and send them from there.'}
            </div>
          )}
        </div>
      )}

      {reassigning && (
        <Modal title="Change Pre Purchase Order vendor" onClose={() => { if (!busy) setReassigning(null); }}>
          <p>
            Move the pending request for <strong>{reassigning.requestedQty} units</strong> of {reassigning.line.sku}
            {' '}from {warehouseLabel(reassigning.vendor)} to another vendor.
          </p>
          {reassignError && <div className="alert" style={{ marginBottom: 16 }}>{reassignError}</div>}
          {replacementOptions.length ? (
            <label>
              New vendor
              <select className="input" value={replacementVendorId} onChange={(event) => setReplacementVendorId(event.target.value)}>
                <option value="">Choose a vendor</option>
                {replacementOptions.map((option) => (
                  <option key={option.vendorId} value={option.vendorId}>
                    {warehouseLabel(option)}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p className="muted">{busy ? 'Loading vendors…' : 'No other eligible vendor is linked to this SKU.'}</p>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 20 }}>
            <button className="btn btn-quiet" type="button" disabled={busy} onClick={() => setReassigning(null)}>Cancel</button>
            <button className="btn" type="button" disabled={busy || !replacementVendorId} onClick={() => void reassignVendor()}>
              {busy ? 'Changing…' : 'Change vendor'}
            </button>
          </div>
        </Modal>
      )}

      {creating && (
        <Modal title={`Create purchase orders for ${creating.poNo}?`} onClose={() => { if (!busy) setCreating(null); }}>
          <p>
            Every vendor has replied for this sales order.
            This creates <strong>one purchase order per vendor</strong> ({creating.vendorCount}) from the confirmed quantities
            ({creating.acceptedUnits} units across {creating.skuCount} {creating.skuCount === 1 ? 'SKU' : 'SKUs'}).
          </p>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 20 }}>
            <button className="btn btn-quiet" type="button" disabled={busy} onClick={() => setCreating(null)}>Cancel</button>
            <button className="btn" type="button" disabled={busy} onClick={() => void createPurchaseOrders()}>
              {busy ? 'Creating…' : 'Create purchase orders'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
