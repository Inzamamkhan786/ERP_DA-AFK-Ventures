import { Fragment, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, downloadFile } from '../lib/api';
import { useAuth } from '../auth/AuthContext';
import { useLive } from '../lib/live';
import { formatDateOnly, formatDateTime } from '../lib/dates';
import { Modal } from '../components/Modal';
import { TableLoading } from '../components/TableFeedback';
import '../styles/df.css';

const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (value: number) => rupees.format(value);
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const message = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

interface VendorRef { id: string; name: string }

interface ChallanLine { id: string; masterSku: string; asin: string | null; qty: number; rate: number; amount: number }

interface Challan {
  id: string;
  number: string;
  challanDate: string;
  status: string;
  brand: string | null;
  vendor: VendorRef;
  invoice: { id: string; number: string } | null;
  units: number;
  taxable: number;
  gst: number;
  total: number;
  lines: ChallanLine[];
}

interface Invoice {
  id: string;
  number: string;
  periodStart: string;
  periodEnd: string;
  invoiceDate: string;
  vendor: VendorRef;
  challans: { id: string; number: string; challanDate: string }[];
  units: number;
  taxable: number;
  tax: number;
  total: number;
}

interface DfReturn {
  id: string;
  number: string;
  returnDate: string;
  orderId: string | null;
  masterSku: string;
  asin: string | null;
  qty: number;
  rate: number;
  amount: number;
  condition: 'USABLE' | 'DAMAGED';
  status: 'HELD_AT_COCOBLUE' | 'AT_AFK_WAREHOUSE' | 'RETURNED_TO_VENDOR';
  note: string | null;
  settledAt: string | null;
  deduction: number;
  vendor: VendorRef;
}

interface PaymentRow {
  vendor: VendorRef;
  invoiced: number;
  damagedDeduction: number;
  usableReturnUnits: number;
  paid: number;
  pending: number;
}

interface Payment {
  id: string;
  vendor: VendorRef;
  amount: number;
  deduction: number;
  utr: string;
  paidAt: string;
  note: string | null;
}

interface Overview {
  challans: number;
  invoices: number;
  returns: number;
  uninvoiced: number;
  invoiced: number;
  paid: number;
  damagedDeduction: number;
  pending: number;
}

interface Item {
  sku?: string;
  masterSku: string;
  styleId?: string | null;
  size?: string | null;
  asin: string | null;
  name: string | null;
  brand: string | null;
  rate: number | null;
  productId: string;
}

const RETURN_STATUS: Record<DfReturn['status'], string> = {
  HELD_AT_COCOBLUE: 'Held at Cocoblue warehouse',
  AT_AFK_WAREHOUSE: 'At AFK warehouse',
  RETURNED_TO_VENDOR: 'Returned to vendor',
};

function useLoader<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const load = () =>
    api<T>(path)
      .then((result) => { setData(result); setError(''); })
      .catch((err) => setError(message(err, 'Could not load this page')));
  useEffect(() => { void load(); }, [path]);
  useLive(load);
  return { data, error, setError, load };
}

function DownloadButton({ path, fileName, label = 'Download' }: { path: string; fileName: string; label?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <>
      <button
        type="button"
        className="btn btn-sm"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError('');
          try {
            await downloadFile(path, fileName);
          } catch (err) {
            setError(message(err, 'Download failed'));
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? 'Preparing…' : label}
      </button>
      {error && <div className="df-inline-error">{error}</div>}
    </>
  );
}

function VendorFilter({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { user } = useAuth();
  const [vendors, setVendors] = useState<VendorRef[]>([]);
  useEffect(() => {
    if (user?.role === 'VENDOR') return;
    api<{ vendors: VendorRef[] }>('/df/vendors').then((result) => setVendors(result.vendors)).catch(() => {});
  }, [user?.role]);
  if (user?.role === 'VENDOR') return null;
  return (
    <select className="input df-vendor-filter" aria-label="Filter by vendor" value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">All vendors</option>
      {vendors.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}
    </select>
  );
}

const queryFor = (vendorId: string) => (vendorId ? `?vendorId=${encodeURIComponent(vendorId)}` : '');

export function DfOverview() {
  const { user } = useAuth();
  const { data, error } = useLoader<Overview>('/df/overview');
  const vendor = user?.role === 'VENDOR';
  return (
    <>
      <header className="page-head tone-teal">
        <h1>Direct Fulfilment</h1>
        <p>{vendor
          ? 'Create the daily challan for each pickup. A weekly invoice is created every Saturday for that week’s challans.'
          : 'Direct Fulfilment challans, weekly invoices, returns and vendor payments.'}</p>
      </header>
      {error && <div className="alert" style={{ marginBottom: 16 }}>{error}</div>}
      {!data ? <TableLoading label="Loading Direct Fulfilment…" /> : (
        <>
          <div className="stats df-stats">
            <div className="stat stat-blue"><span className="stat-label">Challans</span><span className="stat-value">{data.challans}</span></div>
            <div className="stat stat-violet"><span className="stat-label">Weekly invoices</span><span className="stat-value">{data.invoices}</span></div>
            <div className="stat stat-green"><span className="stat-label">Invoiced</span><span className="stat-value">{money(data.invoiced)}</span></div>
            <div className="stat stat-amber"><span className="stat-label">Pending payment</span><span className="stat-value">{money(data.pending)}</span></div>
          </div>
          <div className="card df-flow">
            <h2>How Direct Fulfilment works</h2>
            <ol>
              <li>The vendor sends the goods directly to the customer.</li>
              <li>The vendor creates a delivery challan for each day’s pickup. The challan is confirmed when it is created, because the pickup boy has confirmed the pickup.</li>
              <li>Every Saturday, one invoice is created for the vendor’s challans from Sunday to Saturday of that week.</li>
              <li>A returned item first reaches the Cocoblue warehouse. A usable return stays there for the next order, and the vendor is still paid for it.</li>
              <li>A damaged return goes from Cocoblue to the AFK warehouse and then to the vendor. Its amount is deducted from the next payment.</li>
            </ol>
          </div>
          <div className="df-links">
            <Link className="card df-link" to="/df/challans"><strong>Challans</strong><span>{data.uninvoiced} waiting for the Saturday invoice</span></Link>
            <Link className="card df-link" to="/df/invoices"><strong>Weekly invoices</strong><span>{data.invoices} created</span></Link>
            <Link className="card df-link" to="/df/returns"><strong>Returns</strong><span>{data.returns} recorded</span></Link>
            <Link className="card df-link" to="/df/payments"><strong>Payments</strong><span>{money(data.paid)} paid</span></Link>
          </div>
        </>
      )}
    </>
  );
}

export function DfChallans() {
  const { user } = useAuth();
  const vendor = user?.role === 'VENDOR';
  const [vendorId, setVendorId] = useState('');
  const { data, error, load } = useLoader<{ challans: Challan[] }>(`/df/challans${queryFor(vendorId)}`);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState('');
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const rows = useMemo(() => (data?.challans ?? []).filter((challan) => !needle || [challan.number, challan.vendor.name, challan.invoice?.number ?? '', ...challan.lines.map((line) => line.masterSku)]
    .some((value) => value.toLowerCase().includes(needle))), [data, needle]);

  const toggle = (id: string) => setOpen((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  return (
    <>
      <header className="page-head tone-teal df-head">
        <div>
          <h1>Challans</h1>
          <p>Daily delivery challans for Direct Fulfilment pickups. Each challan is confirmed when it is created.</p>
        </div>
        {vendor && <button type="button" className="btn" onClick={() => setCreating(true)}>Create challan</button>}
      </header>
      {error && <div className="alert" style={{ marginBottom: 16 }}>{error}</div>}
      {notice && <div className="alert alert-ok" style={{ marginBottom: 16 }}>{notice}</div>}
      <div className="df-toolbar">
        <VendorFilter value={vendorId} onChange={setVendorId} />
        <input className="input search-box" type="search" aria-label="Search challans" placeholder="Search challan, vendor or Master SKU" value={q} onChange={(event) => setQ(event.target.value)} />
      </div>
      {!data ? <TableLoading label="Loading challans…" /> : (
        <div className="card table-wrap">
          <table className="dense cards">
            <thead>
              <tr>
                <th>Challan No.</th>
                <th>Date</th>
                {!vendor && <th>Vendor</th>}
                <th>Pieces</th>
                <th>Taxable value</th>
                <th>Total value</th>
                <th>Status</th>
                <th>Weekly invoice</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((challan) => (
                <Fragment key={challan.id}>
                  <tr>
                    <td data-label="Challan No.">
                      <button type="button" className="df-expand" aria-expanded={open.has(challan.id)} onClick={() => toggle(challan.id)}>
                        <span aria-hidden="true">{open.has(challan.id) ? '▾' : '▸'}</span> {challan.number}
                      </button>
                    </td>
                    <td data-label="Date">{formatDateOnly(challan.challanDate)}</td>
                    {!vendor && <td data-label="Vendor">{challan.vendor.name}</td>}
                    <td data-label="Pieces">{challan.units}</td>
                    <td data-label="Taxable value">{money(challan.taxable)}</td>
                    <td data-label="Total value">{money(challan.total)}</td>
                    <td data-label="Status"><span className="status status-on">Confirmed</span></td>
                    <td data-label="Weekly invoice">{challan.invoice ? <Link to="/df/invoices">Invoice {challan.invoice.number}</Link> : <span className="muted">On Saturday</span>}</td>
                    <td data-label=""><DownloadButton path={`/df/challans/${challan.id}/pdf`} fileName={`Challan-${challan.number}.pdf`} /></td>
                  </tr>
                  {open.has(challan.id) && (
                    <tr className="df-detail-row">
                      <td colSpan={vendor ? 8 : 9}>
                        <table className="dense df-lines">
                          <thead><tr><th>S. No.</th><th>Particular</th><th>ASIN</th><th>Total Pcs</th><th>Rate</th><th>Amount</th></tr></thead>
                          <tbody>
                            {challan.lines.map((line, index) => (
                              <tr key={line.id}>
                                <td>{index + 1}</td>
                                <td>{line.masterSku}</td>
                                <td>{line.asin ?? '—'}</td>
                                <td>{line.qty}</td>
                                <td>{money(line.rate)}</td>
                                <td>{money(line.amount)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
              {!rows.length && <tr><td colSpan={vendor ? 8 : 9} className="muted">{needle ? 'No challans match your search.' : 'No challans yet.'}</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {creating && (
        <CreateChallan
          onClose={() => setCreating(false)}
          onCreated={(number) => {
            setCreating(false);
            setNotice(`Challan ${number} is created and confirmed.`);
            void load();
          }}
        />
      )}
    </>
  );
}

function CreateChallan({ onClose, onCreated }: { onClose: () => void; onCreated: (number: string) => void }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [date, setDate] = useState(today());
  const [number, setNumber] = useState('');
  const [brand, setBrand] = useState('');
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ items: Item[] }>('/df/items?by=sku')
      .then((result) => {
        setItems(result.items);
        const known = result.items.find((item) => item.brand)?.brand;
        if (known) setBrand(known);
      })
      .catch((err) => setError(message(err, 'Could not load your items')));
  }, []);

  const needle = q.trim().toLowerCase();
  const itemSku = (item: Item) => item.sku ?? item.masterSku;
  const shown = (items ?? []).filter((item) => !needle || [itemSku(item), item.masterSku, item.styleId ?? '', item.asin ?? '', item.name ?? ''].some((value) => value.toLowerCase().includes(needle)) || Number(qty[itemSku(item)]) > 0);
  const chosen = Object.entries(qty).filter(([, value]) => value.trim() !== '' && Number(value) !== 0);
  const pieces = chosen.reduce((sum, [, value]) => sum + (Number(value) || 0), 0);
  const taxable = chosen.reduce((sum, [sku, value]) => {
    const item = items?.find((row) => itemSku(row) === sku);
    return sum + (Number(value) || 0) * (item?.rate ?? 0);
  }, 0);

  const submit = async () => {
    setError('');
    if (!chosen.length) {
      setError('Enter the quantity for at least one item.');
      return;
    }
    const invalid = chosen.find(([, value]) => !Number.isInteger(Number(value)) || Number(value) < 0);
    if (invalid) {
      setError(`${invalid[0]}: enter a whole number of pieces.`);
      return;
    }
    setBusy(true);
    try {
      const result = await api<{ number: string }>('/df/challans', {
        method: 'POST',
        body: {
          challanDate: date,
          number: number.trim() || undefined,
          brand: brand.trim() || undefined,
          lines: chosen.map(([sku, value]) => ({ sku, qty: Number(value) })),
        },
      });
      onCreated(result.number);
    } catch (err) {
      setError(message(err, 'Could not create the challan'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Create delivery challan" onClose={onClose} className="df-modal">
      <p className="muted df-modal-note">The challan is confirmed as soon as you create it, because the pickup boy has confirmed the pickup.</p>
      {error && <div className="alert" style={{ marginBottom: 12 }}>{error}</div>}
      <div className="df-form-grid">
        <label>Challan date<input className="input" type="date" max={today()} value={date} onChange={(event) => setDate(event.target.value)} /></label>
        <label>Challan No.<input className="input" placeholder="Generated if left blank" value={number} onChange={(event) => setNumber(event.target.value)} /></label>
        <label>Brand Name<input className="input" value={brand} onChange={(event) => setBrand(event.target.value)} /></label>
      </div>
      <input className="input search-box df-item-search" type="search" aria-label="Search items" placeholder="Search SKU, Master SKU, ASIN or name" value={q} onChange={(event) => setQ(event.target.value)} />
      {!items ? <TableLoading label="Loading items…" /> : (
        <div className="table-wrap df-item-list">
          <table className="dense">
            <thead><tr><th>SKU</th><th>ASIN</th><th>Rate</th><th>Total Pcs</th></tr></thead>
            <tbody>
              {shown.map((item) => (
                <tr key={itemSku(item)}>
                  <td>{itemSku(item)}</td>
                  <td className="muted">{item.asin ?? '—'}</td>
                  <td>{item.rate === null ? <span className="muted">No Wh TP</span> : money(item.rate)}</td>
                  <td>
                    <input
                      className="input input-sm"
                      style={{ width: 100 }}
                      type="number"
                      min={0}
                      step={1}
                      aria-label={`Pieces of ${itemSku(item)}`}
                      disabled={item.rate === null}
                      value={qty[itemSku(item)] ?? ''}
                      onChange={(event) => setQty((current) => ({ ...current, [itemSku(item)]: event.target.value }))}
                    />
                  </td>
                </tr>
              ))}
              {!shown.length && <tr><td colSpan={4} className="muted">{items.length ? 'No items match your search.' : 'No items are linked to your vendor yet.'}</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      <div className="df-modal-footer">
        <span>{chosen.length} items · {pieces} pcs · taxable {money(taxable)}</span>
        <div className="df-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn" disabled={busy || !items} onClick={() => void submit()}>{busy ? 'Creating…' : 'Create challan'}</button>
        </div>
      </div>
    </Modal>
  );
}

export function DfInvoices() {
  const { user } = useAuth();
  const vendor = user?.role === 'VENDOR';
  const [vendorId, setVendorId] = useState('');
  const { data, error } = useLoader<{ invoices: Invoice[] }>(`/df/invoices${queryFor(vendorId)}`);
  return (
    <>
      <header className="page-head tone-teal">
        <h1>Weekly invoices</h1>
        <p>Every Saturday, one invoice is created for each vendor and lists that vendor’s challans from Sunday to Saturday.</p>
      </header>
      {error && <div className="alert" style={{ marginBottom: 16 }}>{error}</div>}
      <div className="df-toolbar"><VendorFilter value={vendorId} onChange={setVendorId} /></div>
      {!data ? <TableLoading label="Loading invoices…" /> : (
        <div className="card table-wrap">
          <table className="dense cards">
            <thead>
              <tr>
                <th>Invoice No.</th>
                <th>Invoice date</th>
                {!vendor && <th>Vendor</th>}
                <th>Period</th>
                <th>Challans</th>
                <th>Pieces</th>
                <th>Taxable value</th>
                <th>Total</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.invoices.map((invoice) => (
                <tr key={invoice.id}>
                  <td data-label="Invoice No."><strong>{invoice.number}</strong></td>
                  <td data-label="Invoice date">{formatDateOnly(invoice.invoiceDate)}</td>
                  {!vendor && <td data-label="Vendor">{invoice.vendor.name}</td>}
                  <td data-label="Period">{formatDateOnly(invoice.periodStart)} to {formatDateOnly(invoice.periodEnd)}</td>
                  <td data-label="Challans">{invoice.challans.map((challan) => challan.number).join(', ') || '—'}</td>
                  <td data-label="Pieces">{invoice.units}</td>
                  <td data-label="Taxable value">{money(invoice.taxable)}</td>
                  <td data-label="Total">{money(invoice.total)}</td>
                  <td data-label=""><DownloadButton path={`/df/invoices/${invoice.id}/pdf`} fileName={`DF-Invoice-${invoice.number}.pdf`} /></td>
                </tr>
              ))}
              {!data.invoices.length && <tr><td colSpan={vendor ? 8 : 9} className="muted">No weekly invoices yet. The invoice for this week is created on Saturday.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function DfReturns() {
  const { user } = useAuth();
  const vendor = user?.role === 'VENDOR';
  const canRecord = user?.role === 'ADMIN' || user?.role === 'PURCHASE' || user?.role === 'ACCOUNTS';
  const [vendorId, setVendorId] = useState('');
  const { data, error, setError, load } = useLoader<{ returns: DfReturn[] }>(`/df/returns${queryFor(vendorId)}`);
  const [recording, setRecording] = useState(false);
  const [notice, setNotice] = useState('');
  const [sending, setSending] = useState('');

  const sendToVendor = async (row: DfReturn) => {
    setSending(row.id);
    try {
      await api(`/df/returns/${row.id}/send-to-vendor`, { method: 'POST', body: {} });
      setNotice(`${row.number} is marked as returned to the vendor.`);
      await load();
    } catch (err) {
      setError(message(err, 'Could not update the return'));
    } finally {
      setSending('');
    }
  };

  return (
    <>
      <header className="page-head tone-teal df-head">
        <div>
          <h1>Returns</h1>
          <p>A returned item first reaches the Cocoblue warehouse. Usable returns stay there for the next order and the vendor is paid. Damaged returns go to the AFK warehouse and then to the vendor, and are deducted from the next payment.</p>
        </div>
        {canRecord && <button type="button" className="btn" onClick={() => setRecording(true)}>Record return</button>}
      </header>
      {error && <div className="alert" style={{ marginBottom: 16 }}>{error}</div>}
      {notice && <div className="alert alert-ok" style={{ marginBottom: 16 }}>{notice}</div>}
      <div className="df-toolbar"><VendorFilter value={vendorId} onChange={setVendorId} /></div>
      {!data ? <TableLoading label="Loading returns…" /> : (
        <div className="card table-wrap">
          <table className="dense cards">
            <thead>
              <tr>
                <th>Return</th>
                <th>Date</th>
                {!vendor && <th>Vendor</th>}
                <th>Order ID</th>
                <th>Master SKU</th>
                <th>Qty</th>
                <th>Condition</th>
                <th>Where it is</th>
                <th>Payment</th>
                {canRecord && <th />}
              </tr>
            </thead>
            <tbody>
              {data.returns.map((row) => (
                <tr key={row.id}>
                  <td data-label="Return"><strong>{row.number}</strong></td>
                  <td data-label="Date">{formatDateOnly(row.returnDate)}</td>
                  {!vendor && <td data-label="Vendor">{row.vendor.name}</td>}
                  <td data-label="Order ID">{row.orderId ?? '—'}</td>
                  <td data-label="Master SKU">{row.masterSku}{row.asin && <div className="muted">{row.asin}</div>}</td>
                  <td data-label="Qty">{row.qty}</td>
                  <td data-label="Condition"><span className={row.condition === 'DAMAGED' ? 'status status-off' : 'status status-on'}>{row.condition === 'DAMAGED' ? 'Damaged' : 'Usable'}</span></td>
                  <td data-label="Where it is">{RETURN_STATUS[row.status]}</td>
                  <td data-label="Payment">
                    {row.condition === 'USABLE'
                      ? 'Vendor is paid'
                      : <>Deduct {money(row.deduction)}<div className="muted">{row.settledAt ? 'Deducted' : 'Deducted from next payment'}</div></>}
                  </td>
                  {canRecord && (
                    <td data-label="">
                      {row.condition === 'DAMAGED' && row.status !== 'RETURNED_TO_VENDOR' && (
                        <button type="button" className="btn btn-sm" disabled={sending === row.id} onClick={() => void sendToVendor(row)}>
                          {sending === row.id ? 'Saving…' : 'Sent to vendor'}
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
              {!data.returns.length && <tr><td colSpan={10} className="muted">No returns recorded.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {recording && (
        <RecordReturn
          onClose={() => setRecording(false)}
          onCreated={(number) => {
            setRecording(false);
            setNotice(`Return ${number} is recorded.`);
            void load();
          }}
        />
      )}
    </>
  );
}

function RecordReturn({ onClose, onCreated }: { onClose: () => void; onCreated: (number: string) => void }) {
  const [vendors, setVendors] = useState<VendorRef[]>([]);
  const [vendorId, setVendorId] = useState('');
  const [items, setItems] = useState<Item[]>([]);
  const [masterSku, setMasterSku] = useState('');
  const [date, setDate] = useState(today());
  const [orderId, setOrderId] = useState('');
  const [qty, setQty] = useState('1');
  const [condition, setCondition] = useState<'USABLE' | 'DAMAGED'>('USABLE');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ vendors: VendorRef[] }>('/df/vendors').then((result) => setVendors(result.vendors)).catch((err) => setError(message(err, 'Could not load vendors')));
  }, []);

  useEffect(() => {
    setMasterSku('');
    setItems([]);
    if (!vendorId) return;
    api<{ items: Item[] }>(`/df/items?vendorId=${encodeURIComponent(vendorId)}`)
      .then((result) => setItems(result.items))
      .catch((err) => setError(message(err, 'Could not load the vendor’s items')));
  }, [vendorId]);

  const submit = async () => {
    setError('');
    if (!vendorId || !masterSku) {
      setError('Choose the vendor and the Master SKU.');
      return;
    }
    if (!Number.isInteger(Number(qty)) || Number(qty) < 1) {
      setError('Enter a whole number of pieces, at least 1.');
      return;
    }
    setBusy(true);
    try {
      const result = await api<{ number: string }>('/df/returns', {
        method: 'POST',
        body: { vendorId, returnDate: date, orderId: orderId.trim() || undefined, masterSku, qty: Number(qty), condition, note: note.trim() || undefined },
      });
      onCreated(result.number);
    } catch (err) {
      setError(message(err, 'Could not record the return'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Record return" onClose={onClose}>
      <p className="muted df-modal-note">The returned item first reaches the Cocoblue warehouse.</p>
      {error && <div className="alert" style={{ marginBottom: 12 }}>{error}</div>}
      <div className="df-form-grid">
        <label>Vendor
          <select className="input" value={vendorId} onChange={(event) => setVendorId(event.target.value)}>
            <option value="">Choose vendor</option>
            {vendors.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}
          </select>
        </label>
        <label>Master SKU
          <select className="input" value={masterSku} onChange={(event) => setMasterSku(event.target.value)} disabled={!vendorId}>
            <option value="">Choose Master SKU</option>
            {items.map((item) => <option key={item.masterSku} value={item.masterSku}>{item.masterSku}{item.rate === null ? '' : ` · ${money(item.rate)}`}</option>)}
          </select>
        </label>
        <label>Return date<input className="input" type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
        <label>Quantity<input className="input" type="number" min={1} step={1} value={qty} onChange={(event) => setQty(event.target.value)} /></label>
        <label>Order ID<input className="input" value={orderId} onChange={(event) => setOrderId(event.target.value)} /></label>
        <label>Condition
          <select className="input" value={condition} onChange={(event) => setCondition(event.target.value as 'USABLE' | 'DAMAGED')}>
            <option value="USABLE">Usable: stays at Cocoblue, vendor is paid</option>
            <option value="DAMAGED">Damaged: goes to AFK warehouse, then vendor</option>
          </select>
        </label>
        <label className="df-wide">Note<input className="input" value={note} onChange={(event) => setNote(event.target.value)} /></label>
      </div>
      <div className="df-modal-footer">
        <span />
        <div className="df-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn" disabled={busy} onClick={() => void submit()}>{busy ? 'Saving…' : 'Record return'}</button>
        </div>
      </div>
    </Modal>
  );
}

export function DfPayments() {
  const { user } = useAuth();
  const vendor = user?.role === 'VENDOR';
  const canPay = user?.role === 'ADMIN' || user?.role === 'ACCOUNTS';
  const [vendorId, setVendorId] = useState('');
  const { data, error, load } = useLoader<{ rows: PaymentRow[]; payments: Payment[] }>(`/df/payments${queryFor(vendorId)}`);
  const [paying, setPaying] = useState<PaymentRow | null>(null);
  const [notice, setNotice] = useState('');

  return (
    <>
      <header className="page-head tone-teal">
        <h1>DF payments</h1>
        <p>Payment against weekly Direct Fulfilment invoices. Damaged returns are deducted from the next payment. Usable returns do not reduce the payment.</p>
      </header>
      {error && <div className="alert" style={{ marginBottom: 16 }}>{error}</div>}
      {notice && <div className="alert alert-ok" style={{ marginBottom: 16 }}>{notice}</div>}
      <div className="df-toolbar"><VendorFilter value={vendorId} onChange={setVendorId} /></div>
      {!data ? <TableLoading label="Loading payments…" /> : (
        <>
          <div className="card table-wrap" style={{ marginBottom: 18 }}>
            <table className="dense cards">
              <thead>
                <tr>
                  <th>Vendor</th>
                  <th>Invoiced</th>
                  <th>Damaged return deduction</th>
                  <th>Usable return units</th>
                  <th>Paid</th>
                  <th>Pending</th>
                  {canPay && <th />}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => (
                  <tr key={row.vendor.id}>
                    <td data-label="Vendor">{row.vendor.name}</td>
                    <td data-label="Invoiced">{money(row.invoiced)}</td>
                    <td data-label="Damaged return deduction">{money(row.damagedDeduction)}</td>
                    <td data-label="Usable return units">{row.usableReturnUnits}</td>
                    <td data-label="Paid">{money(row.paid)}</td>
                    <td data-label="Pending"><strong>{money(row.pending)}</strong></td>
                    {canPay && <td data-label=""><button type="button" className="btn btn-sm" onClick={() => setPaying(row)}>Record payment</button></td>}
                  </tr>
                ))}
                {!data.rows.length && <tr><td colSpan={7} className="muted">{vendor ? 'No Direct Fulfilment invoices or payments yet.' : 'No vendor has Direct Fulfilment activity yet.'}</td></tr>}
              </tbody>
            </table>
          </div>
          <h2 className="df-section-title">Payment records</h2>
          <div className="card table-wrap">
            <table className="dense cards">
              <thead><tr><th>Date</th>{!vendor && <th>Vendor</th>}<th>Amount paid</th><th>Damaged deduction</th><th>UTR</th><th>Note</th></tr></thead>
              <tbody>
                {data.payments.map((payment) => (
                  <tr key={payment.id}>
                    <td data-label="Date">{formatDateTime(payment.paidAt)}</td>
                    {!vendor && <td data-label="Vendor">{payment.vendor.name}</td>}
                    <td data-label="Amount paid">{money(payment.amount)}</td>
                    <td data-label="Damaged deduction">{money(payment.deduction)}</td>
                    <td data-label="UTR">{payment.utr}</td>
                    <td data-label="Note">{payment.note ?? '—'}</td>
                  </tr>
                ))}
                {!data.payments.length && <tr><td colSpan={6} className="muted">No payments recorded.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
      {paying && (
        <RecordPayment
          row={paying}
          onClose={() => setPaying(null)}
          onSaved={() => {
            setNotice(`Payment to ${paying.vendor.name} is recorded.`);
            setPaying(null);
            void load();
          }}
        />
      )}
    </>
  );
}

function RecordPayment({ row, onClose, onSaved }: { row: PaymentRow; onClose: () => void; onSaved: () => void }) {
  const [amount, setAmount] = useState(row.pending > 0 ? String(row.pending) : '');
  const [utr, setUtr] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!(Number(amount) > 0)) {
      setError('Enter the amount paid.');
      return;
    }
    if (!utr.trim()) {
      setError('Enter the UTR.');
      return;
    }
    setBusy(true);
    try {
      await api('/df/payments', { method: 'POST', body: { vendorId: row.vendor.id, amount: Number(amount), utr: utr.trim(), note: note.trim() || undefined } });
      onSaved();
    } catch (err) {
      setError(message(err, 'Could not record the payment'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Record payment to ${row.vendor.name}`} onClose={onClose}>
      <p className="muted df-modal-note">Pending {money(row.pending)}. Damaged return deduction so far: {money(row.damagedDeduction)}.</p>
      {error && <div className="alert" style={{ marginBottom: 12 }}>{error}</div>}
      <div className="df-form-grid">
        <label>Amount paid<input className="input" type="number" min={0} step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
        <label>UTR<input className="input" value={utr} onChange={(event) => setUtr(event.target.value)} /></label>
        <label className="df-wide">Note<input className="input" value={note} onChange={(event) => setNote(event.target.value)} /></label>
      </div>
      <div className="df-modal-footer">
        <span />
        <div className="df-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn" disabled={busy} onClick={() => void submit()}>{busy ? 'Saving…' : 'Record payment'}</button>
        </div>
      </div>
    </Modal>
  );
}
