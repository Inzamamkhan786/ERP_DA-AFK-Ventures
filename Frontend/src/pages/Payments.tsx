import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useLive } from '../lib/live';
import { formatDate, formatDateOnly } from '../lib/dates';
import { useAuth } from '../auth/AuthContext';
import { PayStatus, PayUtrModal } from '../components/PayUtrModal';
import { TableLoading } from '../components/TableFeedback';

interface Payment {
  id: string;
  amount: number;
  utr: string;
  paidAt: string;
  note: string | null;
}

interface Shipment {
  id: string;
  number: string;
  dispatchedAt: string;
  unitsSent: number;
  claim: number | null;
  purchaseOrder: { id: string; number: string };
  vendor: { id: string; name: string };
  salesOrder: { id: string; poNo: string; expectedDate: string | null };
  grn: { id: string; number: string; receivedAt: string; units: number } | null;
  payable: number | null;
  paid: number;
  due: number | null;
  outstanding: number | null;
  overdue: number | null;
  upcoming: number | null;
  status: 'WAITING_GRN' | 'DUE' | 'PART_PAID' | 'PAID';
  payments: Payment[];
}

interface PoPay {
  id: string;
  number: string;
  status: string;
  vendor: { id: string; name: string };
  salesOrder: { id: string; poNo: string; expectedDate: string | null };
  paid: number;
  unpaid: number | null;
  outstanding: number | null;
  overdue: number | null;
  upcoming: number | null;
  shipments: Shipment[];
}

interface SoPay {
  id: string;
  poNo: string;
  expectedDate: string | null;
  paid: number;
  outstanding: number | null;
  overdue: number | null;
  upcoming: number | null;
  purchaseOrders: PoPay[];
}

interface Payload {
  canPay: boolean;
  totals: { paid: number; outstanding: number | null; overdue: number | null; upcoming: number | null };
  salesOrders: SoPay[];
  purchaseOrders: PoPay[];
}

type StaffView = 'outstanding' | 'overdue' | 'paid' | 'all';
type VendorView = 'upcoming' | 'paid' | 'all';

const money = (n: number | null) => (n === null ? '—' : n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

const hasAmount = (n: number | null) => n !== null && n > 0.009;

const HELP = {
  outstanding: 'Unpaid GRN money whose sales-order expected date has not passed yet. Payment starts only after GRN.',
  paid: 'Amount already transferred to the vendor and recorded with a UTR.',
  overdue: 'Unpaid GRN money after the sales-order expected date has passed.',
  allSo: 'Every raised purchase order, grouped under its sales order.',
  upcoming: 'GRN amount AFK still owes you. This is what is left after payments already received.',
  allPo: 'Every purchase order raised to you.',
  payable: 'GRN quantity × Wh TP, plus GST. Short units are not payable until they are received.',
  toPay: 'GRN is done and nothing has been paid on this PO yet.',
  partial: 'Some of the GRN payable has been paid. The rest is still due.',
  fullyPaid: 'Every GRN payable on this purchase order has been paid and recorded with a UTR.',
  utr: 'Bank reference of the transfer. A payment is recorded only with a UTR.',
} as const;

/** Floating explanation shown when the pointer rests on a finance label. */
function HoverTip({ text, children, align }: { text: string; children: ReactNode; align?: 'right' }) {
  return (
    <span className={align === 'right' ? 'hover-tip right' : 'hover-tip'}>
      {children}
      <span role="tooltip" className="hover-tip-text">{text}</span>
    </span>
  );
}

/** Admin highlight: unpaid GRN with nothing paid yet, or only partly paid. */
function payNeed(po: PoPay): 'pay' | 'partial' | null {
  const unpaid = (po.outstanding ?? 0) + (po.overdue ?? 0);
  if (unpaid <= 0.009) return null;
  return po.paid > 0.009 ? 'partial' : 'pay';
}

/** Every dispatch is GRN'd and every GRN payable is fully paid. */
function poFullyPaid(po: PoPay): boolean {
  if (!(po.paid > 0.009) || po.unpaid === null || po.unpaid > 0.009) return false;
  if (!po.shipments.length || po.shipments.some((s) => !s.grn || s.status !== 'PAID')) return false;
  return true;
}

/** Admin tracks SO → POs. Vendor tracks each PO as Upcoming or Paid. */
export function Payments() {
  const role = useAuth().user?.role;
  const isVendor = role === 'VENDOR';
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState('');
  const [staffView, setStaffView] = useState<StaffView>('all');
  const [vendorView, setVendorView] = useState<VendorView>('upcoming');
  const [paying, setPaying] = useState<Shipment | null>(null);
  const [openSo, setOpenSo] = useState<Set<string>>(new Set());
  const [openPo, setOpenPo] = useState<Set<string>>(new Set());
  const [q, setQ] = useState('');

  const load = () =>
    api<Payload>('/payments')
      .then((r) => {
        setData(r);
        setError('');
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load payments'));

  useEffect(() => {
    void load();
  }, []);
  useLive(load);

  const needle = q.trim().toLowerCase();
  const poMatch = (p: PoPay) =>
    !needle || [p.number, p.vendor.name, p.salesOrder.poNo, ...p.shipments.map((s) => s.number)].some((v) => v.toLowerCase().includes(needle));

  const salesOrders = useMemo(() => {
    const list = data?.salesOrders ?? [];
    return list
      .map((so) => ({
        ...so,
        purchaseOrders: so.purchaseOrders
          .filter((p) => {
            if (!poMatch(p)) return false;
            if (staffView === 'outstanding') return hasAmount(p.outstanding);
            if (staffView === 'overdue') return hasAmount(p.overdue);
            if (staffView === 'paid') return p.paid > 0.009;
            return true;
          })
          .sort((a, b) => Number(!!payNeed(b)) - Number(!!payNeed(a))),
      }))
      .filter((so) => so.purchaseOrders.length);
  }, [data, staffView, needle]);

  const vendorPos = useMemo(() => {
    const list = data?.purchaseOrders ?? [];
    return list.filter((p) => {
      if (!poMatch(p)) return false;
      if (vendorView === 'upcoming') return hasAmount(p.upcoming) || p.shipments.some((s) => s.status === 'WAITING_GRN');
      if (vendorView === 'paid') return p.paid > 0.009;
      return true;
    });
  }, [data, vendorView, needle]);

  const toggle = (set: Set<string>, id: string, save: (next: Set<string>) => void) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    save(next);
  };

  const totals = data?.totals;

  return (
    <>
      <header className="page-head tone-violet">
        <h1>{isVendor ? 'Payments' : 'Finance'}</h1>
        <p>
          {isVendor
            ? 'Each purchase order shows what is still upcoming and what AFK has already paid, with the UTR.'
            : 'Sales order → purchase orders. Outstanding is unpaid GRN money before the expected date; after that date it is overdue.'}
        </p>
      </header>
      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}

      {isVendor ? (
        <div className="po-metrics" role="tablist" aria-label="Payments by status" style={{ marginBottom: 18 }}>
          {([
            ['upcoming', 'Upcoming', totals ? `₹${money(totals.upcoming)}` : ''],
            ['paid', 'Paid', totals ? `₹${money(totals.paid)}` : ''],
            ['all', 'All POs', data ? `${data.purchaseOrders.length} purchase orders` : ''],
          ] as [VendorView, string, string][]).map(([view, label, note]) => (
            <button key={view} type="button" role="tab" aria-selected={vendorView === view} className={`${vendorView === view ? 'po-metric active' : 'po-metric'} hover-tip${view === 'all' ? ' right' : ''}`} onClick={() => { setVendorView(view); setOpenPo(new Set()); }}>
              <span className="po-metric-label">{label}</span>
              <strong className="po-metric-value">{data ? (view === 'all' ? data.purchaseOrders.length : `₹${money(view === 'paid' ? totals?.paid ?? 0 : totals?.upcoming ?? null)}`) : '—'}</strong>
              <span className="po-metric-note">{note}</span>
              <span role="tooltip" className="hover-tip-text">{view === 'upcoming' ? HELP.upcoming : view === 'paid' ? HELP.paid : HELP.allPo}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="po-metrics" role="tablist" aria-label="Payments by status" style={{ marginBottom: 18 }}>
          {([
            ['outstanding', 'Outstanding', totals ? `₹${money(totals.outstanding)}` : ''],
            ['paid', 'Paid', totals ? `₹${money(totals.paid)}` : ''],
            ['overdue', 'Overdue', totals ? `₹${money(totals.overdue)}` : ''],
            ['all', 'All sales orders', data ? `${data.salesOrders.length} sales orders` : ''],
          ] as [StaffView, string, string][]).map(([view, label, note]) => (
            <button key={view} type="button" role="tab" aria-selected={staffView === view} className={`${staffView === view ? 'po-metric active' : 'po-metric'} hover-tip${view === 'overdue' || view === 'all' ? ' right' : ''}`} onClick={() => { setStaffView(view); setOpenSo(new Set()); setOpenPo(new Set()); }}>
              <span className="po-metric-label">{label}</span>
              <strong className="po-metric-value">{data ? (view === 'all' ? data.salesOrders.length : `₹${money(view === 'paid' ? totals?.paid ?? 0 : view === 'overdue' ? totals?.overdue ?? null : totals?.outstanding ?? null)}`) : '—'}</strong>
              <span className="po-metric-note">{note}</span>
              <span role="tooltip" className="hover-tip-text">{view === 'outstanding' ? HELP.outstanding : view === 'paid' ? HELP.paid : view === 'overdue' ? HELP.overdue : HELP.allSo}</span>
            </button>
          ))}
        </div>
      )}

      {!data && !error && <TableLoading label="Loading payments…" />}
      {data && (
        <>
          <div className="list-toolbar">
            <span className="muted">
              {isVendor
                ? `${vendorPos.length} purchase ${vendorPos.length === 1 ? 'order' : 'orders'}`
                : `${salesOrders.length} sales ${salesOrders.length === 1 ? 'order' : 'orders'} · ${salesOrders.reduce((n, s) => n + s.purchaseOrders.length, 0)} POs`}
            </span>
            <input className="input search-box" type="search" aria-label="Search payments" placeholder={isVendor ? 'Search PO or dispatch' : 'Search SO, PO, vendor or dispatch'} value={q} onChange={(e) => setQ(e.target.value)} />
          </div>

          {isVendor ? (
            !vendorPos.length ? (
              <Empty text={needle ? 'No purchase orders match your search.' : vendorView === 'upcoming' ? 'Nothing is upcoming right now.' : vendorView === 'paid' ? 'No payment has been received yet.' : 'No purchase orders yet.'} />
            ) : (
              <div className="purchase-groups pay-board">
                {vendorPos.map((po) => (
                  <PoCard
                    key={po.id}
                    po={po}
                    open={openPo.has(po.id)}
                    isVendor
                    canPay={false}
                    onToggle={() => toggle(openPo, po.id, setOpenPo)}
                    onPay={setPaying}
                  />
                ))}
              </div>
            )
          ) : !salesOrders.length ? (
            <Empty text={needle ? 'No sales orders match your search.' : staffView === 'outstanding' ? 'Nothing is outstanding.' : staffView === 'overdue' ? 'Nothing is overdue.' : staffView === 'paid' ? 'No PO has been paid yet.' : 'No raised purchase orders yet.'} />
          ) : (
            <div className="purchase-groups pay-board">
              {salesOrders.map((so) => {
                const open = openSo.has(so.id);
                const needsPay = so.purchaseOrders.filter((p) => payNeed(p) === 'pay').length;
                const partial = so.purchaseOrders.filter((p) => payNeed(p) === 'partial').length;
                const paidOff = so.purchaseOrders.filter(poFullyPaid).length;
                return (
                  <section key={so.id} className={`${open ? 'purchase-group' : 'purchase-group folded'}${needsPay || partial ? ' pay-need-so' : ''}`}>
                    <div className="purchase-group-head" style={{ cursor: 'pointer' }} onClick={() => toggle(openSo, so.id, setOpenSo)}>
                      <div>
                        <Toggle open={open} label={so.poNo} onClick={() => toggle(openSo, so.id, setOpenSo)} />
                        <span>Sales order</span>
                        <Link to={`/sales-orders/${so.id}`} onClick={(e) => e.stopPropagation()}>{so.poNo}</Link>
                      </div>
                      <div className="purchase-group-meta">
                        <p>
                          {so.purchaseOrders.length} {so.purchaseOrders.length === 1 ? 'PO' : 'POs'}
                          {so.expectedDate && <> <span aria-hidden="true">·</span> expected {formatDateOnly(so.expectedDate)}</>}
                          {' '}<span aria-hidden="true">·</span> <HoverTip text={HELP.outstanding}>outstanding ₹{money(so.outstanding)}</HoverTip>
                          {' '}<span aria-hidden="true">·</span> <HoverTip text={HELP.paid}>paid ₹{money(so.paid)}</HoverTip>
                          {' '}<span aria-hidden="true">·</span> <HoverTip text={HELP.overdue} align="right"><span className={hasAmount(so.overdue) ? 'pay-amt-overdue' : undefined}>overdue ₹{money(so.overdue)}</span></HoverTip>
                          {needsPay > 0 && <> <span aria-hidden="true">·</span> <HoverTip text={HELP.toPay} align="right"><span className="pay-pill due">{needsPay} to pay</span></HoverTip></>}
                          {partial > 0 && <> <span aria-hidden="true">·</span> <HoverTip text={HELP.partial} align="right"><span className="pay-pill part_paid">{partial} partial paid</span></HoverTip></>}
                          {paidOff > 0 && <> <span aria-hidden="true">·</span> <HoverTip text={HELP.fullyPaid} align="right"><span className="pay-pill paid">{paidOff} paid</span></HoverTip></>}
                        </p>
                      </div>
                    </div>
                    {open && (
                      <div className="pay-nested">
                        {so.purchaseOrders.map((po) => (
                          <PoCard
                            key={po.id}
                            po={po}
                            open={openPo.has(po.id)}
                            isVendor={false}
                            canPay={data.canPay}
                            onToggle={() => toggle(openPo, po.id, setOpenPo)}
                            onPay={setPaying}
                          />
                        ))}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </>
      )}

      {paying?.grn && paying.due !== null && (
        <PayUtrModal
          grnId={paying.grn.id}
          grnNumber={paying.grn.number}
          vendorName={paying.vendor.name}
          due={paying.due}
          onClose={() => setPaying(null)}
          onDone={async () => {
            setPaying(null);
            await load();
          }}
        />
      )}
    </>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <div className="card table-wrap">
      <table className="cards nowrap">
        <tbody>
          <tr>
            <td className="muted">{text}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function Toggle({ open, label, onClick }: { open: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="group-toggle"
      aria-expanded={open}
      aria-label={`${open ? 'Minimise' : 'Maximise'} ${label}`}
      title={open ? 'Minimise' : 'Maximise'}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
        {open ? <path d="M5 12h14" /> : <path d="M12 5v14M5 12h14" />}
      </svg>
    </button>
  );
}

function PoCard({
  po,
  open,
  isVendor,
  canPay,
  onToggle,
  onPay,
}: {
  po: PoPay;
  open: boolean;
  isVendor: boolean;
  canPay: boolean;
  onToggle: () => void;
  onPay: (s: Shipment) => void;
}) {
  const need = !isVendor ? payNeed(po) : null;
  return (
    <section className={`${open ? 'purchase-group' : 'purchase-group folded'}${need === 'pay' ? ' pay-need' : ''}${need === 'partial' ? ' pay-partial' : ''}`}>
      <div className="purchase-group-head" style={{ cursor: 'pointer' }} onClick={onToggle}>
        <div>
          <Toggle open={open} label={po.number} onClick={onToggle} />
          <span>Purchase order</span>
          <Link to={`/purchase-orders/${po.id}`} onClick={(e) => e.stopPropagation()}>{po.number}</Link>
        </div>
        <div className="purchase-group-meta">
          <p>
            {!isVendor && <>{po.vendor.name} <span aria-hidden="true">·</span> </>}
            {isVendor ? (
              <>
                <HoverTip text={HELP.upcoming}>upcoming ₹{money(po.upcoming)}</HoverTip>
                {' '}<span aria-hidden="true">·</span> <HoverTip text={HELP.paid} align="right">paid ₹{money(po.paid)}</HoverTip>
              </>
            ) : (
              <>
                <HoverTip text={HELP.outstanding}>outstanding ₹{money(po.outstanding)}</HoverTip>
                {' '}<span aria-hidden="true">·</span> <HoverTip text={HELP.paid}>paid ₹{money(po.paid)}</HoverTip>
                {' '}<span aria-hidden="true">·</span> <HoverTip text={HELP.overdue} align="right"><span className={hasAmount(po.overdue) ? 'pay-amt-overdue' : undefined}>overdue ₹{money(po.overdue)}</span></HoverTip>
              </>
            )}
            {need === 'pay' && <> <span aria-hidden="true">·</span> <HoverTip text={HELP.toPay} align="right"><span className="pay-pill due">To pay</span></HoverTip></>}
            {need === 'partial' && <> <span aria-hidden="true">·</span> <HoverTip text={HELP.partial} align="right"><span className="pay-pill part_paid">Partial paid</span></HoverTip></>}
            {poFullyPaid(po) && <> <span aria-hidden="true">·</span> <HoverTip text={HELP.fullyPaid} align="right"><span className="pay-pill paid">Paid</span></HoverTip></>}
            {hasAmount(po.overdue) && !isVendor && <> <span aria-hidden="true">·</span> <HoverTip text={HELP.overdue} align="right"><span className="pay-pill overdue">Overdue</span></HoverTip></>}
          </p>
        </div>
      </div>
      {open && (
        <div className="card table-wrap">
          <table className="cards nowrap">
            <thead>
              <tr>
                <th>Dispatch</th>
                <th>GRN</th>
                <th>Units</th>
                <th><HoverTip text={isVendor ? HELP.upcoming : HELP.payable}>{isVendor ? 'Upcoming (₹)' : 'Payable (₹)'}</HoverTip></th>
                <th><HoverTip text={HELP.paid}>Paid (₹)</HoverTip></th>
                {!isVendor && <th><HoverTip text={HELP.outstanding}>Outstanding (₹)</HoverTip></th>}
                {!isVendor && <th><HoverTip text={HELP.overdue} align="right">Overdue (₹)</HoverTip></th>}
                <th><HoverTip text={HELP.utr} align="right">UTR</HoverTip></th>
                <th>Status</th>
                {canPay && <th>Action</th>}
              </tr>
            </thead>
            <tbody>
              {po.shipments.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link className="record-link" to={`/dispatches/${r.id}`}>{r.number}</Link>
                    <span className="cell-subtext">{formatDate(r.dispatchedAt)}</span>
                  </td>
                  <td className="muted">{r.grn ? <>{r.grn.number}<span className="cell-subtext">{formatDate(r.grn.receivedAt)}</span></> : '—'}</td>
                  <td>{r.grn ? r.grn.units : r.unitsSent}</td>
                  <td>{r.status === 'WAITING_GRN' ? <span className="muted" title={r.claim === null ? undefined : `Claim ₹${money(r.claim)}`}>Waiting</span> : money(isVendor ? r.upcoming : r.payable)}</td>
                  <td>{r.grn ? money(r.paid) : '—'}</td>
                  {!isVendor && <td>{r.outstanding ? <strong>{money(r.outstanding)}</strong> : r.grn ? <span className="muted">0.00</span> : '—'}</td>}
                  {!isVendor && <td>{r.overdue ? <strong className="pay-amt-overdue">{money(r.overdue)}</strong> : r.grn ? <span className="muted">0.00</span> : '—'}</td>}
                  <td className="muted">
                    {r.payments.length
                      ? r.payments.map((p) => (
                          <span key={p.id} className="cell-subtext" title={`${formatDate(p.paidAt)} · ₹${money(p.amount)}`}>
                            {p.utr}
                          </span>
                        ))
                      : '—'}
                  </td>
                  <td><PayStatus status={r.status} /></td>
                  {canPay && (
                    <td>
                      {r.grn && r.due && r.due > 0 ? (
                        <button type="button" className="btn btn-sm" onClick={() => onPay(r)}>
                          Record UTR
                        </button>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  )}
                </tr>
              ))}
              {!po.shipments.length && (
                <tr>
                  <td colSpan={canPay ? 10 : 8} className="muted">Nothing has been dispatched on this purchase order yet.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
