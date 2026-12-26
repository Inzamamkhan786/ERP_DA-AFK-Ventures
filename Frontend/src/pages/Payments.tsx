import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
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

interface VendorPaymentRow {
  id: string;
  amount: number;
  utr: string;
  paidAt: string;
  note: string | null;
  purchaseOrder: { id: string; number: string };
  dispatch: { id: string; number: string };
  grn: { id: string; number: string } | null;
}

interface VendorPay {
  id: string;
  name: string;
  paid: number;
  unpaid: number | null;
  outstanding: number | null;
  overdue: number | null;
  purchaseOrders: PoPay[];
  payments: VendorPaymentRow[];
}

type StaffView = 'outstanding' | 'overdue' | 'paid' | 'all';
type StaffTab = 'orders' | 'vendors';
type VendorView = 'upcoming' | 'paid' | 'all';

const money = (n: number | null) => (n === null ? '—' : n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

const hasAmount = (n: number | null) => n !== null && n > 0.009;

const roundMoney = (n: number) => Math.round(n * 100) / 100;

/** GRN payable so far: recorded payments plus whatever is still unpaid. */
const totalOf = (paid: number, unpaid: number | null) => (unpaid === null ? null : roundMoney(paid + unpaid));

const HELP = {
  outstanding: 'Unpaid GRN money whose sales-order expected date has not passed yet. Payment starts only after GRN.',
  paid: 'Amount already transferred to the vendor and recorded with a UTR.',
  overdue: 'Unpaid GRN money after the sales-order expected date has passed.',
  total: 'GRN payable so far: paid plus unpaid. Payment starts only after GRN.',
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

function Money({ n, warn, strong }: { n: number | null; warn?: boolean; strong?: boolean }) {
  if (n === null) return <span className="muted">—</span>;
  if (n <= 0.009) return <span className="muted">0.00</span>;
  const className = warn ? 'pay-amt-overdue' : undefined;
  return strong ? <strong className={className}>{money(n)}</strong> : <span className={className}>{money(n)}</span>;
}

function PoPills({ po, isVendor }: { po: PoPay; isVendor: boolean }) {
  const need = !isVendor ? payNeed(po) : null;
  return (
    <span className="pay-pills">
      {need === 'pay' && <HoverTip text={HELP.toPay}><span className="pay-pill due">To pay</span></HoverTip>}
      {need === 'partial' && <HoverTip text={HELP.partial}><span className="pay-pill part_paid">Partial paid</span></HoverTip>}
      {poFullyPaid(po) && <HoverTip text={HELP.fullyPaid}><span className="pay-pill paid">Paid</span></HoverTip>}
      {hasAmount(po.overdue) && !isVendor && <HoverTip text={HELP.overdue} align="right"><span className="pay-pill overdue">Overdue</span></HoverTip>}
      {isVendor && hasAmount(po.upcoming) && <HoverTip text={HELP.upcoming}><span className="pay-pill due">Upcoming</span></HoverTip>}
      {isVendor && !hasAmount(po.upcoming) && po.paid > 0.009 && <HoverTip text={HELP.paid}><span className="pay-pill paid">Paid</span></HoverTip>}
      {!need && !poFullyPaid(po) && !(hasAmount(po.overdue) && !isVendor) && !(isVendor && (hasAmount(po.upcoming) || po.paid > 0.009)) && <span className="muted">—</span>}
    </span>
  );
}

/** Admin tracks SO → POs. Vendor tracks each PO as Upcoming or Paid. */
export function Payments() {
  const role = useAuth().user?.role;
  const isVendor = role === 'VENDOR';
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState('');
  const [staffView, setStaffView] = useState<StaffView>('all');
  const [staffTab, setStaffTab] = useState<StaffTab>('orders');
  const [vendorView, setVendorView] = useState<VendorView>('upcoming');
  const [paying, setPaying] = useState<Shipment | null>(null);
  const [openSo, setOpenSo] = useState<Set<string>>(new Set());
  const [selectedVendorId, setSelectedVendorId] = useState('');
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
    !needle || [p.number, p.vendor.name, p.salesOrder.poNo, ...p.shipments.map((s) => s.number), ...p.shipments.flatMap((s) => s.payments.map((pay) => pay.utr))].some((v) => v.toLowerCase().includes(needle));

  const poInStaffView = (p: PoPay) => {
    if (staffView === 'outstanding') return hasAmount(p.outstanding);
    if (staffView === 'overdue') return hasAmount(p.overdue);
    if (staffView === 'paid') return p.paid > 0.009;
    return true;
  };

  const salesOrders = useMemo(() => {
    const list = data?.salesOrders ?? [];
    return list
      .map((so) => ({
        ...so,
        purchaseOrders: so.purchaseOrders
          .filter((p) => poMatch(p) && poInStaffView(p))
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

  const vendorOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const po of data?.purchaseOrders ?? []) map.set(po.vendor.id, po.vendor.name);
    return [...map.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [data]);

  const selectedVendor = useMemo(() => {
    if (!selectedVendorId) return null;
    const pos = (data?.purchaseOrders ?? []).filter((p) => p.vendor.id === selectedVendorId);
    return pos.length ? vendorPayOf(pos) : null;
  }, [data, selectedVendorId]);

  const vendorPayments = useMemo(() => {
    if (!selectedVendor) return [];
    if (!needle) return selectedVendor.payments;
    return selectedVendor.payments.filter((p) =>
      [p.utr, p.purchaseOrder.number, p.dispatch.number, p.grn?.number ?? '', p.note ?? ''].some((v) => v.toLowerCase().includes(needle)),
    );
  }, [selectedVendor, needle]);

  const vendorPurchaseOrders = useMemo(() => {
    if (!selectedVendor) return [];
    return selectedVendor.purchaseOrders.filter(poMatch);
  }, [selectedVendor, needle]);

  const toggle = (set: Set<string>, id: string, save: (next: Set<string>) => void) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    save(next);
  };

  const totals = data?.totals;
  const pageTotal = totals ? totalOf(totals.paid, totals.upcoming) : null;

  return (
    <>
      <header className="page-head tone-violet">
        <h1>{isVendor ? 'Payments' : 'Finance'}</h1>
        <p>
          {isVendor
            ? 'Each purchase order shows total GRN money, what is still upcoming, and what AFK has already paid, with the UTR.'
            : staffTab === 'vendors'
              ? 'Select a vendor to see every payment made to that vendor till now, with the UTR.'
              : 'Sales order → purchase orders. Each row shows total GRN money, outstanding, and paid. Outstanding is unpaid GRN money before the expected date; after that date it is overdue.'}
        </p>
      </header>
      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}

      {!isVendor && (
        <div className="tabs" role="tablist" aria-label="Finance view" style={{ marginBottom: 18 }}>
          <button type="button" role="tab" aria-selected={staffTab === 'orders'} className={staffTab === 'orders' ? 'tab active' : 'tab'} onClick={() => { setStaffTab('orders'); setOpenPo(new Set()); setQ(''); }}>
            Sales orders
          </button>
          <button type="button" role="tab" aria-selected={staffTab === 'vendors'} className={staffTab === 'vendors' ? 'tab active' : 'tab'} onClick={() => { setStaffTab('vendors'); setOpenSo(new Set()); setOpenPo(new Set()); setQ(''); }}>
            Vendors
          </button>
        </div>
      )}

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
      ) : staffTab === 'orders' ? (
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
      ) : null}

      {!data && !error && <TableLoading label="Loading payments…" />}
      {data && (
        <>
          {!isVendor && staffTab === 'vendors' && (
            <div className="pay-vendor-pick">
              <label htmlFor="finance-vendor">Vendor</label>
              <select
                id="finance-vendor"
                className="input"
                value={selectedVendorId}
                onChange={(e) => {
                  setSelectedVendorId(e.target.value);
                  setOpenPo(new Set());
                  setQ('');
                }}
              >
                <option value="">Select vendor</option>
                {vendorOptions.map((vendor) => (
                  <option key={vendor.id} value={vendor.id}>{vendor.name}</option>
                ))}
              </select>
            </div>
          )}

          {!isVendor && staffTab === 'vendors' && selectedVendor && (
            <div className="po-metrics" style={{ marginBottom: 18 }}>
              <div className="po-metric pay-metric-static">
                <span className="po-metric-label">Total</span>
                <strong className="po-metric-value">₹{money(totalOf(selectedVendor.paid, selectedVendor.unpaid))}</strong>
                <span className="po-metric-note">GRN payable till now</span>
              </div>
              <div className="po-metric pay-metric-static">
                <span className="po-metric-label">Paid</span>
                <strong className="po-metric-value">₹{money(selectedVendor.paid)}</strong>
                <span className="po-metric-note">{selectedVendor.payments.length} {selectedVendor.payments.length === 1 ? 'payment' : 'payments'}</span>
              </div>
              <div className="po-metric pay-metric-static">
                <span className="po-metric-label">Outstanding</span>
                <strong className="po-metric-value">₹{money(selectedVendor.outstanding)}</strong>
                <span className="po-metric-note">Unpaid before the expected date</span>
              </div>
              <div className="po-metric pay-metric-static">
                <span className="po-metric-label">Overdue</span>
                <strong className="po-metric-value">₹{money(selectedVendor.overdue)}</strong>
                <span className="po-metric-note">Unpaid after the expected date</span>
              </div>
            </div>
          )}

          {(isVendor || staffTab !== 'vendors' || selectedVendor) && (
          <div className="list-toolbar">
            <span className="muted">
              {isVendor
                ? `${vendorPos.length} purchase ${vendorPos.length === 1 ? 'order' : 'orders'}`
                : staffTab === 'vendors' && selectedVendor
                  ? `${selectedVendor.name} · ${vendorPayments.length} ${vendorPayments.length === 1 ? 'payment' : 'payments'} · paid ₹${money(selectedVendor.paid)}`
                  : `${salesOrders.length} sales ${salesOrders.length === 1 ? 'order' : 'orders'} · ${salesOrders.reduce((n, s) => n + s.purchaseOrders.length, 0)} POs`}
              {!isVendor && staffTab !== 'vendors' && pageTotal !== null && <> · total ₹{money(pageTotal)}</>}
            </span>
            <input className="input search-box" type="search" aria-label="Search payments" placeholder={isVendor ? 'Search PO or dispatch' : staffTab === 'vendors' ? 'Search PO, UTR or dispatch' : 'Search SO, PO, vendor or dispatch'} value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          )}

          {isVendor ? (
            !vendorPos.length ? (
              <Empty text={needle ? 'No purchase orders match your search.' : vendorView === 'upcoming' ? 'Nothing is upcoming right now.' : vendorView === 'paid' ? 'No payment has been received yet.' : 'No purchase orders yet.'} />
            ) : (
              <PoPayTable
                pos={vendorPos}
                openPo={openPo}
                isVendor
                canPay={false}
                onToggle={(id) => toggle(openPo, id, setOpenPo)}
                onPay={setPaying}
              />
            )
          ) : staffTab === 'vendors' ? (
            !vendorOptions.length ? (
              <Empty text="No raised purchase orders yet." />
            ) : !selectedVendor ? (
              <Empty text="Select a vendor to see payments made till now." />
            ) : (
              <VendorPayDetail
                vendor={selectedVendor}
                payments={vendorPayments}
                purchaseOrders={vendorPurchaseOrders}
                openPo={openPo}
                canPay={data.canPay}
                onTogglePo={(id) => toggle(openPo, id, setOpenPo)}
                onPay={setPaying}
                searchActive={!!needle}
              />
            )
          ) : !salesOrders.length ? (
            <Empty text={needle ? 'No sales orders match your search.' : staffView === 'outstanding' ? 'Nothing is outstanding.' : staffView === 'overdue' ? 'Nothing is overdue.' : staffView === 'paid' ? 'No PO has been paid yet.' : 'No raised purchase orders yet.'} />
          ) : (
            <div className="card table-wrap pay-board">
              <table className="cards nowrap pay-table">
                <thead>
                  <tr>
                    <th>Sales order</th>
                    <th>Expected</th>
                    <th>POs</th>
                    <th className="pay-num"><HoverTip text={HELP.total}>Total (₹)</HoverTip></th>
                    <th className="pay-num"><HoverTip text={HELP.outstanding}>Outstanding (₹)</HoverTip></th>
                    <th className="pay-num"><HoverTip text={HELP.paid}>Paid (₹)</HoverTip></th>
                    <th className="pay-num"><HoverTip text={HELP.overdue} align="right">Overdue (₹)</HoverTip></th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {salesOrders.map((so) => {
                    const open = openSo.has(so.id);
                    const needsPay = so.purchaseOrders.filter((p) => payNeed(p) === 'pay').length;
                    const partial = so.purchaseOrders.filter((p) => payNeed(p) === 'partial').length;
                    const paidOff = so.purchaseOrders.filter(poFullyPaid).length;
                    const total = totalOf(so.paid, so.upcoming);
                    return (
                      <Fragment key={so.id}>
                        <tr className={`${open ? 'pay-row open' : 'pay-row'}${needsPay || partial ? ' pay-need-row' : ''}`} onClick={() => toggle(openSo, so.id, setOpenSo)}>
                          <td data-label="Sales order">
                            <span className="pay-id">
                              <Toggle open={open} label={so.poNo} onClick={() => toggle(openSo, so.id, setOpenSo)} />
                              <Link className="record-link" to={`/sales-orders/${so.id}`} onClick={(e) => e.stopPropagation()}>{so.poNo}</Link>
                            </span>
                          </td>
                          <td data-label="Expected" className="muted">{so.expectedDate ? formatDateOnly(so.expectedDate) : '—'}</td>
                          <td data-label="POs">{so.purchaseOrders.length}</td>
                          <td data-label="Total (₹)" className="pay-num"><Money n={total} /></td>
                          <td data-label="Outstanding (₹)" className="pay-num"><Money n={so.outstanding} strong /></td>
                          <td data-label="Paid (₹)" className="pay-num"><Money n={so.paid} /></td>
                          <td data-label="Overdue (₹)" className="pay-num"><Money n={so.overdue} warn strong /></td>
                          <td data-label="Status">
                            <span className="pay-pills">
                              {needsPay > 0 && <HoverTip text={HELP.toPay}><span className="pay-pill due">{needsPay} to pay</span></HoverTip>}
                              {partial > 0 && <HoverTip text={HELP.partial}><span className="pay-pill part_paid">{partial} partial paid</span></HoverTip>}
                              {paidOff > 0 && <HoverTip text={HELP.fullyPaid}><span className="pay-pill paid">{paidOff} paid</span></HoverTip>}
                              {!needsPay && !partial && !paidOff && <span className="muted">—</span>}
                            </span>
                          </td>
                        </tr>
                        {open && (
                          <tr className="pay-expand">
                            <td colSpan={8} data-label="">
                              <PoPayTable
                                pos={so.purchaseOrders}
                                openPo={openPo}
                                isVendor={false}
                                canPay={data.canPay}
                          nested
                          totalLabel="Sales order total"
                          onToggle={(id) => toggle(openPo, id, setOpenPo)}
                          onPay={setPaying}
                              />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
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
      className="group-toggle pay-toggle"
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

const sumOrNull = (xs: (number | null)[]) => (xs.some((x) => x === null) ? null : roundMoney(xs.reduce<number>((n, x) => n + (x ?? 0), 0)));

function VendorPayDetail({
  vendor,
  payments,
  purchaseOrders,
  openPo,
  canPay,
  onTogglePo,
  onPay,
  searchActive,
}: {
  vendor: VendorPay;
  payments: VendorPaymentRow[];
  purchaseOrders: PoPay[];
  openPo: Set<string>;
  canPay: boolean;
  onTogglePo: (id: string) => void;
  onPay: (s: Shipment) => void;
  searchActive: boolean;
}) {
  const shownPaid = roundMoney(payments.reduce((n, p) => n + p.amount, 0));
  return (
    <div className="pay-vendor-detail">
      <div className="card table-wrap pay-board">
        <table className="cards nowrap pay-table">
          <thead>
            <tr>
              <th>Paid on</th>
              <th>Purchase order</th>
              <th>GRN</th>
              <th className="pay-num"><HoverTip text={HELP.paid}>Amount (₹)</HoverTip></th>
              <th><HoverTip text={HELP.utr} align="right">UTR</HoverTip></th>
              <th>Note</th>
            </tr>
          </thead>
          <tbody>
            {payments.map((p) => (
              <tr key={p.id}>
                <td data-label="Paid on">{formatDate(p.paidAt)}</td>
                <td data-label="Purchase order">
                  <Link className="record-link" to={`/purchase-orders/${p.purchaseOrder.id}`}>{p.purchaseOrder.number}</Link>
                  <span className="cell-subtext">{p.dispatch.number}</span>
                </td>
                <td data-label="GRN" className="muted">{p.grn ? p.grn.number : '—'}</td>
                <td data-label="Amount (₹)" className="pay-num">{money(p.amount)}</td>
                <td data-label="UTR">{p.utr}</td>
                <td data-label="Note" className="muted">{p.note || '—'}</td>
              </tr>
            ))}
            {!payments.length && (
              <tr>
                <td colSpan={6} className="muted">{searchActive ? 'No payments match your search.' : 'No payment has been recorded for this vendor yet.'}</td>
              </tr>
            )}
          </tbody>
          {payments.length > 0 && (
            <tfoot>
              <tr>
                <td colSpan={3}>{searchActive ? 'Shown payments' : 'Paid till now'}</td>
                <td className="pay-num">{money(searchActive ? shownPaid : vendor.paid)}</td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {purchaseOrders.length ? (
        <PoPayTable
          pos={purchaseOrders}
          openPo={openPo}
          isVendor={false}
          canPay={canPay}
          nested
          totalLabel="Vendor total"
          onToggle={onTogglePo}
          onPay={onPay}
        />
      ) : searchActive ? (
        <Empty text="No purchase orders match your search." />
      ) : null}
    </div>
  );
}

function vendorPayOf(pos: PoPay[]): VendorPay {
  const payments = pos.flatMap((po) =>
    po.shipments.flatMap((s) =>
      s.payments.map((p) => ({
        id: p.id,
        amount: p.amount,
        utr: p.utr,
        paidAt: p.paidAt,
        note: p.note,
        purchaseOrder: { id: po.id, number: po.number },
        dispatch: { id: s.id, number: s.number },
        grn: s.grn ? { id: s.grn.id, number: s.grn.number } : null,
      })),
    ),
  ).sort((a, b) => +new Date(b.paidAt) - +new Date(a.paidAt));
  const paid = roundMoney(pos.reduce((n, p) => n + p.paid, 0));
  return {
    id: pos[0].vendor.id,
    name: pos[0].vendor.name,
    paid,
    unpaid: sumOrNull(pos.map((p) => p.unpaid)),
    outstanding: sumOrNull(pos.map((p) => p.outstanding)),
    overdue: sumOrNull(pos.map((p) => p.overdue)),
    purchaseOrders: [...pos].sort((a, b) => Number(!!payNeed(b)) - Number(!!payNeed(a))),
    payments,
  };
}

function PoPayTable({
  pos,
  openPo,
  isVendor,
  canPay,
  nested,
  totalLabel,
  onToggle,
  onPay,
}: {
  pos: PoPay[];
  openPo: Set<string>;
  isVendor: boolean;
  canPay: boolean;
  nested?: boolean;
  totalLabel?: string;
  onToggle: (id: string) => void;
  onPay: (s: Shipment) => void;
}) {
  const cols = isVendor ? 5 : 7;
  const paid = roundMoney(pos.reduce((n, p) => n + p.paid, 0));
  const unpaid = sumOrNull(pos.map((p) => p.unpaid));
  const outstanding = isVendor ? sumOrNull(pos.map((p) => p.upcoming)) : sumOrNull(pos.map((p) => p.outstanding));
  const overdue = sumOrNull(pos.map((p) => p.overdue));
  const total = totalOf(paid, unpaid);
  const table = (
    <table className={`cards nowrap pay-table${nested ? ' pay-table-nested' : ''}`}>
      <thead>
        <tr>
          <th>Purchase order</th>
          {!isVendor && <th>Vendor</th>}
          <th className="pay-num"><HoverTip text={HELP.total}>Total (₹)</HoverTip></th>
          <th className="pay-num"><HoverTip text={isVendor ? HELP.upcoming : HELP.outstanding}>{isVendor ? 'Upcoming (₹)' : 'Outstanding (₹)'}</HoverTip></th>
          <th className="pay-num"><HoverTip text={HELP.paid}>Paid (₹)</HoverTip></th>
          {!isVendor && <th className="pay-num"><HoverTip text={HELP.overdue} align="right">Overdue (₹)</HoverTip></th>}
          <th>Status</th>
        </tr>
      </thead>
      <tbody>
        {pos.map((po) => {
          const open = openPo.has(po.id);
          const need = !isVendor ? payNeed(po) : null;
          const rowTotal = totalOf(po.paid, po.unpaid);
          return (
            <Fragment key={po.id}>
              <tr className={`${open ? 'pay-row open' : 'pay-row'}${need === 'pay' ? ' pay-need-row' : ''}${need === 'partial' ? ' pay-partial-row' : ''}`} onClick={() => onToggle(po.id)}>
                <td data-label="Purchase order">
                  <span className="pay-id">
                    <Toggle open={open} label={po.number} onClick={() => onToggle(po.id)} />
                    <Link className="record-link" to={`/purchase-orders/${po.id}`} onClick={(e) => e.stopPropagation()}>{po.number}</Link>
                  </span>
                </td>
                {!isVendor && <td data-label="Vendor">{po.vendor.name}</td>}
                <td data-label="Total (₹)" className="pay-num"><Money n={rowTotal} /></td>
                <td data-label={isVendor ? 'Upcoming (₹)' : 'Outstanding (₹)'} className="pay-num"><Money n={isVendor ? po.upcoming : po.outstanding} strong /></td>
                <td data-label="Paid (₹)" className="pay-num"><Money n={po.paid} /></td>
                {!isVendor && <td data-label="Overdue (₹)" className="pay-num"><Money n={po.overdue} warn strong /></td>}
                <td data-label="Status"><PoPills po={po} isVendor={isVendor} /></td>
              </tr>
              {open && (
                <tr className="pay-expand">
                  <td colSpan={cols} data-label="">
                    <ShipmentTable po={po} isVendor={isVendor} canPay={canPay} onPay={onPay} />
                  </td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
      {nested && (
        <tfoot>
          <tr>
            <td>{totalLabel ?? 'Total'}</td>
            {!isVendor && <td />}
            <td className="pay-num"><Money n={total} /></td>
            <td className="pay-num"><Money n={outstanding} strong /></td>
            <td className="pay-num"><Money n={paid} /></td>
            {!isVendor && <td className="pay-num"><Money n={overdue} warn strong /></td>}
            <td />
          </tr>
        </tfoot>
      )}
    </table>
  );

  if (nested) return <div className="pay-nested-table">{table}</div>;
  return <div className="card table-wrap pay-board">{table}</div>;
}

function ShipmentTable({
  po,
  isVendor,
  canPay,
  onPay,
}: {
  po: PoPay;
  isVendor: boolean;
  canPay: boolean;
  onPay: (s: Shipment) => void;
}) {
  return (
    <div className="table-wrap pay-shipments">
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
              <td data-label="Dispatch">
                <Link className="record-link" to={`/dispatches/${r.id}`}>{r.number}</Link>
                <span className="cell-subtext">{formatDate(r.dispatchedAt)}</span>
              </td>
              <td data-label="GRN" className="muted">{r.grn ? <>{r.grn.number}<span className="cell-subtext">{formatDate(r.grn.receivedAt)}</span></> : '—'}</td>
              <td data-label="Units">{r.grn ? r.grn.units : r.unitsSent}</td>
              <td data-label={isVendor ? 'Upcoming (₹)' : 'Payable (₹)'}>{r.status === 'WAITING_GRN' ? <span className="muted" title={r.claim === null ? undefined : `Claim ₹${money(r.claim)}`}>Waiting</span> : money(isVendor ? r.upcoming : r.payable)}</td>
              <td data-label="Paid (₹)">{r.grn ? money(r.paid) : '—'}</td>
              {!isVendor && <td data-label="Outstanding (₹)">{r.outstanding ? <strong>{money(r.outstanding)}</strong> : r.grn ? <span className="muted">0.00</span> : '—'}</td>}
              {!isVendor && <td data-label="Overdue (₹)">{r.overdue ? <strong className="pay-amt-overdue">{money(r.overdue)}</strong> : r.grn ? <span className="muted">0.00</span> : '—'}</td>}
              <td data-label="UTR" className="muted">
                {r.payments.length
                  ? r.payments.map((p) => (
                      <span key={p.id} className="cell-subtext" title={`${formatDate(p.paidAt)} · ₹${money(p.amount)}`}>
                        {p.utr}
                      </span>
                    ))
                  : '—'}
              </td>
              <td data-label="Status"><PayStatus status={r.status} /></td>
              {canPay && (
                <td data-label="Action">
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
              <td colSpan={canPay ? 10 : isVendor ? 7 : 9} className="muted">Nothing has been dispatched on this purchase order yet.</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
