import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useLive } from '../lib/live';
import { formatDateOnly } from '../lib/dates';
import { afkProfitPercent } from '../lib/items';
import { useAuth } from '../auth/AuthContext';
import { BackLink } from '../components/BackLink';
import { Modal } from '../components/Modal';
import { AllocationModal } from '../components/AllocationModal';
import { PoStatus, SoStatus, type PoStatusValue, type SalesOrderStatusValue } from '../components/PoStatus';
import { Funnel } from '../components/Funnel';
import { warehouseLabel, type Funnel as FunnelData, type PoLine } from '../lib/types';
import { usePpoEnabled } from '../lib/settings';

const money = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
const qtyOrDash = (n: number | null) => (n == null ? '—' : n);
const allocatedQty = (line: PoLine) => line.allocations.reduce((sum, allocation) => sum + allocation.qty, 0);
const warehouseReserved = (line: PoLine) => line.warehouseReservedQty ?? 0;
const coveredQty = (line: PoLine) => allocatedQty(line) + warehouseReserved(line);

function unassignedReason(line: PoLine) {
  if (!line.productId) return 'This SKU is not in Items';
  if (!line.options?.length) return 'No vendor is linked to this SKU';
  if (line.afkRate == null) return 'AFK price is missing in Items';
  if (!line.options.some((option) => option.eligible)) return 'No vendor price gives a profit';
  if (line.needsVendorPick) return 'Please choose a vendor';
  return 'No vendor chosen yet';
}

const skuWord = (n: number) => (n === 1 ? 'SKU' : 'SKUs');
const unitWord = (n: number) => (n === 1 ? 'unit' : 'units');

interface Po {
  id: string;
  poNo: string;
  status: SalesOrderStatusValue;
  expectedDate: string | null;
  lines: PoLine[];
}

interface MadePo {
  id: string;
  number: string;
  vendor: string;
  status: PoStatusValue;
  progress: { units: number; dispatched: number; received: number; inTransit: number; outstanding: number } | null;
}

interface SegregationRequest {
  id: string;
  lineId: string;
  requestedQty: number;
  acceptedQty: number | null;
  status: 'PENDING' | 'ACCEPTED' | 'PARTIAL' | 'REJECTED';
  reason: string | null;
  vendor: { id: string; name: string; warehouseName: string | null };
  line: { sku: string };
}

export function PurchaseOrderView() {
  const { id } = useParams();
  const navigate = useNavigate();
  const role = useAuth().user?.role;
  const isAdmin = role === 'ADMIN';
  const canConfirm = role === 'ADMIN' || role === 'PURCHASE';
  const ppoEnabled = usePpoEnabled();
  const canEditVendors = role === 'ADMIN' || role === 'PURCHASE' || role === 'SALES';
  const [confirming, setConfirming] = useState(false);
  const [editingLine, setEditingLine] = useState<PoLine | null>(null);
  const [choosingLine, setChoosingLine] = useState<PoLine | null>(null);
  const [chosenVendorId, setChosenVendorId] = useState('');
  const [po, setPo] = useState<Po | null>(null);
  const [madePos, setMadePos] = useState<MadePo[]>([]);
  const [segregationRequests, setSegregationRequests] = useState<SegregationRequest[]>([]);
  const [funnel, setFunnel] = useState<FunnelData | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [tab, setTab] = useState<'lines' | 'vendors'>('lines');
  const [pinShortfalls, setPinShortfalls] = useState(false);

  const load = () =>
    api<{ purchaseOrder: Po; vendorPos: MadePo[]; funnel: FunnelData; segregationRequests: SegregationRequest[] }>(`/purchase-orders/${id}`)
      .then((result) => {
        setPo(result.purchaseOrder);
        setMadePos(result.vendorPos);
        setSegregationRequests(result.segregationRequests);
        setFunnel(result.funnel);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load sales order'));

  useEffect(() => {
    setPinShortfalls(false);
    load();
  }, [id]);
  // PPO replies can unblock Create purchase orders; keep this page in sync
  useLive(load);

  const vendorSummary = useMemo(() => {
    const vendors = new Map<string, { name: string; qty: number; cost: number; profit: number; hasUnknownRate: boolean; lines: number }>();
    for (const line of po?.lines ?? []) {
      for (const allocation of line.allocations) {
        const current = vendors.get(allocation.vendor.id) ?? { name: warehouseLabel(allocation.vendor), qty: 0, cost: 0, profit: 0, hasUnknownRate: false, lines: 0 };
        current.qty += allocation.qty;
        current.cost += allocation.qty * Number(allocation.whRate ?? 0);
        current.profit += allocation.qty * (Number(line.unitCost) - Number(allocation.whRate ?? 0));
        current.hasUnknownRate ||= allocation.whRate == null;
        current.lines += 1;
        vendors.set(allocation.vendor.id, current);
      }
    }
    return [...vendors.entries()].sort(([, a], [, b]) => a.name.localeCompare(b.name));
  }, [po]);

  const needle = q.trim().toLowerCase();
  const shownLines = useMemo(() => {
    const filtered = (po?.lines ?? []).filter(
      (line) => !needle || [line.sku, line.asin, line.title].some((v) => v?.toLowerCase().includes(needle)),
    );
    if (!pinShortfalls) return filtered;
    return [...filtered].sort((a, b) => {
      const aShort = allocatedQty(a) < a.qty ? 0 : 1;
      const bShort = allocatedQty(b) < b.qty ? 0 : 1;
      return aShort - bShort || a.sku.localeCompare(b.sku);
    });
  }, [po, needle, pinShortfalls]);

  function focusShortfallLines() {
    setTab('lines');
    setQ('');
    setPinShortfalls(true);
    requestAnimationFrame(() => {
      document.getElementById('order-lines')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  if (!po) return error ? <div className="alert">{error}</div> : <div className="splash">Loading…</div>;

  const totalQty = po.lines.reduce((sum, line) => sum + line.qty, 0);
  const totalAmount = po.lines.reduce((sum, line) => sum + line.qty * Number(line.unitCost), 0);
  const shortLines = po.lines.filter((line) => coveredQty(line) < line.qty).length;
  const shortQty = po.lines.reduce((sum, line) => sum + Math.max(0, line.qty - coveredQty(line)), 0);
  const pickLines = po.lines.filter((line) => line.needsVendorPick).length;
  const canShare = segregationRequests.length > 0 || po.lines.some((line) =>
    line.productId && (
      line.options?.some((option) => option.eligible)
      || (line.warehouseQty ?? 0) > 0
      || warehouseReserved(line) > 0
    ),
  );
  const needsVendorReply = ppoEnabled && po.lines.some((line) => line.allocations.length > 0);
  const vendorsReady = !needsVendorReply || (
    segregationRequests.length > 0
    && !segregationRequests.some((r) => r.status === 'PENDING')
    && po.lines.every((line) => line.allocations.every((a) =>
      segregationRequests.some((r) => r.lineId === line.id && r.vendor.id === a.vendor.id && r.acceptedQty === a.qty),
    ))
  );
  const canCreatePos = shortLines === 0 && vendorsReady && (vendorSummary.length > 0 || po.lines.every((line) => warehouseReserved(line) >= line.qty));

  const draft = po.status === 'UNCONFIRMED';
  const pendingReplies = segregationRequests.filter((r) => r.status === 'PENDING').length;
  const pickSku = po.lines.find((line) => line.needsVendorPick)?.sku;
  const nextStep = pickLines > 0
    ? {
        title: pickLines === 1 && pickSku ? `Choose a vendor for ${pickSku}` : `Choose a vendor for ${pickLines} ${skuWord(pickLines)}`,
        detail: 'These vendors have the same price, delivery time, and stock, so the system cannot pick one.',
      }
    : !ppoEnabled
      ? shortLines > 0
        ? {
            title: shortLines === 1 ? '1 SKU still needs a vendor' : `${shortLines} SKUs still need a vendor`,
            detail: `${shortQty} ${unitWord(shortQty)} are not covered yet. Assign a vendor, or check rates in Items.`,
          }
        : {
            title: 'Purchase orders are created automatically',
            detail: 'Every unit has a vendor. Draft purchase orders are created without a Pre Purchase Order. An admin then raises them.',
          }
      : !segregationRequests.length
      ? {
          title: 'Send the Pre Purchase Order',
          detail: 'Each SKU already has a vendor. Send the request so the vendor can confirm how many units they can supply.',
        }
      : pendingReplies > 0
        ? {
            title: pendingReplies === 1 ? 'Waiting for 1 vendor reply' : `Waiting for ${pendingReplies} vendor replies`,
            detail: 'Open Pre Purchase Orders to see who still needs to reply.',
          }
        : shortLines > 0
          ? {
              title: shortLines === 1 ? '1 SKU still needs a vendor' : `${shortLines} SKUs still need a vendor`,
              detail: `${shortQty} ${unitWord(shortQty)} are not covered yet. Find the next vendor, or check rates in Items.`,
            }
          : {
              title: 'Create the purchase orders',
              detail: 'Every vendor has replied. Create purchase orders to finish this sales order.',
            };
  const askedOn = (line: PoLine) => new Set(segregationRequests.filter((r) => r.lineId === line.id).map((r) => r.vendor.id));
  const chooseOptions = (line: PoLine) => (line.options ?? []).filter((option) => option.eligible && !askedOn(line).has(option.vendorId));
  const editButton = (line: PoLine, inTable = false) => {
    if (!draft || !canEditVendors || !line.productId || !line.options?.length) return null;
    if (segregationRequests.some((r) => r.lineId === line.id && r.status === 'PENDING')) return null;
    if (line.needsVendorPick) {
      return (
        <button
          type="button"
          className={inTable ? 'table-action' : 'btn btn-quiet btn-sm'}
          onClick={() => { setChoosingLine(line); setChosenVendorId(''); }}
        >
          Choose vendor
        </button>
      );
    }
    if (segregationRequests.some((r) => r.lineId === line.id)) return null;
    const canAssign = line.options.some((o) => o.eligible);
    return (
      <button
        type="button"
        className={inTable ? 'table-action' : 'btn btn-quiet btn-sm'}
        onClick={() => setEditingLine(line)}
      >
        {!canAssign ? 'Review rates' : line.allocations.length ? 'Change vendor' : 'Assign vendor'}
      </button>
    );
  };

  async function chooseVendor() {
    if (!choosingLine || !chosenVendorId || busy) return;
    setBusy(true);
    setError('');
    try {
      await api(`/segregation/lines/${choosingLine.id}/choose`, { method: 'POST', body: { vendorId: chosenVendorId } });
      setChoosingLine(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not assign the vendor');
    } finally {
      setBusy(false);
    }
  }

  // what deleting this sales order would take with it
  const raisedPos = madePos.filter((p) => p.status !== 'DRAFT');
  const acceptedPos = madePos.filter((p) => p.status !== 'DRAFT' && p.status !== 'RAISED');
  // once vendors have been told about a PO, the order number must be typed to delete it
  const needsTyping = raisedPos.length > 0;
  const confirmed = !needsTyping || typed.trim() === po.poNo;
  const canDelete = isAdmin && !madePos.some((p) => p.progress?.dispatched);

  function closeDeleteConfirmation() {
    if (!busy) setDeleting(false);
  }

  async function confirmOrder() {
    setBusy(true);
    setError('');
    try {
      await api(`/purchase-orders/${id}/confirm`, { method: 'POST' });
      setConfirming(false);
      await load();
    } catch (err) {
      setConfirming(false);
      setError(err instanceof Error ? err.message : 'Could not confirm the sales order');
    } finally {
      setBusy(false);
    }
  }

  async function shareSegregation() {
    setBusy(true);
    setError('');
    try {
      await api(`/segregation/orders/${id}/share`, { method: 'POST' });
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not send the Pre Purchase Orders'); }
    finally { setBusy(false); }
  }

  async function remove() {
    if (!deleting || !canDelete || !confirmed || busy) return;
    setBusy(true);
    setError('');
    try {
      await api(`/purchase-orders/${id}`, { method: 'DELETE' });
      navigate('/sales-orders');
    } catch (err) {
      setDeleting(false);
      setError(err instanceof Error ? err.message : 'Could not delete the sales order');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <BackLink to="/sales-orders">Sales Order</BackLink>
      <header className="page-head tone-green">
        <h1 className="po-title">
          Sales order {po.poNo}
          <SoStatus status={po.status} large />
        </h1>
        <p>
          {po.lines.length} {skuWord(po.lines.length)} · {totalQty} {unitWord(totalQty)} · ₹{money(totalAmount)}
          {po.expectedDate ? ` · expected ${formatDateOnly(po.expectedDate)}` : ''}
        </p>
      </header>

      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}
      {po.status === 'UNCONFIRMED' && canConfirm && (
        <section className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, padding: '16px 20px', marginBottom: 18, flexWrap: 'wrap' }}>
          <div>
            <strong style={{ fontWeight: 500, display: 'block' }}>{nextStep.title}</strong>
            <p className="muted" style={{ margin: '6px 0 0' }}>
              {nextStep.detail}
              {ppoEnabled && segregationRequests.length > 0 && (
                <>
                  {' '}
                  <Link to="/pre-purchase-orders">Open Pre Purchase Orders</Link>.
                </>
              )}
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {ppoEnabled && <button className="btn btn-quiet" disabled={busy || !canShare} onClick={shareSegregation}>{segregationRequests.length ? 'Find next vendor' : 'Send Pre Purchase Orders'}</button>}
            <button className="btn" disabled={!canCreatePos} onClick={() => setConfirming(true)}>Create purchase orders</button>
          </div>
        </section>
      )}
      {po.status === 'CONFIRMED' && funnel && (
        <section className="sales-order-progress" aria-label="Sales order progress">
          <Funnel data={funnel} />
        </section>
      )}
      {draft && shortLines === 0 && (
        <div className="alert alert-ok" style={{ marginBottom: 24 }}>
          {!ppoEnabled ? 'Every unit is covered. Draft purchase orders are created automatically.' : segregationRequests.length ? 'Every unit is covered. You can create the purchase orders.' : 'Every unit now has a vendor. You can send the Pre Purchase Orders.'}
        </div>
      )}
      {shortLines > 0 && pickLines === 0 && (
        <button
          type="button"
          className={`confirmation-warning confirmation-warning-action${pinShortfalls ? ' is-active' : ''}`}
          style={{ marginBottom: 24, width: '100%', textAlign: 'left', cursor: 'pointer' }}
          onClick={focusShortfallLines}
        >
          <strong>{shortLines === 1 ? '1 SKU still needs a vendor or a vendor reply.' : `${shortLines} SKUs still need a vendor or a vendor reply.`}</strong>
          {' '}Click to show {shortLines === 1 ? 'that SKU' : 'those SKUs'} first.
        </button>
      )}

      <div className="tabs" role="tablist" id="order-lines">
        <button role="tab" aria-selected={tab === 'lines'} className={tab === 'lines' ? 'tab active' : 'tab'} onClick={() => setTab('lines')}>
          SKUs ({po.lines.length})
        </button>
        <button role="tab" aria-selected={tab === 'vendors'} className={tab === 'vendors' ? 'tab active' : 'tab'} onClick={() => { setTab('vendors'); setPinShortfalls(false); }}>
          By vendor ({vendorSummary.length})
        </button>
      </div>

      {tab === 'lines' && (
      <section>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, marginBottom: 12, flexWrap: 'wrap' }}>
          <span className="muted">
            {pinShortfalls
              ? `${shortLines} ${skuWord(shortLines)} still need a vendor, shown first`
              : q
                ? `${shownLines.length} of ${po.lines.length} ${skuWord(po.lines.length)}`
                : `${po.lines.length} ${skuWord(po.lines.length)}`}
          </span>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            {pinShortfalls && (
              <button type="button" className="btn btn-quiet btn-sm" onClick={() => setPinShortfalls(false)}>
                Clear highlight
              </button>
            )}
            <input className="input search-box" placeholder="Search SKU, ASIN or title" value={q} onChange={(e) => { setQ(e.target.value); setPinShortfalls(false); }} />
          </div>
        </div>
        <div className="card table-wrap items-table">
          <table className="dense grouped sticky-cols">
            <thead>
              <tr>
                <th className="stick-a">SKU (External Id)</th>
                <th className="stick-b">Title</th>
                <th>Requested</th>
                <th>Unit cost (₹)</th>
                <th className="vcol vstart">Vendor warehouse</th>
                <th className="vcol">Qty</th>
                <th className="vcol">Wh TP (₹)</th>
                {draft && <th className="vcol" title="Based on the current AFK TP in Items and the assigned Wh TP">AFK profit %</th>}
                <th className="vcol" title="Quantity × (order unit cost − assigned Wh TP)">Order profit (₹)</th>
                <th>Action</th>
                <th>ASIN</th>
                <th>Total cost (₹)</th>
                <th>Id type</th>
                <th>Model number</th>
                <th>HSN</th>
                <th>Window type</th>
                <th>Expected date</th>
                <th>ASN qty</th>
                <th>Accepted qty</th>
                <th>Received qty</th>
                <th>Outstanding qty</th>
              </tr>
            </thead>
            {shownLines.map((line) => {
              // one row per warehouse reserve / vendor share; the line's own cells span them
              const isShort = coveredQty(line) < line.qty;
              const whQty = warehouseReserved(line);
              const showWhRow = whQty > 0;
              const vendorRows = line.allocations.length ? line.allocations : (showWhRow ? [] : [null]);
              const displayRows: Array<PoLine['allocations'][number] | 'warehouse' | null> = [
                ...(showWhRow ? (['warehouse'] as const) : []),
                ...vendorRows,
              ];
              const span = Math.max(1, displayRows.length);
              return (
                <tbody key={line.id} className={pinShortfalls && isShort ? 'line-shortfall' : undefined}>
                  {displayRows.map((allocation, i) => (
                    <tr key={allocation === 'warehouse' ? 'wh' : allocation?.id ?? 'none'} className={i === span - 1 ? 'last' : undefined}>
                      {i === 0 && (
                        <>
                          <td rowSpan={span} className="ifirst stick-a"><div className="clip" title={line.sku}>{line.sku}</div></td>
                          <td rowSpan={span} className="muted stick-b"><div className="clip" title={line.title ?? undefined}>{line.title ?? '—'}</div></td>
                          <td rowSpan={span}>{line.qty}</td>
                          <td rowSpan={span}>{money(Number(line.unitCost))}</td>
                        </>
                      )}
                      {allocation === 'warehouse' ? (
                        <>
                          <td className="vcol vstart vendor-name-cell">AFK warehouse</td>
                          <td className="vcol">{whQty}</td>
                          <td className="vcol muted">Stock</td>
                          {draft && <td className="vcol muted">—</td>}
                          <td className="vcol muted">—</td>
                        </>
                      ) : allocation ? (
                        <>
                          <td className="vcol vstart vendor-name-cell">{warehouseLabel(allocation.vendor)}</td>
                          <td className="vcol">{allocation.qty}</td>
                          <td className="vcol">{allocation.whRate == null ? '—' : money(Number(allocation.whRate))}</td>
                          {draft && <td className="vcol">{afkProfitPercent(Number(allocation.whRate), line.afkRate)}</td>}
                          <td className="vcol">{allocation.whRate == null ? '—' : money(allocation.qty * (Number(line.unitCost) - Number(allocation.whRate)))}</td>
                        </>
                      ) : (
                        <td className="vcol vstart" colSpan={draft ? 5 : 4}>
                          <span className="muted">{draft ? unassignedReason(line) : 'No vendor assigned'}</span>
                        </td>
                      )}
                      {i === 0 && (
                        <>
                          <td rowSpan={span} className="line-action">{editButton(line, true)}</td>
                          <td rowSpan={span} className="muted">{line.asin ?? '—'}</td>
                          <td rowSpan={span}>{money(line.qty * Number(line.unitCost))}</td>
                          <td rowSpan={span} className="muted">{line.externalIdType ?? '—'}</td>
                          <td rowSpan={span} className="muted">{line.modelNumber ?? '—'}</td>
                          <td rowSpan={span} className="muted">{line.hsn ?? '—'}</td>
                          <td rowSpan={span} className="muted">{line.windowType ?? '—'}</td>
                          <td rowSpan={span} className="muted">{line.expectedDate ? formatDateOnly(line.expectedDate) : '—'}</td>
                          <td rowSpan={span}>{qtyOrDash(line.asnQty)}</td>
                          <td rowSpan={span}>{qtyOrDash(line.acceptedQty)}</td>
                          <td rowSpan={span}>{qtyOrDash(line.receivedQty)}</td>
                          <td rowSpan={span} className="ilast">{qtyOrDash(line.outstandingQty)}</td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              );
            })}
            {!shownLines.length && (
              <tbody>
                <tr>
                  <td colSpan={draft ? 21 : 20} className="muted">{q ? 'No SKUs match your search.' : 'No SKUs on this order.'}</td>
                </tr>
              </tbody>
            )}
          </table>
        </div>

        {/* phones: one card per line, with each vendor's share in its own block */}
        <div className="item-cards">
          {shownLines.map((line) => {
            const shortfall = Math.max(0, line.qty - coveredQty(line));
            const whQty = warehouseReserved(line);
            return (
              <article key={line.id} className={`card item-card${pinShortfalls && shortfall > 0 ? ' line-shortfall-card' : ''}`}>
                <header>
                  <div style={{ minWidth: 0 }}>
                    <strong>{line.sku}</strong>
                    <div className="muted item-card-name">{line.title ?? '—'}</div>
                  </div>
                  {shortfall > 0 && <span className="shortfall">{shortfall} {unitWord(shortfall)} still need a vendor</span>}
                </header>
                <dl className="item-card-facts">
                  <div><dt>ASIN</dt><dd>{line.asin ?? '—'}</dd></div>
                  <div><dt>Requested</dt><dd>{line.qty}</dd></div>
                  <div><dt>Unit cost</dt><dd>₹{money(Number(line.unitCost))}</dd></div>
                  <div><dt>Total cost</dt><dd>₹{money(line.qty * Number(line.unitCost))}</dd></div>
                </dl>
                <div className="item-card-vendors">
                  {whQty > 0 && (
                    <div className="item-card-vendor">
                      <div className="item-card-vendor-name">AFK warehouse</div>
                      <dl>
                        <div><dt>Qty</dt><dd>{whQty}</dd></div>
                        <div><dt>Source</dt><dd>Stock</dd></div>
                      </dl>
                    </div>
                  )}
                  {line.allocations.length ? (
                    line.allocations.map((allocation) => (
                      <div key={allocation.id} className="item-card-vendor">
                        <div className="item-card-vendor-name">{warehouseLabel(allocation.vendor)}</div>
                        <dl>
                          <div><dt>Qty</dt><dd>{allocation.qty}</dd></div>
                          <div><dt>Wh TP</dt><dd>{allocation.whRate == null ? '—' : `₹${money(Number(allocation.whRate))}`}</dd></div>
                          {draft && <div><dt>AFK profit %</dt><dd>{afkProfitPercent(Number(allocation.whRate), line.afkRate)}</dd></div>}
                          <div><dt>Order profit</dt><dd>{allocation.whRate == null ? '—' : `₹${money(allocation.qty * (Number(line.unitCost) - Number(allocation.whRate)))}`}</dd></div>
                        </dl>
                      </div>
                    ))
                  ) : whQty > 0 ? null : (
                    <div className="muted">{draft ? unassignedReason(line) : 'No vendor assigned'}</div>
                  )}
                  {editButton(line)}
                </div>
                <dl className="item-card-facts" style={{ marginBottom: 0 }}>
                  <div><dt>Id type</dt><dd>{line.externalIdType ?? '—'}</dd></div>
                  <div><dt>Model number</dt><dd>{line.modelNumber ?? '—'}</dd></div>
                  <div><dt>HSN</dt><dd>{line.hsn ?? '—'}</dd></div>
                  <div><dt>Window type</dt><dd>{line.windowType ?? '—'}</dd></div>
                  <div><dt>Expected date</dt><dd>{line.expectedDate ? formatDateOnly(line.expectedDate) : '—'}</dd></div>
                  <div><dt>ASN qty</dt><dd>{qtyOrDash(line.asnQty)}</dd></div>
                  <div><dt>Accepted qty</dt><dd>{qtyOrDash(line.acceptedQty)}</dd></div>
                  <div><dt>Received qty</dt><dd>{qtyOrDash(line.receivedQty)}</dd></div>
                  <div><dt>Outstanding qty</dt><dd>{qtyOrDash(line.outstandingQty)}</dd></div>
                </dl>
              </article>
            );
          })}
          {!shownLines.length && <div className="muted" style={{ padding: 8 }}>{q ? 'No SKUs match your search.' : 'No SKUs on this order.'}</div>}
        </div>
      </section>
      )}

      {tab === 'vendors' && (
      <section>
        <div className="card table-wrap" style={{ maxWidth: 760 }}>
          <table className="dense cards">
            <thead>
              <tr>
                <th>Vendor warehouse</th>
                <th title="How many different SKUs from this sales order this vendor makes">SKUs</th>
                <th>Units</th>
                <th>Wh TP total (₹)</th>
                <th>Order profit (₹)</th>
              </tr>
            </thead>
            <tbody>
              {vendorSummary.map(([vendorId, vendor]) => (
                <tr key={vendorId}>
                  <td><Link to={`/vendors/${vendorId}`} style={{ fontWeight: 500 }}>{vendor.name}</Link></td>
                  <td>{vendor.lines}</td>
                  <td>{vendor.qty}</td>
                  <td>{vendor.hasUnknownRate ? '—' : money(vendor.cost)}</td>
                  <td>{vendor.hasUnknownRate ? '—' : money(vendor.profit)}</td>
                </tr>
              ))}
              {vendorSummary.length > 1 && (
                <tr style={{ fontWeight: 600, background: 'var(--hover)' }}>
                  <td>Total</td>
                  <td>{vendorSummary.reduce((n, [, v]) => n + v.lines, 0)}</td>
                  <td>{vendorSummary.reduce((n, [, v]) => n + v.qty, 0)}</td>
                  <td>{vendorSummary.some(([, v]) => v.hasUnknownRate) ? '—' : money(vendorSummary.reduce((n, [, v]) => n + v.cost, 0))}</td>
                  <td>{vendorSummary.some(([, v]) => v.hasUnknownRate) ? '—' : money(vendorSummary.reduce((n, [, v]) => n + v.profit, 0))}</td>
                </tr>
              )}
              {!vendorSummary.length && <tr><td colSpan={5} className="muted">No vendor assigned yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      )}

      {/* once a vendor has dispatched, goods have moved and the order stays on record (the server refuses too) */}
      {canDelete && (
        <section className="danger-zone">
          <div>
            <strong>Delete this sales order</strong>
            <p>Removes the order, its lines and any purchase orders made from it. This cannot be undone.</p>
          </div>
          <button type="button" className="btn btn-danger" onClick={() => { setTyped(''); setDeleting(true); }}>
            Delete sales order
          </button>
        </section>
      )}

      {editingLine && (
        <AllocationModal
          salesOrderId={po.id}
          line={editingLine}
          onClose={() => setEditingLine(null)}
          onSaved={() => {
            setEditingLine(null);
            load();
          }}
        />
      )}

      {choosingLine && (
        <Modal title={`Choose vendor for ${choosingLine.sku}`} onClose={() => { if (!busy) setChoosingLine(null); }}>
          <p>
            These vendors have the same price, delivery time, and stock. Choose who should supply the remaining {Math.max(0, choosingLine.qty - coveredQty(choosingLine))} {unitWord(Math.max(0, choosingLine.qty - coveredQty(choosingLine)))}.
          </p>
          {chooseOptions(choosingLine).length ? (
            <label>
              Vendor
              <select className="input" value={chosenVendorId} onChange={(event) => setChosenVendorId(event.target.value)}>
                <option value="">Choose a vendor</option>
                {chooseOptions(choosingLine).map((option) => (
                  <option key={option.vendorId} value={option.vendorId}>
                    {warehouseLabel(option)} · price {option.whRate == null ? '—' : `₹${money(option.whRate)}`} · {option.tatDays == null ? 'no delivery time' : `${option.tatDays} day delivery`} · stock {option.inventory ?? 0}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p className="muted">No eligible vendor is left for this SKU.</p>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 20 }}>
            <button className="btn btn-quiet" type="button" disabled={busy} onClick={() => setChoosingLine(null)}>Cancel</button>
            <button className="btn" type="button" disabled={busy || !chosenVendorId} onClick={() => void chooseVendor()}>
              {busy ? 'Saving…' : 'Choose vendor'}
            </button>
          </div>
        </Modal>
      )}

      {confirming && (
        <Modal title="Confirm sales order" onClose={() => setConfirming(false)} className="confirmation-modal">
          <div className="confirmation-content">
            <div className="confirmation-intro"><span>Sales order {po.poNo}</span><p>Confirming creates one draft purchase order for each assigned vendor.</p></div>
            <div className="confirmation-summary"><div><span>Purchase orders</span><strong>{vendorSummary.length}</strong></div><div><span>Requested units</span><strong>{totalQty}</strong></div></div>
            <div className="confirmation-vendors"><div className="confirmation-vendors-head"><strong>Vendor warehouse</strong><strong>Assigned units</strong></div>{vendorSummary.map(([vid, v]) => <div key={vid} className="confirmation-vendor-row"><span>{v.name}</span><strong>{v.qty}</strong></div>)}</div>
            {shortLines > 0 && <div className="confirmation-warning">{shortQty} {unitWord(shortQty)} on {shortLines} {skuWord(shortLines)} still have no vendor.</div>}
            <div className="confirmation-footer"><button type="button" className="btn btn-quiet" onClick={() => setConfirming(false)}>Cancel</button><button className="btn" disabled={busy} onClick={confirmOrder}>{busy ? 'Confirming…' : 'Confirm sales order'}</button></div>
          </div>
        </Modal>
      )}

      {deleting && (
        <Modal title={`Permanently delete sales order ${po.poNo}?`} onClose={closeDeleteConfirmation}>
          <div className="alert" style={{ marginBottom: 16 }}>
            This cannot be undone. Everything below is permanently deleted.
          </div>
          <ul className="delete-list">
            <li>
              The sales order <strong>{po.poNo}</strong> and its <strong>{po.lines.length}</strong> {po.lines.length === 1 ? 'line' : 'lines'}.
            </li>
            {madePos.length > 0 ? (
              <li>
                <strong>
                  {madePos.length} purchase {madePos.length === 1 ? 'order' : 'orders'}
                </strong>{' '}
                made from it, all deleted along with it:
                <div className="delete-pos">
                  {madePos.map((p) => (
                    <div key={p.id}>
                      <span>
                        {p.number} · {p.vendor}
                      </span>
                      <PoStatus status={p.status} />
                    </div>
                  ))}
                </div>
              </li>
            ) : (
              <li>No purchase orders were made from this order.</li>
            )}
            {raisedPos.length > 0 && (
              <li className="delete-warn">
                {raisedPos.length} of these {raisedPos.length === 1 ? 'has' : 'have'} already been raised to vendors
                {acceptedPos.length > 0 ? `, and ${acceptedPos.length} ${acceptedPos.length === 1 ? 'has' : 'have'} been accepted by the vendor` : ''}. The vendors will lose access to
                {raisedPos.length === 1 ? ' it' : ' them'}.
              </li>
            )}
          </ul>
          {needsTyping && (
            <div className="field" style={{ marginTop: 16 }}>
              <label htmlFor="confirm-so">
                Type <strong>{po.poNo}</strong> to confirm
              </label>
              <input id="confirm-so" className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" disabled={busy} />
            </div>
          )}
          <div className="sales-order-delete-actions">
            <button type="button" className="btn btn-quiet" autoFocus disabled={busy} onClick={closeDeleteConfirmation}>
              Keep sales order
            </button>
            <button type="button" className="btn btn-danger-solid" disabled={busy || !canDelete || !confirmed} onClick={remove}>
              {busy ? 'Deleting…' : 'Yes, delete sales order'}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
