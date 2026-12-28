import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useLive } from '../lib/live';
import { formatDate } from '../lib/dates';
import { useAuth } from '../auth/AuthContext';
import { PoStatus, isOpenPo, type PoStatusValue } from '../components/PoStatus';
import { poDeadline } from '../lib/tat';
import { Modal } from '../components/Modal';
import { InfoTip } from '../components/InfoTip';
import { SortBar, SortTh, useSort } from '../components/sorting';
import { ReceiptProgress, TableLoading } from '../components/TableFeedback';
import { usePpoEnabled } from '../lib/settings';
import '../styles/purchase-orders.css';

interface PoRow {
  id: string;
  number: string;
  status: PoStatusValue;
  createdAt: string;
  raisedAt: string | null;
  /** The TAT the PO was raised with (the vendor's current one while it is a draft). */
  tatDays: number | null;
  vendor: { id: string; name: string; tatDays: number | null };
  salesOrder: { id: string; poNo: string; expectedDate: string | null; createdAt: string };
  lines: number;
  units: number;
  dispatched: number;
  received: number;
  inTransit: number;
  /** Units that came in under count at GRN, over every GRN; whatever is still owed for them is in outstanding. */
  short: number;
  outstanding: number;
  amount: number | null;
  receivedAmount: number | null;
  receivedValue: number | null;
  paid: number;
  due: number | null;
  dispatches: number;
  grns: number;
}

/** One PO's share of an ASIN. */
interface AsinPo {
  id: string;
  number: string;
  status: PoStatusValue;
  vendor: { id: string; name: string };
  salesOrder: { id: string; poNo: string };
  units: number;
  dispatched: number;
  inTransit: number;
  received: number;
  short: number;
  outstanding: number;
  amount: number | null;
}

interface AsinGroup {
  key: string;
  asin: string | null;
  skus: string[];
  title: string | null;
  purchaseOrders: AsinPo[];
}

/** The unit counts every progress view adds up. */
interface Progress {
  units: number;
  dispatched: number;
  inTransit: number;
  received: number;
  short: number;
  outstanding: number;
  amount: number | null;
}

const sumProgress = (list: Progress[]): Progress => ({
  units: list.reduce((n, r) => n + r.units, 0),
  dispatched: list.reduce((n, r) => n + r.dispatched, 0),
  inTransit: list.reduce((n, r) => n + r.inTransit, 0),
  received: list.reduce((n, r) => n + r.received, 0),
  short: list.reduce((n, r) => n + r.short, 0),
  outstanding: list.reduce((n, r) => n + r.outstanding, 0),
  amount: list.some((r) => r.amount === null) ? null : list.reduce((n, r) => n + (r.amount ?? 0), 0),
});

type View = 'all' | 'draft' | 'raised' | 'open' | 'received';

/** Which tab a PO sits under. Open = accepted and still owed by the vendor. */
const VIEW_OF: Record<PoStatusValue, View> = { DRAFT: 'draft', RAISED: 'raised', ACCEPTED: 'open', PART_RECEIVED: 'open', RECEIVED: 'received' };

const FOLDS_KEY = 'erp:po-groups-open';

/** "2 draft · 1 accepted": how a sales order's POs stand, for its group header. */
const STATUS_WORDS: Record<PoStatusValue, string> = { DRAFT: 'draft', RAISED: 'awaiting vendor', ACCEPTED: 'accepted', PART_RECEIVED: 'partially received', RECEIVED: 'received' };
const statusSummary = (orders: { status: PoStatusValue }[]) =>
  (Object.keys(STATUS_WORDS) as PoStatusValue[])
    .map((st) => [st, orders.filter((o) => o.status === st).length] as const)
    .filter(([, n]) => n)
    .map(([st, n]) => `${n} ${STATUS_WORDS[st]}`)
    .join(' · ');

/** The icon on each status card. */
const ICONS: Record<string, ReactNode> = {
  all: <path d="M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm2 6h6m-6 4h6m-6 4h3" />,
  draft: <path d="M21 3 10 14M21 3l-7 18-4-7-7-4 18-7Z" />,
  raised: <path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 4v5l3 2" />,
  open: <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />,
  received: <path d="m5 12.5 4.5 4.5L19 7.5" />,
};

const money = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
const units = (n: number) => n.toLocaleString('en-IN');
const pct = (part: number, whole: number) => `${whole ? Math.round((part / whole) * 100) : 0}%`;

/** Before the vendor accepts, nothing can have been dispatched or received. */
const notStarted = (status: PoStatusValue) => status === 'DRAFT' || status === 'RAISED';

export function VendorPos() {
  // a vendor login only sees its own purchase orders, so the vendor and sales order columns are not needed
  const role = useAuth().user?.role;
  const isVendor = role === 'VENDOR';
  const canRaise = role === 'ADMIN';
  const ppoEnabled = usePpoEnabled();
  const navigate = useNavigate();
  const [rows, setRows] = useState<PoRow[] | null>(null);
  // staff can also look at the same POs item by item; ?by=asin keeps that view on refresh and in shared links
  const [params, setParams] = useSearchParams();
  const byAsin = !isVendor && params.get('by') === 'asin';
  const setByAsin = (on: boolean) => setParams(on ? { by: 'asin' } : {}, { replace: true });
  const [asins, setAsins] = useState<AsinGroup[] | null>(null);
  const [q, setQ] = useState('');
  const [view, setView] = useState<View>('all');
  const [vendorId, setVendorId] = useState('');
  // sales orders this viewer opened (true) or minimised (false); remembered in this browser only
  const [folds, setFolds] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(FOLDS_KEY) ?? '{}') ?? {};
    } catch {
      return {};
    }
  });
  const setOpen = (ids: string[], open: boolean) => {
    const next = { ...folds, ...Object.fromEntries(ids.map((id) => [id, open])) };
    setFolds(next);
    try {
      localStorage.setItem(FOLDS_KEY, JSON.stringify(next));
    } catch {
      // storage blocked: folding still works for this visit
    }
  };
  const [error, setError] = useState('');

  const [accepting, setAccepting] = useState<PoRow | null>(null);
  const [raising, setRaising] = useState<PoRow | null>(null);
  const [raisingAll, setRaisingAll] = useState<{ salesOrderId: string; poNo: string; drafts: PoRow[] } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    api<{ purchaseOrders: PoRow[] }>('/vendor-pos')
      .then((r) => setRows(r.purchaseOrders))
      .catch((e) => setError(e.message));

  useEffect(() => {
    load();
  }, []);

  // keeps the list (and the ASIN view, when it is open) current without a refresh
  useLive(() => {
    void load();
    if (byAsin && asins) api<{ asins: AsinGroup[] }>('/vendor-pos/by-asin').then((r) => setAsins(r.asins)).catch(() => {});
  });

  // fetched the first time the ASIN view is opened
  useEffect(() => {
    if (!byAsin || asins) return;
    let cancelled = false;
    api<{ asins: AsinGroup[] }>('/vendor-pos/by-asin')
      .then((r) => { if (!cancelled) setAsins(r.asins); })
      .catch((e) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [byAsin, asins]);

  async function accept() {
    if (!accepting) return;
    setBusy(true);
    setError('');
    try {
      await api(`/vendor-pos/${accepting.id}/accept`, { method: 'POST', body: {} });
      setAsins(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      setAccepting(null);
      setBusy(false);
    }
  }

  async function raise() {
    if (!raising) return;
    setBusy(true);
    setError('');
    try {
      await api(`/vendor-pos/${raising.id}/raise`, { method: 'POST', body: {} });
      setAsins(null);
      setRaising(null);
      await load();
    } catch (e) {
      setRaising(null);
      setError(e instanceof Error ? e.message : 'Could not raise the purchase order');
    } finally {
      setBusy(false);
    }
  }

  async function raiseAll() {
    if (!raisingAll) return;
    setBusy(true);
    setError('');
    try {
      await api(`/vendor-pos/sales-orders/${raisingAll.salesOrderId}/raise-all`, { method: 'POST', body: {} });
      setAsins(null);
      setRaisingAll(null);
      await load();
    } catch (e) {
      setRaisingAll(null);
      setError(e instanceof Error ? e.message : 'Could not raise the purchase orders');
    } finally {
      setBusy(false);
    }
  }

  const needle = q.trim().toLowerCase();
  // the vendor filter applies to the cards too; the card picked and the search only narrow the list
  const ofVendor = useMemo(() => (rows ?? []).filter((r) => !vendorId || r.vendor.id === vendorId), [rows, vendorId]);
  const shown = useMemo(
    () =>
      ofVendor.filter(
        (r) => (view === 'all' || VIEW_OF[r.status] === view) && (!needle || [r.number, r.vendor.name, r.salesOrder.poNo].some((v) => v.toLowerCase().includes(needle))),
      ),
    [ofVendor, needle, view],
  );
  const vendors = useMemo(() => [...new Map((rows ?? []).map((r) => [r.vendor.id, r.vendor])).values()].sort((a, b) => a.name.localeCompare(b.name)), [rows]);

  // the ASIN view keeps only the POs that pass the vendor filter and the card picked, then drops ASINs left with none
  const shownAsins = useMemo(
    () =>
      (asins ?? [])
        .map((g) => ({ ...g, purchaseOrders: g.purchaseOrders.filter((p) => (!vendorId || p.vendor.id === vendorId) && (view === 'all' || VIEW_OF[p.status] === view)) }))
        .filter((g) => g.purchaseOrders.length && (!needle || [g.asin, g.title, ...g.skus].some((v) => v?.toLowerCase().includes(needle)))),
    [asins, vendorId, view, needle],
  );
  const progress = useMemo(() => sumProgress(byAsin ? shownAsins.flatMap((g) => g.purchaseOrders) : shown), [byAsin, shownAsins, shown]);

  /** Count, units and value of the POs in one card. */
  const metric = (v: View) => {
    const list = ofVendor.filter((r) => v === 'all' || VIEW_OF[r.status] === v);
    const amount = list.some((r) => r.amount === null) ? null : list.reduce((n, r) => n + (r.amount ?? 0), 0);
    return { count: list.length, units: list.reduce((n, r) => n + r.units, 0), outstanding: list.reduce((n, r) => n + r.outstanding, 0), inTransit: list.reduce((n, r) => n + r.inTransit, 0), amount };
  };
  type Metric = ReturnType<typeof metric>;
  const cards: { view: View; label: string; help: string; note: (m: Metric) => string; icon?: string; tone?: (m: Metric) => 'good' | 'warn' | undefined }[] = isVendor
    ? [
        { view: 'all', label: 'All orders', help: 'Every purchase order sent to you.', note: (m) => `${m.units.toLocaleString('en-IN')} units` },
        { view: 'raised', label: 'To accept', help: 'New purchase orders waiting for you to accept.', note: (m) => (m.count ? `${m.units.toLocaleString('en-IN')} units waiting for you` : 'nothing new') },
        { view: 'open', label: 'Open orders', help: 'You accepted these. The warehouse has not received all the units yet.', note: (m) => `${units(Math.max(0, m.outstanding - m.inTransit))} units to send` },
        { view: 'received', label: 'Completed', help: 'The warehouse has received every unit. Nothing is left to send.', note: (m) => (m.count ? `fully delivered · ${m.units.toLocaleString('en-IN')} units` : 'no PO fully delivered yet') },
      ]
    : [
        { view: 'all', icon: 'all', label: 'Total POs', help: 'Every purchase order, at any stage.', note: (m) => `${units(m.units)} units${m.amount === null ? '' : ` · ₹${money(m.amount)}`}` },
        { view: 'draft', icon: 'draft', label: 'To raise', help: 'Drafts the vendor cannot see yet. An admin has to raise them.', note: (m) => (m.count ? `${units(m.units)} units not raised yet` : 'All raised'), tone: (m) => (m.count ? 'warn' : 'good') },
        { view: 'raised', icon: 'raised', label: 'Awaiting vendor', help: 'Raised to the vendor, who has not accepted yet.', note: (m) => (m.count ? `${units(m.units)} units to accept` : 'None waiting'), tone: (m) => (m.count ? 'warn' : undefined) },
        { view: 'open', icon: 'open', label: 'Open', help: 'The vendor accepted, but the warehouse has not received all the units yet.', note: (m) => `${units(m.outstanding)} units outstanding${m.inTransit ? ` · ${units(m.inTransit)} in transit` : ''}` },
        { view: 'received', icon: 'received', label: 'Received', help: 'The warehouse has received every unit.', note: (m) => (m.count ? `${units(m.units)} units fully received` : 'None fully received yet'), tone: (m) => (m.count ? 'good' : undefined) },
      ];

  const groups = useMemo(() => {
    const bySalesOrder = new Map<string, { salesOrder: PoRow['salesOrder']; orders: PoRow[] }>();
    for (const order of shown) {
      const group = bySalesOrder.get(order.salesOrder.id) ?? { salesOrder: order.salesOrder, orders: [] };
      group.orders.push(order);
      bySalesOrder.set(order.salesOrder.id, group);
    }
    // newest sales order first
    return [...bySalesOrder.values()].sort((a, b) => b.salesOrder.createdAt.localeCompare(a.salesOrder.createdAt));
  }, [shown]);

  const modals = (
    <>
      {accepting && (
        <Modal title={`Accept ${accepting.number}?`} onClose={() => setAccepting(null)}>
          <p className="muted" style={{ marginBottom: 20 }}>
            You confirm that you will supply all {accepting.units} units on this purchase order.
          </p>
          <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}>
            <button className="btn" disabled={busy} onClick={accept}>
              Accept PO
            </button>
            <button type="button" className="btn btn-danger" onClick={() => setAccepting(null)}>
              Cancel
            </button>
          </div>
        </Modal>
      )}

      {raising && (
        <Modal title="Raise purchase order" onClose={() => setRaising(null)} className="confirmation-modal">
          <div className="confirmation-content">
            <div className="confirmation-intro"><span>{raising.number}</span><p>Raising this PO makes it visible to {raising.vendor.name} for acceptance.</p></div>
            <div className="confirmation-summary"><div><span>Vendor</span><strong className="confirmation-text-value">{raising.vendor.name}</strong></div><div><span>Units</span><strong>{raising.units}</strong></div></div>
            <div className="confirmation-footer"><button type="button" className="btn btn-quiet" onClick={() => setRaising(null)}>Cancel</button><button type="button" className="btn" disabled={busy} onClick={raise}>{busy ? 'Raising…' : 'Raise PO'}</button></div>
          </div>
        </Modal>
      )}

      {raisingAll && (
        <Modal title={`Raise all draft POs for ${raisingAll.poNo}?`} onClose={() => { if (!busy) setRaisingAll(null); }} className="confirmation-modal">
          <div className="confirmation-content">
            <div className="confirmation-intro">
              <span>Sales order {raisingAll.poNo}</span>
              <p>
                This raises {raisingAll.drafts.length} draft purchase {raisingAll.drafts.length === 1 ? 'order' : 'orders'} so each vendor can see and accept their PO.
              </p>
            </div>
            <div className="confirmation-summary">
              <div><span>Draft POs</span><strong>{raisingAll.drafts.length}</strong></div>
              <div><span>Units</span><strong>{raisingAll.drafts.reduce((n, o) => n + o.units, 0)}</strong></div>
            </div>
            <div className="confirmation-vendors">
              <div className="confirmation-vendors-head"><strong>Vendor</strong><strong>PO</strong></div>
              {raisingAll.drafts.map((o) => (
                <div key={o.id} className="confirmation-vendor-row"><span>{o.vendor.name}</span><strong>{o.number}</strong></div>
              ))}
            </div>
            <div className="confirmation-footer">
              <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => setRaisingAll(null)}>Cancel</button>
              <button type="button" className="btn" disabled={busy} onClick={() => void raiseAll()}>
                {busy ? 'Raising…' : `Raise all ${raisingAll.drafts.length}`}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );

  const filtered = !!needle || view !== 'all' || !!vendorId;
  const metrics = (
    <div className="po-metrics" role="tablist" aria-label="Purchase orders by status" data-slides={isVendor ? undefined : '.po-delivery > .po-bar, .po-delivery-tiles, .po-list-body'}>
      {cards.map((c) => {
        const m = metric(c.view);
        const tone = c.tone?.(m);
        return (
          <button key={c.view} type="button" role="tab" aria-selected={view === c.view} className={view === c.view ? 'po-metric hover-tip active' : 'po-metric hover-tip'} onClick={() => setView(c.view)}>
            <span className="po-metric-label">{c.label}</span>
            <strong className="po-metric-value">{rows ? m.count : '—'}</strong>
            <span className={rows && tone ? `po-metric-note ${tone}` : 'po-metric-note'}>{rows ? c.note(m) : ''}</span>
            {c.icon && (
              <span className="po-metric-icon">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[c.icon]}</svg>
              </span>
            )}
            <span role="tooltip" className="hover-tip-text">{c.help}</span>
          </button>
        );
      })}
    </div>
  );
  const search = (
    <input
      className="input search-box"
      type="search"
      aria-label={byAsin ? 'Search ASINs' : 'Search purchase orders'}
      placeholder={byAsin ? 'Search ASIN, SKU or item name' : isVendor ? 'Search PO number or sales order' : 'Search PO number, vendor or sales order'}
      value={q}
      onChange={(e) => setQ(e.target.value)}
    />
  );

  if (isVendor) {
    return (
      <>
        <header className="page-head tone-violet">
          <h1>Purchase Orders</h1>
          <p>{ppoEnabled
            ? 'These are purchase orders sent to you. First confirm quantities under Pre Purchase Orders. The final purchase order appears after the sales order is confirmed.'
            : 'These are purchase orders sent to you. You can accept all units, or fewer. Units you cannot supply go to another vendor.'}</p>
        </header>
        {metrics}
        {shown.length > 0 && <VendorDeliveryProgress rows={shown} p={progress} />}
        {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}
        <div className="list-toolbar">
          <span className="muted">{rows ? `${filtered ? `${shown.length} of ${rows.length}` : rows.length} purchase orders` : ''}</span>
          <div className="po-filters">{search}</div>
        </div>
        {modals}
        {rows === null && !error && <TableLoading label="Loading purchase orders…" />}
        {!!shown.length && <VendorPoTable rows={shown} onAccept={(row) => ppoEnabled ? setAccepting(row) : navigate(`/purchase-orders/${row.id}`)} />}
        {rows && !shown.length && (
          <div className="card empty-list muted">{filtered ? 'No purchase orders match.' : 'No purchase orders have been raised to you yet.'}</div>
        )}
      </>
    );
  }

  // until the viewer chooses, the newest sales order is open and older ones are minimised; a filter opens every match
  const isOpen = (id: string) => folds[id] ?? (filtered || id === groups[0]?.salesOrder.id);
  const groupIds = groups.map((g) => g.salesOrder.id);
  const count = (orders: PoRow[]) => `${orders.length} purchase ${orders.length === 1 ? 'order' : 'orders'}`;
  const raiseAllButton = ({ salesOrder, orders }: (typeof groups)[number]) => {
    const drafts = orders.filter((o) => o.status === 'DRAFT');
    return canRaise && drafts.length > 0 && (
      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setRaisingAll({ salesOrderId: salesOrder.id, poNo: salesOrder.poNo, drafts })}>
        Raise all ({drafts.length})
      </button>
    );
  };
  const orderTable = ({ salesOrder, orders }: (typeof groups)[number]) => (
    <StaffPoTable key={salesOrder.id} rows={orders} canRaise={canRaise} onRaise={setRaising} sortKey={`erp:sort:po-group:${salesOrder.id}`} />
  );

  return (
    <>
      <div className="po-page">
        <header className="po-page-head">
          <div>
            <h1>Purchase Orders</h1>
            <p>{ppoEnabled
              ? 'What each vendor has to supply. Final purchase orders are created after every vendor confirms the Pre Purchase Order quantities.'
              : 'What each vendor has to supply. Only an admin can raise draft purchase orders.'}</p>
          </div>
          <div className="po-switch" role="tablist" aria-label="Show purchase orders" data-slides=".po-list-body">
            <button type="button" role="tab" aria-selected={!byAsin} onClick={() => setByAsin(false)}>By purchase order</button>
            <button type="button" role="tab" aria-selected={byAsin} onClick={() => setByAsin(true)}>By ASIN</button>
          </div>
        </header>

        {metrics}
        {rows && rows.length > 0 && <DeliveryProgress p={progress} grns={byAsin ? null : shown.reduce((n, r) => n + r.grns, 0)} />}
        {error && <div className="alert">{error}</div>}

        <section className="card po-list" aria-label="Purchase order list">
          <div className="po-list-head">
            <div className="po-list-title">
              <span>
                {byAsin
                  ? asins ? `${shownAsins.length}${filtered ? ` of ${asins.length}` : ''} ASINs` : ''
                  : rows ? `${filtered ? `${shown.length} of ${rows.length}` : rows.length} purchase orders in ${groups.length} sales ${groups.length === 1 ? 'order' : 'orders'}` : ''}
              </span>
              {!byAsin && groups.length > 1 && (
                <div className="group-toggles">
                  <button type="button" className="btn btn-quiet btn-sm" onClick={() => setOpen(groupIds, true)}>Expand all</button>
                  <button type="button" className="btn btn-quiet btn-sm" onClick={() => setOpen(groupIds, false)}>Collapse all</button>
                </div>
              )}
            </div>
            <div className="po-filters">
              <select className="input" aria-label="Filter by vendor" value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
                <option value="">All vendors</option>
                {vendors.map((v) => (
                  <option key={v.id} value={v.id}>{v.name}</option>
                ))}
              </select>
              {search}
            </div>
          </div>

          <div className="po-list-body">
            {byAsin ? (
              asins === null ? !error && <TableLoading label="Loading products…" />
                : shownAsins.length ? <AsinTable groups={shownAsins} />
                : <div className="empty-list">{filtered ? 'No ASINs match.' : 'No purchase orders yet. They appear when a sales order is confirmed.'}</div>
            ) : rows === null ? !error && <TableLoading label="Loading purchase orders…" />
              : !shown.length ? <div className="empty-list">{filtered ? 'No purchase orders match.' : 'No purchase orders yet. They appear when a sales order is confirmed.'}</div>
              : groups.map((group) => {
                const { salesOrder, orders } = group;
                const open = isOpen(salesOrder.id);
                return (
                  <section key={salesOrder.id} className="po-group">
                    <div className="po-group-head">
                      {/* minimise / maximise this sales order's POs */}
                      <button
                        type="button"
                        className="group-toggle"
                        aria-expanded={open}
                        aria-label={`${open ? 'Minimise' : 'Maximise'} sales order ${salesOrder.poNo}`}
                        title={open ? 'Minimise' : 'Maximise'}
                        onClick={() => setOpen([salesOrder.id], !open)}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
                          {open ? <path d="M5 12h14" /> : <path d="M12 5v14M5 12h14" />}
                        </svg>
                      </button>
                      <h2>Sales order <Link to={`/sales-orders/${salesOrder.id}`}>{salesOrder.poNo}</Link></h2>
                      <span>Created {formatDate(salesOrder.createdAt)} · {count(orders)} · {units(orders.reduce((sum, o) => sum + o.units, 0))} units · {statusSummary(orders)}</span>
                      {raiseAllButton(group)}
                    </div>
                    {open && orderTable(group)}
                  </section>
                );
              })}
          </div>
        </section>
      </div>
      {modals}
    </>
  );
}

const deadlineOf = (r: PoRow) =>
  poDeadline({ status: r.status, expectedDate: r.salesOrder.expectedDate, tatDays: r.tatDays, leftToSend: Math.max(r.outstanding - r.inTransit, 0) });

/** The PO's due date (expected delivery minus the vendor's TAT), coloured by urgency until everything has been dispatched. */
function DueBy({ row }: { row: PoRow }) {
  const { alert } = deadlineOf(row);
  if (!alert) return <span className="muted" title="Needs an expected date and the vendor's TAT">—</span>;
  const title = alert.tone === 'idle'
    ? 'Everything has been dispatched'
    : `Expected delivery minus the vendor's ${row.tatDays} ${row.tatDays === 1 ? 'day' : 'days'} TAT. ${row.status === 'DRAFT' ? 'Raise' : 'The vendor must dispatch everything'} by then.`;
  return <span className={`tat-pill ${alert.tone}`} title={title}>{alert.tone === 'idle' ? `${alert.text} · all sent` : alert.text}</span>;
}

const SORT_BY = {
  number: (r: PoRow) => r.number,
  vendor: (r: PoRow) => r.vendor.name,
  // only deadlines still running sort; met ones go last
  due: (r: PoRow) => { const d = deadlineOf(r); return d.alert && d.alert.tone !== 'idle' ? d.date : null; },
  lines: (r: PoRow) => r.lines,
  units: (r: PoRow) => r.units,
  received: (r: PoRow) => (notStarted(r.status) ? null : r.received),
  short: (r: PoRow) => (notStarted(r.status) ? null : r.short),
  outstanding: (r: PoRow) => (isOpenPo(r.status) ? r.outstanding : null),
  amount: (r: PoRow) => r.amount,
  duePay: (r: PoRow) => r.due,
  status: (r: PoRow) => ({ DRAFT: 0, RAISED: 1, ACCEPTED: 2, PART_RECEIVED: 3, RECEIVED: 4 })[r.status],
};

const VENDOR_SORT_BY = {
  ...SORT_BY,
  created: (r: PoRow) => new Date(r.createdAt).getTime(),
  dispatched: (r: PoRow) => (notStarted(r.status) ? null : r.dispatched),
  outstanding: (r: PoRow) => (isOpenPo(r.status) ? Math.max(0, r.outstanding - r.inTransit) : null),
};

/** How our team reads a PO's status on this page: a raised PO is one waiting on its vendor. */
const LIST_STATUS: Record<PoStatusValue, { label: string; tone: string }> = {
  DRAFT: { label: 'Draft', tone: 'draft' },
  RAISED: { label: 'Awaiting vendor', tone: 'waiting' },
  ACCEPTED: { label: 'Accepted', tone: 'open' },
  PART_RECEIVED: { label: 'Partially received', tone: 'open' },
  RECEIVED: { label: 'Received', tone: 'received' },
};

function ListStatus({ status }: { status: PoStatusValue }) {
  const { label, tone } = LIST_STATUS[status];
  return <span className={`po-tag ${tone}`}>{label}</span>;
}

/** The vendor's initial, in a colour that stays the same for that vendor. */
function VendorName({ name }: { name: string }) {
  const tone = [...name].reduce((sum, c) => sum + c.charCodeAt(0), 0) % 6;
  return <span className="po-vendor"><span className={`po-vendor-mark tone-${tone}`} aria-hidden="true">{name.trim().charAt(0).toUpperCase()}</span>{name}</span>;
}

const dash = <span className="muted">—</span>;
const zero = <span className="muted">0</span>;

/**
 * One sales order's POs, for our team. Each keeps its own sort, so sorting one sales order never reorders another;
 * `sortKey` remembers the choice per table in this browser. A draft carries its Raise button beside its status.
 */
function StaffPoTable({ rows, canRaise, onRaise, sortKey }: { rows: PoRow[]; canRaise: boolean; onRaise: (r: PoRow) => void; sortKey: string }) {
  const { sorted, sorting } = useSort(rows, SORT_BY, { key: 'number', dir: 'desc' }, sortKey);
  return (
    <>
      <div className="mobile-sort">
        <SortBar
          sorting={sorting}
          options={[
            { key: 'number', label: 'PO' },
            { key: 'vendor', label: 'Vendor' },
            { key: 'due', label: 'Due by' },
            { key: 'lines', label: 'SKUs' },
            { key: 'units', label: 'Units' },
            { key: 'received', label: 'GRN done' },
            { key: 'short', label: 'Short' },
            { key: 'outstanding', label: 'Outstanding' },
            { key: 'amount', label: 'Amount' },
            { key: 'duePay', label: 'Due' },
            { key: 'status', label: 'Status' },
          ]}
        />
      </div>
      <div className="table-wrap">
        <table className="cards nowrap">
          <thead>
            <tr>
              <SortTh label="PO" k="number" sorting={sorting} />
              <SortTh label="Vendor" k="vendor" sorting={sorting} />
              <SortTh label="Due by" k="due" sorting={sorting} />
              <SortTh label="SKUs" k="lines" sorting={sorting} align="right" />
              <SortTh label="Units" k="units" sorting={sorting} align="right" />
              <SortTh label="GRN done" k="received" sorting={sorting} />
              <SortTh label="Short" k="short" sorting={sorting} align="right" />
              <SortTh label="Outstanding" k="outstanding" sorting={sorting} align="right" />
              <SortTh label="Amount (₹)" k="amount" sorting={sorting} align="right" />
              <SortTh label="Due (₹)" k="duePay" sorting={sorting} align="right" />
              <SortTh label="Status" k="status" sorting={sorting} />
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => {
              const waiting = notStarted(r.status);
              return (
                <tr key={r.id}>
                  <td data-label="PO"><Link className="record-link" to={`/purchase-orders/${r.id}`} title={`Created ${formatDate(r.createdAt)}`}>{r.number}</Link></td>
                  <td data-label="Vendor"><VendorName name={r.vendor.name} /></td>
                  <td data-label="Due by"><DueBy row={r} /></td>
                  <td data-label="SKUs" className="po-num">{r.lines}</td>
                  <td data-label="Units" className="po-num"><strong>{units(r.units)}</strong></td>
                  <td data-label="GRN done">
                    {waiting ? dash : (
                      <span className="po-grn" title={`${units(r.dispatched)} dispatched · ${r.grns} ${r.grns === 1 ? 'GRN' : 'GRNs'}`}>
                        <span className="po-bar" aria-hidden="true">
                          <span className="received" style={{ flexGrow: r.received }} />
                          <span className="transit" style={{ flexGrow: r.inTransit }} />
                          <span style={{ flexGrow: Math.max(0, r.units - r.received - r.inTransit) }} />
                        </span>
                        <span><strong>{units(r.received)}</strong>{r.inTransit > 0 && <span className="cell-subtext">{units(r.inTransit)} in transit</span>}</span>
                      </span>
                    )}
                  </td>
                  <td data-label="Short" className="po-num">{waiting ? dash : r.short ? <strong className="short-qty">{units(r.short)}</strong> : zero}</td>
                  <td data-label="Outstanding" className="po-num">{waiting ? dash : r.outstanding ? <strong>{units(r.outstanding)}</strong> : zero}</td>
                  <td data-label="Amount (₹)" className="po-num">{r.amount === null ? '—' : money(r.amount)}</td>
                  <td data-label="Due (₹)" className="po-num">{waiting ? dash : r.due === null ? '—' : r.due ? money(r.due) : <span className="muted">0.00</span>}</td>
                  <td data-label="Status">
                    <span className="po-status">
                      <ListStatus status={r.status} />
                      {canRaise && r.status === 'DRAFT' && <button type="button" className="btn btn-sm raise-btn" onClick={() => onRaise(r)}>Raise PO</button>}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** A vendor's own purchase orders, with what is left to send and the Accept button. */
function VendorPoTable({ rows, onAccept }: { rows: PoRow[]; onAccept: (r: PoRow) => void }) {
  const { sorted, sorting } = useSort(rows, VENDOR_SORT_BY, { key: 'number', dir: 'desc' }, 'erp:sort:purchase-orders');
  return (
    <>
      <div className="mobile-sort">
        <SortBar
          sorting={sorting}
          options={[
            { key: 'number', label: 'PO' },
            { key: 'created', label: 'Created' },
            { key: 'due', label: 'Due by' },
            { key: 'lines', label: 'SKUs' },
            { key: 'units', label: 'Units' },
            { key: 'dispatched', label: 'Dispatched' },
            { key: 'received', label: 'GRN done' },
            { key: 'short', label: 'Short' },
            { key: 'outstanding', label: 'To send' },
            { key: 'amount', label: 'Amount' },
            { key: 'duePay', label: 'Due' },
            { key: 'status', label: 'Status' },
          ]}
        />
      </div>
      <div className="card table-wrap">
        <table className="cards nowrap">
          <thead>
            <tr>
              <SortTh label="PO" k="number" sorting={sorting} />
              <SortTh label="Created" k="created" sorting={sorting} />
              <SortTh label="Due by" k="due" sorting={sorting} />
              <SortTh label="SKUs" k="lines" sorting={sorting} />
              <SortTh label="Units" k="units" sorting={sorting} />
              <SortTh label="Dispatched" k="dispatched" sorting={sorting} />
              <SortTh label="GRN done" k="received" sorting={sorting} />
              <SortTh label="Short" k="short" sorting={sorting} />
              <SortTh label="To send" k="outstanding" sorting={sorting} />
              <SortTh label="Amount (₹)" k="amount" sorting={sorting} />
              <SortTh label="Due (₹)" k="duePay" sorting={sorting} />
              <SortTh label="Status" k="status" sorting={sorting} />
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => {
              const waiting = notStarted(r.status);
              const toSend = Math.max(0, r.outstanding - r.inTransit);
              return (
                <tr key={r.id}>
                  <td><Link className="record-link" to={`/purchase-orders/${r.id}`}>{r.number}</Link></td>
                  <td className="muted">{formatDate(r.createdAt)}</td>
                  <td><DueBy row={r} /></td>
                  <td>{r.lines}</td>
                  <td>{r.units}</td>
                  <td title={waiting ? undefined : `${r.dispatches} ${r.dispatches === 1 ? 'dispatch' : 'dispatches'}${r.inTransit ? `, ${r.inTransit} units in transit` : ''}`}>{waiting ? dash : r.dispatched || zero}</td>
                  <td title={waiting ? undefined : `${r.grns} ${r.grns === 1 ? 'GRN' : 'GRNs'}`}>{waiting ? dash : <ReceiptProgress received={r.received} total={r.units} />}</td>
                  <td>{waiting ? dash : r.short ? <strong className="short-qty">{r.short}</strong> : zero}</td>
                  <td title={r.inTransit ? `${r.inTransit} in transit` : undefined}>{waiting ? dash : toSend ? <strong>{toSend}</strong> : zero}</td>
                  <td>{r.amount === null ? '—' : money(r.amount)}</td>
                  <td>{waiting ? dash : r.due === null ? '—' : r.due ? money(r.due) : <span className="muted">0.00</span>}</td>
                  <td>{r.status === 'RAISED' ? <button type="button" className="btn" onClick={() => onAccept(r)}>Accept PO</button> : <PoStatus status={r.status} />}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

/**
 * Where the listed POs' units are, ordered → received at our warehouse. Short is what came in under count at GRN;
 * whatever the vendor still owes for it is already inside outstanding.
 */
function VendorDeliveryProgress({ rows, p }: { rows: PoRow[]; p: Progress }) {
  const awaiting = rows.reduce((total, row) => total + (row.status === 'RAISED' ? row.units : 0), 0);
  const toSend = rows.reduce((total, row) => total + (isOpenPo(row.status) ? Math.max(0, row.outstanding - row.inTransit) : 0), 0);
  const stages = [
    { label: 'Received', quantity: p.received, tone: 'received' },
    { label: 'In transit', quantity: p.inTransit, tone: 'transit' },
    { label: 'To send', quantity: toSend, tone: 'unsent' },
    ...(awaiting > 0 ? [{ label: 'Awaiting your acceptance', quantity: awaiting, tone: 'unaccepted' }] : []),
  ];

  return (
    <section className="card vendor-delivery" aria-label="Delivery progress of the listed purchase orders">
      <h2>{units(toSend)} units to send</h2>
      <div className="vendor-delivery-bar" aria-hidden="true">
        {stages.filter(({ quantity }) => quantity > 0).map(({ label, quantity, tone }) => (
          <span key={label} className={tone} style={{ flex: quantity }} />
        ))}
      </div>
      <ul className="vendor-delivery-legend">
        {stages.map(({ label, quantity, tone }) => (
          <li key={label}><span className={tone} aria-hidden="true" /><strong>{units(quantity)}</strong> {label}</li>
        ))}
      </ul>
      <details className="vendor-delivery-details">
        <summary>View details</summary>
        <ProgressStrip p={p} grns={rows.reduce((total, row) => total + row.grns, 0)} />
      </details>
    </section>
  );
}

const progressTiles = (p: Progress, grns: number | null) => [
  { label: 'Ordered', value: p.units, note: p.amount === null ? 'units on these POs' : `₹${money(p.amount)}`, tone: '', info: 'All units on these purchase orders, including drafts not sent to vendors yet. The ₹ figure is their value at the vendors\' Wh TP.' },
  { label: 'Dispatched', value: p.dispatched, note: `${pct(p.dispatched, p.units)} of ordered`, tone: '', info: 'Every unit vendors have sent so far, whether it has reached us or not. A running total, counted up to the PO quantity.' },
  { label: 'In transit', value: p.inTransit, note: 'sent, GRN pending', tone: '', info: 'Sent by the vendor but not GRN\'d yet: on the road, or at our warehouse waiting to be counted. Moves to GRN done once counted.' },
  { label: 'GRN done', value: p.received, note: `${pct(p.received, p.units)} received${grns === null ? '' : ` · ${grns} ${grns === 1 ? 'GRN' : 'GRNs'}`}`, tone: p.received ? 'received-qty' : '', info: 'Units counted in at our warehouse. When a dispatch is GRN\'d, its units move from In transit to here.' },
  { label: 'Short at GRN', value: p.short, note: p.short ? 'came in under count' : 'nothing short', tone: p.short ? 'short-qty' : '', info: 'Units that arrived fewer than the vendor sent, over all GRNs. They go back to the vendor as outstanding until sent again.' },
  { label: 'Outstanding', value: p.outstanding, note: 'still to be received', tone: '', info: 'Ordered minus GRN done: what vendors still have to deliver. In-transit units are included, as they are not counted in yet.' },
];

/** Every count behind a vendor's delivery bar. */
function ProgressStrip({ p, grns }: { p: Progress; grns: number | null }) {
  const tiles = progressTiles(p, grns);
  return (
    <div className="card po-progress" aria-label="Delivery progress of the listed purchase orders">
      {tiles.map((t, i) => (
        <div key={t.label} className="po-progress-tile">
          <span className="po-progress-head">
            <span className="po-progress-label">{t.label}</span>
            <InfoTip label={t.label} text={t.info} align={i >= tiles.length - 2 ? 'right' : undefined} />
          </span>
          <strong className={t.tone === 'short-qty' ? 'po-progress-value short-qty' : 'po-progress-value'}>{units(t.value)}</strong>
          <span className="po-progress-note">{t.note}</span>
        </div>
      ))}
    </div>
  );
}

/** Where the listed POs' units are: received, in transit, and still with vendors. */
function DeliveryProgress({ p, grns }: { p: Progress; grns: number | null }) {
  const rest = Math.max(0, p.units - p.received - p.inTransit);
  const tiles = progressTiles(p, grns);
  return (
    <section className="card po-delivery" aria-labelledby="po-delivery-title">
      <header>
        <h2 id="po-delivery-title">Delivery progress</h2>
        <span><strong>{pct(p.received, p.units)} received</strong>{grns !== null && ` · ${grns} ${grns === 1 ? 'GRN' : 'GRNs'}`}</span>
      </header>
      <div className="po-bar po-bar-lg" role="img" aria-label={`${units(p.received)} units received, ${units(p.inTransit)} in transit, ${units(rest)} still to come`}>
        {p.received > 0 && <span className="received" style={{ flexGrow: p.received }} />}
        {p.inTransit > 0 && <span className="transit" style={{ flexGrow: p.inTransit }} />}
        {rest > 0 && <span className="rest" style={{ flexGrow: rest }} />}
      </div>
      <ul className="po-legend">
        <li><span className="received" aria-hidden="true" />Received</li>
        <li><span className="transit" aria-hidden="true" />In transit</li>
        <li><span className="rest" aria-hidden="true" />Still to come</li>
      </ul>
      <div className="po-delivery-tiles">
        {tiles.map((t, i) => (
          <div key={t.label}>
            <strong className={t.tone || undefined}>{units(t.value)}</strong>
            <span>{t.label} <InfoTip label={t.label} text={t.info} align={i >= tiles.length - 2 ? 'right' : undefined} /></span>
          </div>
        ))}
      </div>
    </section>
  );
}

type AsinRow = AsinGroup & Progress & { vendors: number };

const ASIN_SORT = {
  asin: (r: AsinRow) => r.asin ?? r.skus[0] ?? null,
  title: (r: AsinRow) => r.title,
  pos: (r: AsinRow) => r.purchaseOrders.length,
  vendors: (r: AsinRow) => r.vendors,
  units: (r: AsinRow) => r.units,
  dispatched: (r: AsinRow) => r.dispatched,
  inTransit: (r: AsinRow) => r.inTransit,
  received: (r: AsinRow) => r.received,
  short: (r: AsinRow) => r.short,
  outstanding: (r: AsinRow) => r.outstanding,
  amount: (r: AsinRow) => r.amount,
};

/** One row per ASIN with its totals across POs; opening a row lists each PO that holds it. */
function AsinTable({ groups }: { groups: AsinGroup[] }) {
  const rows = useMemo<AsinRow[]>(() => groups.map((g) => ({ ...g, ...sumProgress(g.purchaseOrders), vendors: new Set(g.purchaseOrders.map((p) => p.vendor.id)).size })), [groups]);
  const { sorted, sorting } = useSort(rows, ASIN_SORT, { key: 'outstanding', dir: 'desc' }, 'erp:sort:po-asins');
  const [openKey, setOpenKey] = useState<string | null>(null);
  return (
    <>
      <div className="mobile-sort">
        <SortBar
          sorting={sorting}
          options={[
            { key: 'asin', label: 'ASIN' },
            { key: 'pos', label: 'POs' },
            { key: 'units', label: 'Ordered' },
            { key: 'received', label: 'GRN done' },
            { key: 'short', label: 'Short' },
            { key: 'outstanding', label: 'Outstanding' },
            { key: 'amount', label: 'Value' },
          ]}
        />
      </div>
      <div className="card table-wrap">
        <table className="cards nowrap">
          <thead>
            <tr>
              <SortTh label="ASIN" k="asin" sorting={sorting} />
              <th>SKU</th>
              <SortTh label="Item name" k="title" sorting={sorting} />
              <SortTh label="POs" k="pos" sorting={sorting} />
              <SortTh label="Vendors" k="vendors" sorting={sorting} />
              <SortTh label="Ordered" k="units" sorting={sorting} />
              <SortTh label="Dispatched" k="dispatched" sorting={sorting} />
              <SortTh label="In transit" k="inTransit" sorting={sorting} />
              <SortTh label="GRN done" k="received" sorting={sorting} />
              <SortTh label="Short" k="short" sorting={sorting} />
              <SortTh label="Outstanding" k="outstanding" sorting={sorting} />
              <SortTh label="Value (₹)" k="amount" sorting={sorting} />
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => {
              const open = openKey === r.key;
              return (
                <Fragment key={r.key}>
                  <tr
                    className={open ? 'row-link asin-row open' : 'row-link asin-row'}
                    tabIndex={0}
                    aria-expanded={open}
                    onClick={() => setOpenKey(open ? null : r.key)}
                    onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setOpenKey(open ? null : r.key))}
                  >
                    <td style={{ fontWeight: 500 }}>
                      <svg className={open ? 'chev open' : 'chev'} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>{' '}
                      {r.asin ?? <span className="muted">No ASIN</span>}
                    </td>
                    <td className="muted" title={r.skus.join(', ')}>{r.skus[0]}{r.skus.length > 1 ? ` +${r.skus.length - 1}` : ''}</td>
                    <td className="muted" title={r.title ?? undefined} style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.title ?? '—'}</td>
                    <td>{r.purchaseOrders.length}</td>
                    <td>{r.vendors}</td>
                    <td>{units(r.units)}</td>
                    <td>{units(r.dispatched)}</td>
                    <td>{r.inTransit ? units(r.inTransit) : <span className="muted">0</span>}</td>
                    <td>{r.received ? <>{units(r.received)} <span className="muted">({pct(r.received, r.units)})</span></> : <span className="muted">0</span>}</td>
                    <td>{r.short ? <strong className="short-qty">{units(r.short)}</strong> : <span className="muted">0</span>}</td>
                    <td>{r.outstanding ? <strong>{units(r.outstanding)}</strong> : <span className="muted">0</span>}</td>
                    <td>{r.amount === null ? '—' : money(r.amount)}</td>
                  </tr>
                  {open && (
                    <tr className="asin-detail">
                      <td colSpan={12}>
                        <table className="dense">
                          <thead>
                            <tr>
                              <th>PO</th>
                              <th>Vendor</th>
                              <th>Sales order</th>
                              <th>Status</th>
                              <th>Ordered</th>
                              <th>Dispatched</th>
                              <th>In transit</th>
                              <th>GRN done</th>
                              <th>Short</th>
                              <th>Outstanding</th>
                            </tr>
                          </thead>
                          <tbody>
                            {r.purchaseOrders.map((p) => (
                              <tr key={p.id}>
                                <td><Link className="record-link" to={`/purchase-orders/${p.id}`}>{p.number}</Link></td>
                                <td>{p.vendor.name}</td>
                                <td><Link to={`/sales-orders/${p.salesOrder.id}`}>{p.salesOrder.poNo}</Link></td>
                                <td><ListStatus status={p.status} /></td>
                                <td>{p.units}</td>
                                <td>{notStarted(p.status) ? <span className="muted">—</span> : p.dispatched}</td>
                                <td>{p.inTransit || <span className="muted">0</span>}</td>
                                <td>{p.received || <span className="muted">0</span>}</td>
                                <td>{p.short ? <strong className="short-qty">{p.short}</strong> : <span className="muted">0</span>}</td>
                                <td>{notStarted(p.status) ? <span className="muted">—</span> : p.outstanding}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
