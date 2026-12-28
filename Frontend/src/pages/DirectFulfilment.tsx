import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { uploadFile } from '../lib/api';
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
const uploadedDay = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : '');
const message = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

interface VendorRef { id: string; name: string }

interface UploadedInvoice {
  challanId: string;
  challanNumbers: string[];
  challans: { id: string; number: string; model: 'CENTRALISED' | 'SELF_SHIPPED'; challanDate: string }[];
  models: ('CENTRALISED' | 'SELF_SHIPPED')[];
  traceNumber: string;
  fileName: string;
  uploadedAt: string | null;
  vendor: { id: string; name: string };
  units: number;
  total: number;
}

interface WaitingChallan {
  id: string;
  number: string;
  challanDate: string;
  model: 'CENTRALISED' | 'SELF_SHIPPED';
  brand: string | null;
  vendor: { name: string; gstin: string | null; address: string | null };
  gstPercent: number;
  taxable: number;
  gst: number;
  units: number;
  total: number;
  lines: {
    id: string;
    sku: string;
    asin: string | null;
    name: string | null;
    qty: number;
    sentQty: number;
    receivedQty: number | null;
    rate: number;
    amount: number;
  }[];
  orders: { orderId: string; sku: string; asin: string | null; qty: number; trackingId: string | null; verifiedQty?: number; invoiceableQty?: number; verifyRemark?: string | null; invoiceId?: string | null }[];
}

const orderType = (model: string) => (model === 'CENTRALISED' ? 'Centralised' : 'Self-Shipped');
const INVOICE_FILES = '.pdf,.png,.jpg,.jpeg';

/** The vendor ticks challans and uploads one invoice that covers all of them. */
function InvoiceUpload({ model, onUploaded }: { model: WaitingChallan['model']; onUploaded: (notice: string) => Promise<void> }) {
  const { data, error, setError, load } = useLoader<{ gstPercent: number; challans: WaitingChallan[] }>('/df/invoices/waiting');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<WaitingChallan | null>(null);
  const challans = (data?.challans ?? []).filter((challan) => challan.model === model);
  const selected = challans.filter((challan) => picked.has(challan.id));
  const taxable = selected.reduce((sum, challan) => sum + challan.taxable, 0);
  // to the paisa, never to a whole rupee
  const total = Math.round((taxable + (taxable * (data?.gstPercent ?? 0)) / 100) * 100) / 100;
  const units = selected.reduce((sum, challan) => sum + challan.units, 0);
  const all = challans.length > 0 && selected.length === challans.length;
  const toggle = (id: string) => setPicked((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const upload = async (file: File) => {
    setError('');
    try {
      const ids = selected.map((challan) => challan.id).join(',');
      const result = await uploadFile<{ invoiceTraceNumber: string; challans: number }>('/df/self-shipped/invoices', file, { challanIds: ids });
      setPicked(new Set());
      await onUploaded(`Invoice uploaded for ${result.challans} ${result.challans === 1 ? 'challan' : 'challans'}. Invoice ID: ${result.invoiceTraceNumber}.`);
      await load();
    } catch (err) {
      // reload first: loading clears the error message
      await load();
      setError(message(err, 'Could not upload the invoice'));
    }
  };

  return (
    <>
      <h2 className="df-section-title">Upload an invoice</h2>
      <p className="muted df-challan-hint">{model === 'SELF_SHIPPED'
        ? 'A Self-Shipped challan can be invoiced only after every item on it is verified. Click a challan to see the orders, remarks, rate and total. Match those figures on your invoice, then tick the challans and upload.'
        : 'Click a challan to see its items, quantity, rate and total. Match those figures on your invoice, then tick the challans and upload.'}</p>
      {error && <div className="alert" style={{ marginBottom: 16 }}>{error}</div>}
      {!data ? <TableLoading label="Loading challans…" /> : !challans.length ? (
        <div className="card empty-list" style={{ marginBottom: 18 }}>{model === 'SELF_SHIPPED' ? 'No fully verified Self-Shipped challans are waiting for an invoice.' : `No ${orderType(model)} challans are waiting for an invoice.`}</div>
      ) : (
        <div className="card table-wrap" style={{ marginBottom: 18 }}>
          <table className="dense cards">
            <thead>
              <tr>
                <th><label><input type="checkbox" checked={all} onChange={() => setPicked(all ? new Set() : new Set(challans.map((challan) => challan.id)))} /> Select all</label></th>
                <th>Date</th>
                <th>Pieces</th>
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              {challans.map((challan) => (
                <tr key={challan.id}>
                  <td data-label="Challan">
                    <div className="df-challan-pick">
                      <input type="checkbox" checked={picked.has(challan.id)} onChange={() => toggle(challan.id)} aria-label={`Select challan ${challan.number}`} />
                      <button type="button" className="record-link" onClick={() => setOpen(challan)} title={`See details of challan ${challan.number}`}>{challan.number}</button>
                    </div>
                  </td>
                  <td data-label="Date">{formatDateOnly(challan.challanDate)}</td>
                  <td data-label="Pieces">{challan.units}</td>
                  <td data-label="Total">{money(challan.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="df-central-step df-invoice-bar">
            <span>{selected.length
              ? <><strong>{selected.length} {selected.length === 1 ? 'challan' : 'challans'}</strong> · {units} pieces · {money(total)}. Your invoice should match this.</>
              : 'Tick the challans that are on your invoice.'}</span>
            {selected.length > 0 && <FileUploadButton label="Upload invoice" accept={INVOICE_FILES} onFile={upload} />}
          </div>
        </div>
      )}
      {open && <ChallanTally challan={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/** Line-by-line challan details, so the vendor can match the invoice before uploading it. */
function ChallanTally({ challan, onClose }: { challan: WaitingChallan; onClose: () => void }) {
  const [error, setError] = useState('');
  return (
    <Modal title={`Challan ${challan.number}`} onClose={onClose} className="df-challan-modal">
      <div className="stack">
        {error && <div className="alert">{error}</div>}
        <p className="muted" style={{ margin: 0 }}>
          {orderType(challan.model)} · {formatDateOnly(challan.challanDate)}
          {challan.brand ? ` · ${challan.brand}` : ''}
        </p>
          {challan.model === 'CENTRALISED' && challan.lines.some((line) => line.sentQty !== line.qty) && (
          <p className="muted" style={{ margin: 0 }}>The warehouse accepted fewer pieces than were sent. The invoice uses the received quantity.</p>
        )}
        {challan.model === 'SELF_SHIPPED' && challan.orders.some((order) => order.verifyRemark) && (
          <p className="muted" style={{ margin: 0 }}>This challan is fully verified, so the invoice uses every item on it.</p>
        )}
        <dl className="record-facts">
          <div><dt>Vendor</dt><dd>{challan.vendor.name}</dd></div>
          <div><dt>GSTIN</dt><dd>{challan.vendor.gstin || '—'}</dd></div>
          <div><dt>Pieces</dt><dd>{challan.units}</dd></div>
          <div><dt>GST</dt><dd>{challan.gstPercent}%</dd></div>
        </dl>
        {challan.vendor.address && <p className="muted" style={{ margin: 0 }}>{challan.vendor.address}</p>}
        <div className="table-wrap">
          <table className="dense cards">
            <thead>
              <tr>
                <th>SKU</th>
                <th>ASIN</th>
                <th>Item</th>
                {challan.model === 'CENTRALISED' && <th>Sent</th>}
                <th>{challan.model === 'CENTRALISED' ? 'Received' : 'Qty'}</th>
                <th>Wh TP</th>
                <th>Amount</th>
              </tr>
            </thead>
            <tbody>
              {challan.lines.map((line) => (
                <tr key={line.id}>
                  <td data-label="SKU"><strong>{line.sku}</strong></td>
                  <td data-label="ASIN" className="muted">{line.asin || '—'}</td>
                  <td data-label="Item" className="muted">{line.name || '—'}</td>
                  {challan.model === 'CENTRALISED' && <td data-label="Sent">{line.sentQty}</td>}
                  <td data-label={challan.model === 'CENTRALISED' ? 'Received' : 'Qty'}>{line.qty}</td>
                  <td data-label="Wh TP">{money(line.rate)}</td>
                  <td data-label="Amount">{money(line.amount)}</td>
                </tr>
              ))}
              {!challan.lines.length && <tr><td colSpan={challan.model === 'CENTRALISED' ? 7 : 6} className="muted">No billable items on this challan.</td></tr>}
            </tbody>
          </table>
        </div>
        {!!challan.orders.length && (
          <div className="table-wrap">
            <table className="dense cards">
              <thead><tr><th>Order ID</th><th>SKU</th><th>Qty</th><th>Tracking ID</th><th>Verified</th><th>Remark</th><th>Invoice ID</th></tr></thead>
              <tbody>
                {challan.orders.map((order, index) => (
                  <tr key={`${order.orderId}-${order.sku}-${index}`}>
                    <td data-label="Order ID">{order.orderId}</td>
                    <td data-label="SKU">{order.sku}</td>
                    <td data-label="Qty">{order.qty}</td>
                    <td data-label="Tracking ID">{order.trackingId || '—'}</td>
                    <td data-label="Verified">{order.invoiceableQty ?? order.verifiedQty ?? '—'}</td>
                    <td data-label="Remark">{order.verifyRemark ? <span className="df-inline-error">{order.verifyRemark}</span> : (order.verifiedQty ?? 0) >= order.qty ? 'Verified' : 'Waiting for Amazon verification'}</td>
                    <td data-label="Invoice ID">{order.invoiceId || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="card po-totals" style={{ width: '100%', margin: 0 }}>
          <div><span>Taxable</span><strong>{money(challan.taxable)}</strong></div>
          <div><span>GST {challan.gstPercent}%</span><strong>{money(challan.gst)}</strong></div>
          <div className="po-grand"><span>Invoice should match</span><strong>{money(challan.total)}</strong></div>
        </div>
        <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}>
          <button
            type="button"
            className="btn btn-quiet"
            onClick={() => void downloadFile(`/df/challans/${challan.id}/pdf`, `Challan-${challan.number}.pdf`).catch((err) => setError(message(err, 'Could not download the challan')))}
          >
            Download challan
          </button>
          <button type="button" className="btn" onClick={onClose}>Close</button>
        </div>
      </div>
    </Modal>
  );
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
  status: 'AT_AFK_WAREHOUSE' | 'RETURNED_TO_VENDOR';
  note: string | null;
  settledAt: string | null;
  deduction: number;
  vendor: VendorRef;
}

interface PaymentRow {
  vendor: VendorRef;
  invoiced: number;
  paid: number;
  deducted: number;
  outstanding: number;
  toDeduct: number;
  notInvoiced: number;
}

interface PayableInvoice {
  traceNumber: string;
  vendor: VendorRef;
  challanId: string;
  fileName: string;
  challanNumbers: string[];
  models: string[];
  uploadedAt: string;
  ageDays: number;
  total: number;
  paid: number;
  deducted: number;
  balance: number;
  status: 'UNPAID' | 'PARTLY_PAID' | 'PAID';
}

interface Payment {
  id: string;
  vendor: VendorRef;
  invoiceTraceNumber: string | null;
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
  invoiced: number;
  paid: number;
  outstanding: number;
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

function FileUploadButton({ label, accept, onFile }: { label: string; accept: string; onFile: (file: File) => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept={accept}
        hidden
        onChange={async (event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file) return;
          setBusy(true);
          try {
            await onFile(file);
          } finally {
            setBusy(false);
          }
        }}
      />
      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => input.current?.click()}>
        {busy ? 'Uploading…' : label}
      </button>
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
          ? 'Your Centralised and Self-Shipped orders, challans, invoices, returns and payments.'
          : 'Direct Fulfilment challans, invoices, returns and vendor payments.'}</p>
      </header>
      {error && <div className="alert" style={{ marginBottom: 16 }}>{error}</div>}
      {!data ? <TableLoading label="Loading Direct Fulfilment…" /> : (
        <>
          <div className="stats df-stats">
            <div className="stat stat-blue"><span className="stat-label">Challans</span><span className="stat-value">{data.challans}</span></div>
            <div className="stat stat-violet"><span className="stat-label">Invoices</span><span className="stat-value">{data.invoices}</span></div>
            <div className="stat stat-green"><span className="stat-label">Invoiced</span><span className="stat-value">{money(data.invoiced)}</span></div>
            <div className="stat stat-amber"><span className="stat-label">Outstanding</span><span className="stat-value">{money(data.outstanding)}</span></div>
          </div>
          <div className="card df-flow">
            <h2>How Direct Fulfilment works</h2>
            <ol>
              <li>In Centralised, AFK uploads the order file. The vendor accepts the order and sends the goods. The AFK warehouse accepts the quantity, then labels and ships them. The vendor uploads the seal or signature, which creates the challan. Pieces the warehouse does not accept go back to the same vendor, to be sent on a new challan.</li>
              <li>In Self-Shipped Direct Fulfilment, the vendor labels the goods and sends them directly to the customer.</li>
              <li>The vendor uploads the Self-Shipped Excel sheet. The order ID is taken from Reference Code, and the orders appear on Self-Shipped Orders.</li>
              <li>For each upload, the delivery challan is created automatically. The challan is confirmed when it is created.</li>
              <li>On the right side of the uploaded file, the vendor uploads the seal or signature. The challan can be downloaded after the seal or signature is uploaded, and it is printed on the challan.</li>
              <li>On the Invoices page, the vendor ticks one or more challans and uploads one invoice from their own books for all of them. A Self-Shipped challan can be invoiced only after every item is verified and the seal or signature is uploaded. A Centralised challan can be invoiced once it is created.</li>
              <li>A damaged return goes from the Cocoblue warehouse to the AFK warehouse and then to the vendor. Its amount is deducted from the next payment.</li>
              <li>{vendor
                ? 'AFK pays invoice by invoice. An invoice stays Not received or Part received until its balance is zero, then it is Received.'
                : 'AFK pays invoice by invoice. An invoice stays Unpaid or Partly paid until its balance is zero, then it is Paid.'}</li>
            </ol>
          </div>
          <div className="df-links">
            <Link className="card df-link" to="/df/centralised"><strong>Centralised Orders</strong><span>Vendor allocation, acceptance and challans</span></Link>
            <Link className="card df-link" to="/df/manifest"><strong>Self-Shipped Orders</strong><span>Upload orders, download challans, upload seals</span></Link>
            <Link className="card df-link" to="/df/invoices"><strong>Invoices</strong><span>{data.invoices} in total</span></Link>
            <Link className="card df-link" to="/df/returns"><strong>Return</strong><span>{data.returns} recorded</span></Link>
            <Link className="card df-link" to="/df/payments"><strong>Payments</strong><span>{money(data.paid)} {vendor ? 'received' : 'paid'}</span></Link>
          </div>
        </>
      )}
    </>
  );
}

export function DfInvoices() {
  const { user } = useAuth();
  const vendor = user?.role === 'VENDOR';
  const [vendorId, setVendorId] = useState('');
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [tab, setTab] = useState<WaitingChallan['model'] | 'ALL'>('CENTRALISED');
  const { data, error, setError, load } = useLoader<{ invoices: UploadedInvoice[] }>(`/df/invoices${queryFor(vendorId)}`);
  const [notice, setNotice] = useState('');
  const [open, setOpen] = useState<UploadedInvoice | null>(null);
  const needle = q.trim().toLowerCase();
  const dateRangeInvalid = Boolean(from && to && from > to);
  const showDates = !vendor || tab === 'ALL';
  const rows = (data?.invoices ?? [])
    .filter((invoice) => tab === 'ALL' || invoice.models.includes(tab))
    .filter((invoice) => {
      if (!showDates) return true;
      if (dateRangeInvalid) return false;
      const day = uploadedDay(invoice.uploadedAt);
      if (from && (!day || day < from)) return false;
      if (to && (!day || day > to)) return false;
      return true;
    })
    .filter((invoice) => !needle || [invoice.traceNumber, ...invoice.challanNumbers, invoice.vendor.name]
      .some((value) => value.toLowerCase().includes(needle)));

  const replace = async (invoice: UploadedInvoice, file: File) => {
    setError('');
    setNotice('');
    try {
      await uploadFile(`/df/self-shipped/invoices/${invoice.traceNumber}/file`, file);
      setNotice(`The file for invoice ${invoice.traceNumber} is replaced.`);
      await load();
    } catch (err) {
      setError(message(err, 'Could not replace the invoice'));
    }
  };

  return (
    <>
      <header className="page-head tone-teal">
        <h1>Invoices</h1>
        <p>{vendor && tab !== 'ALL'
          ? 'Click a challan to see its details, tick the challans on your invoice, then upload one invoice for all of them. Each invoice gets a unique invoice ID.'
          : vendor ? 'All your uploaded invoices, each with its invoice ID. Click an invoice to see the challans used on it. Download any of them here.' : 'All the invoices vendors have uploaded, each with its unique invoice ID. Click an invoice to see the challans used on it.'}</p>
      </header>
      {error && <div className="alert" style={{ marginBottom: 16 }}>{error}</div>}
      {notice && <div className="alert alert-ok" style={{ marginBottom: 16 }}>{notice}</div>}
      <div className="tabs" role="tablist" aria-label="Order type">
        {(['CENTRALISED', 'SELF_SHIPPED', 'ALL'] as const).map((value) => (
          <button key={value} type="button" role="tab" aria-selected={tab === value} className={tab === value ? 'tab active' : 'tab'} onClick={() => { setTab(value); setNotice(''); setError(''); }}>
            {value === 'ALL' ? 'All Invoices' : orderType(value)}
          </button>
        ))}
      </div>
      {/* a new key clears the ticked challans when the tab changes */}
      {vendor && tab !== 'ALL' && <InvoiceUpload key={tab} model={tab} onUploaded={async (text) => { setNotice(text); await load(); }} />}
      {vendor && tab !== 'ALL' && <h2 className="df-section-title">Uploaded invoices</h2>}
      <div className="df-toolbar">
        {showDates && (
          <>
            <label className="df-date-filter">From
              <input className="input" type="date" aria-label="Invoices from date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} />
            </label>
            <label className="df-date-filter">To
              <input className="input" type="date" aria-label="Invoices to date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} />
            </label>
          </>
        )}
        <VendorFilter value={vendorId} onChange={setVendorId} />
        <input className="input search-box" type="search" aria-label="Search invoices" placeholder={vendor ? 'Search invoice ID or challan' : 'Search invoice ID, challan or vendor'} value={q} onChange={(event) => setQ(event.target.value)} />
      </div>
      {showDates && dateRangeInvalid && <div className="alert" style={{ marginBottom: 16 }}>The from date cannot be after the to date.</div>}
      {!data ? <TableLoading label="Loading invoices…" /> : (
        <div className="card table-wrap">
          <table className="dense cards">
            <thead>
              <tr>
                <th>Invoice ID</th>
                <th>Uploaded</th>
                {!vendor && <th>Vendor</th>}
                {tab === 'ALL' && <th>Order type</th>}
                <th>Pieces</th>
                <th>Total</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((invoice) => (
                <tr key={invoice.traceNumber}>
                  <td data-label="Invoice ID">
                    <button type="button" className="record-link" onClick={() => setOpen(invoice)} title={`See challans on invoice ${invoice.traceNumber}`}>
                      {invoice.traceNumber}
                    </button>
                  </td>
                  <td data-label="Uploaded">{invoice.uploadedAt ? formatDateOnly(uploadedDay(invoice.uploadedAt)) : '—'}</td>
                  {!vendor && <td data-label="Vendor">{invoice.vendor.name}</td>}
                  {tab === 'ALL' && <td data-label="Order type">{invoice.models.map(orderType).join(', ')}</td>}
                  <td data-label="Pieces">{invoice.units}</td>
                  <td data-label="Total">{money(invoice.total)}</td>
                  <td data-label="">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void downloadFile(`/df/self-shipped/invoices/${invoice.traceNumber}/file`, invoice.fileName)
                        .catch((err) => setError(message(err, 'Download failed')))}
                    >
                      Download
                    </button>
                    {vendor && <> <FileUploadButton label="Replace file" accept={INVOICE_FILES} onFile={(file) => replace(invoice, file)} /></>}
                  </td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={(vendor ? 5 : 6) + (tab === 'ALL' ? 1 : 0)} className="muted">{showDates && dateRangeInvalid ? 'Choose a valid date range.' : needle || (showDates && (from || to)) ? 'No invoices match these dates or search.' : 'No invoices uploaded yet.'}</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {open && <InvoiceChallans invoice={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/** Challans that were ticked when this invoice was uploaded. */
function InvoiceChallans({ invoice, onClose }: { invoice: UploadedInvoice; onClose: () => void }) {
  const { user } = useAuth();
  const vendor = user?.role === 'VENDOR';
  const [error, setError] = useState('');
  const challans = invoice.challans ?? [];
  return (
    <Modal title={`Invoice ${invoice.traceNumber}`} onClose={onClose}>
      <div className="stack">
        {error && <div className="alert">{error}</div>}
        <p className="muted" style={{ margin: 0 }}>
          These challans were used to make this invoice.
        </p>
        <dl className="record-facts">
          {!vendor && <div><dt>Vendor</dt><dd>{invoice.vendor.name}</dd></div>}
          <div><dt>Uploaded</dt><dd>{invoice.uploadedAt ? formatDateOnly(uploadedDay(invoice.uploadedAt)) : '—'}</dd></div>
          <div><dt>Pieces</dt><dd>{invoice.units}</dd></div>
          <div><dt>Total</dt><dd>{money(invoice.total)}</dd></div>
        </dl>
        <div className="table-wrap">
          <table className="dense cards">
            <thead>
              <tr>
                <th>Challan ID</th>
                <th>Date</th>
                <th>Order type</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {challans.map((challan) => (
                <tr key={challan.id}>
                  <td data-label="Challan ID"><strong>{challan.number}</strong></td>
                  <td data-label="Date">{formatDateOnly(challan.challanDate)}</td>
                  <td data-label="Order type">{orderType(challan.model)}</td>
                  <td data-label="">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void downloadFile(`/df/challans/${challan.id}/pdf`, `Challan-${challan.number}.pdf`).catch((err) => setError(message(err, 'Could not download the challan')))}
                    >
                      Download challan
                    </button>
                  </td>
                </tr>
              ))}
              {!challans.length && <tr><td colSpan={4} className="muted">No challans are linked to this invoice.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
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
          <h1>Return</h1>
          <p>Damaged items go from the Cocoblue warehouse to the AFK warehouse and then to the vendor. Their amount is deducted from the next payment.</p>
        </div>
        {canRecord && <button type="button" className="btn" onClick={() => setRecording(true)}>Record damaged return</button>}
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
                <th>Where it is</th>
                <th>Deduction</th>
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
                  <td data-label="Where it is">{RETURN_STATUS[row.status]}</td>
                  <td data-label="Deduction">
                    Deduct {money(row.deduction)}<div className="muted">{row.settledAt ? 'Deducted' : 'Deducted from next payment'}</div>
                  </td>
                  {canRecord && (
                    <td data-label="">
                      {row.status !== 'RETURNED_TO_VENDOR' && (
                        <button type="button" className="btn btn-sm" disabled={sending === row.id} onClick={() => void sendToVendor(row)}>
                          {sending === row.id ? 'Saving…' : 'Sent to vendor'}
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
              {!data.returns.length && <tr><td colSpan={9} className="muted">No damaged returns recorded.</td></tr>}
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
        body: { vendorId, returnDate: date, orderId: orderId.trim() || undefined, masterSku, qty: Number(qty), note: note.trim() || undefined },
      });
      onCreated(result.number);
    } catch (err) {
      setError(message(err, 'Could not record the return'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Record damaged return" onClose={onClose}>
      <p className="muted df-modal-note">The damaged item goes from the Cocoblue warehouse to the AFK warehouse, then to the vendor.</p>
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

const PAY_STATUS: Record<PayableInvoice['status'], string> = { UNPAID: 'Unpaid', PARTLY_PAID: 'Partly paid', PAID: 'Paid' };
const VENDOR_PAY_STATUS: Record<PayableInvoice['status'], string> = { UNPAID: 'Not received', PARTLY_PAID: 'Part received', PAID: 'Received' };
const PAY_TABS = [['OPEN', 'Outstanding'], ['PAID', 'Paid'], ['ALL', 'All invoices']] as const;
const VENDOR_PAY_TABS = [['OPEN', 'Outstanding'], ['PAID', 'Received'], ['ALL', 'All invoices']] as const;

export function DfPayments() {
  const { user } = useAuth();
  const vendor = user?.role === 'VENDOR';
  const canPay = user?.role === 'ACCOUNTS';
  const [staffTab, setStaffTab] = useState<'invoices' | 'vendors'>('invoices');
  const [vendorId, setVendorId] = useState('');
  const [selectedVendorId, setSelectedVendorId] = useState('');
  const [vendorOptions, setVendorOptions] = useState<VendorRef[]>([]);
  const loadVendorId = vendor || staffTab === 'vendors' ? '' : vendorId;
  const { data, error, load } = useLoader<{ rows: PaymentRow[]; invoices: PayableInvoice[]; payments: Payment[] }>(`/df/payments${queryFor(loadVendorId)}`);
  const [tab, setTab] = useState<(typeof PAY_TABS)[number][0]>('OPEN');
  const [paying, setPaying] = useState<PayableInvoice | null>(null);
  const [notice, setNotice] = useState('');
  const [q, setQ] = useState('');

  useEffect(() => {
    if (vendor) return;
    api<{ vendors: VendorRef[] }>('/df/vendors').then((result) => setVendorOptions(result.vendors)).catch(() => {});
  }, [vendor]);

  const selectedVendor = vendorOptions.find((item) => item.id === selectedVendorId) ?? data?.rows.find((row) => row.vendor.id === selectedVendorId)?.vendor ?? null;
  const vendorRow = data?.rows.find((row) => row.vendor.id === selectedVendorId) ?? (selectedVendor ? { vendor: selectedVendor, invoiced: 0, paid: 0, deducted: 0, outstanding: 0, toDeduct: 0, notInvoiced: 0 } : null);
  const needle = q.trim().toLowerCase();
  const vendorPayments = (data?.payments ?? []).filter((payment) => payment.vendor.id === selectedVendorId && (!needle || [payment.utr, payment.invoiceTraceNumber ?? '', payment.note ?? ''].some((value) => value.toLowerCase().includes(needle))));
  const vendorInvoices = (data?.invoices ?? []).filter((invoice) => invoice.vendor.id === selectedVendorId && (!needle || [invoice.traceNumber, ...invoice.challanNumbers].some((value) => value.toLowerCase().includes(needle))));

  const rows = data?.rows ?? [];
  const total = (key: Exclude<keyof PaymentRow, 'vendor'>) => rows.reduce((sum, row) => sum + row[key], 0);
  const inTab = (invoice: PayableInvoice, value: string) => value === 'ALL' || (invoice.status === 'PAID') === (value === 'PAID');
  const shown = (data?.invoices ?? []).filter((invoice) => inTab(invoice, tab));
  const toDeductOf = (id: string) => (data?.rows ?? []).find((row) => row.vendor.id === id)?.toDeduct ?? 0;
  const tracking = !vendor && staffTab === 'vendors';

  return (
    <>
      <header className="page-head tone-teal">
        <h1>DF payments</h1>
        <p>{vendor
          ? 'What you have received from AFK, and what is still outstanding, invoice by invoice.'
          : tracking
            ? 'Select a vendor to see every payment made to that vendor till now, with the UTR.'
            : canPay
              ? 'Pay vendors invoice by invoice. Damaged returns are deducted from the next payment.'
              : 'Vendor invoices, outstanding balances, and payments recorded till now.'}</p>
      </header>
      {error && <div className="alert" style={{ marginBottom: 16 }}>{error}</div>}
      {notice && <div className="alert alert-ok" style={{ marginBottom: 16 }}>{notice}</div>}

      {!vendor && (
        <div className="tabs" role="tablist" aria-label="Finance view" style={{ marginBottom: 18 }}>
          <button type="button" role="tab" aria-selected={staffTab === 'invoices'} className={staffTab === 'invoices' ? 'tab active' : 'tab'} onClick={() => { setStaffTab('invoices'); setQ(''); }}>
            Invoices
          </button>
          <button type="button" role="tab" aria-selected={staffTab === 'vendors'} className={staffTab === 'vendors' ? 'tab active' : 'tab'} onClick={() => { setStaffTab('vendors'); setQ(''); }}>
            Vendors
          </button>
        </div>
      )}

      {tracking ? (
        <div className="pay-vendor-pick">
          <label htmlFor="df-finance-vendor">Vendor</label>
          <select
            id="df-finance-vendor"
            className="input"
            value={selectedVendorId}
            onChange={(e) => { setSelectedVendorId(e.target.value); setQ(''); }}
          >
            <option value="">Select vendor</option>
            {vendorOptions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </div>
      ) : (
        <div className="df-toolbar"><VendorFilter value={vendorId} onChange={setVendorId} /></div>
      )}

      {!data ? <TableLoading label="Loading payments…" /> : tracking ? (
        !selectedVendorId || !vendorRow ? (
          <div className="card table-wrap"><table className="dense cards"><tbody><tr><td className="muted">Select a vendor to see payments made till now.</td></tr></tbody></table></div>
        ) : (
          <>
            <div className="stats df-stats">
              <div className="stat stat-blue"><span className="stat-label">Invoiced</span><span className="stat-value">{money(vendorRow.invoiced)}</span></div>
              <div className="stat stat-green"><span className="stat-label">Paid</span><span className="stat-value">{money(vendorRow.paid)}</span></div>
              <div className="stat stat-amber"><span className="stat-label">Outstanding</span><span className="stat-value">{money(vendorRow.outstanding)}</span></div>
              <div className="stat stat-violet"><span className="stat-label">Not invoiced yet</span><span className="stat-value">{money(vendorRow.notInvoiced)}</span></div>
            </div>
            {vendorRow.toDeduct > 0 && <p className="muted">Damaged returns of {money(vendorRow.toDeduct)} will be deducted from the next payment.</p>}
            <div className="list-toolbar">
              <span className="muted">{vendorRow.vendor.name} · {vendorPayments.length} {vendorPayments.length === 1 ? 'payment' : 'payments'} · paid {money(vendorRow.paid)}</span>
              <input className="input search-box" type="search" aria-label="Search vendor payments" placeholder="Search invoice, UTR or note" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <h2 className="df-section-title">Payment history</h2>
            <div className="card table-wrap" style={{ marginBottom: 18 }}>
              <table className="dense cards">
                <thead><tr><th>Date</th><th>Invoice ID</th><th>Amount paid</th><th>Damaged deduction</th><th>UTR</th><th>Note</th></tr></thead>
                <tbody>
                  {vendorPayments.map((payment) => (
                    <tr key={payment.id}>
                      <td data-label="Date">{formatDateTime(payment.paidAt)}</td>
                      <td data-label="Invoice ID">{payment.invoiceTraceNumber ?? '—'}</td>
                      <td data-label="Amount paid">{money(payment.amount)}</td>
                      <td data-label="Damaged deduction">{money(payment.deduction)}</td>
                      <td data-label="UTR">{payment.utr}</td>
                      <td data-label="Note">{payment.note ?? '—'}</td>
                    </tr>
                  ))}
                  {!vendorPayments.length && <tr><td colSpan={6} className="muted">{needle ? 'No payments match your search.' : 'No payment has been recorded for this vendor yet.'}</td></tr>}
                  {vendorPayments.length > 0 && (
                    <tr>
                      <td colSpan={2}><strong>Paid till now</strong></td>
                      <td data-label="Amount paid"><strong>{money(needle ? vendorPayments.reduce((sum, payment) => sum + payment.amount, 0) : vendorRow.paid)}</strong></td>
                      <td colSpan={3} />
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <h2 className="df-section-title">Invoices</h2>
            <div className="card table-wrap">
              <table className="dense cards">
                <thead>
                  <tr>
                    <th>Invoice ID</th>
                    <th>Uploaded</th>
                    <th>Invoice total</th>
                    <th>Paid</th>
                    <th>Deducted</th>
                    <th>Balance</th>
                    <th>Status</th>
                    {canPay && <th />}
                  </tr>
                </thead>
                <tbody>
                  {vendorInvoices.map((invoice) => (
                    <tr key={invoice.traceNumber}>
                      <td data-label="Invoice ID"><strong>{invoice.traceNumber}</strong><div className="muted">{invoice.challanNumbers.join(', ')} · {invoice.models.map(orderType).join(', ')}</div></td>
                      <td data-label="Uploaded">{formatDateOnly(invoice.uploadedAt.slice(0, 10))}</td>
                      <td data-label="Invoice total">{money(invoice.total)}</td>
                      <td data-label="Paid">{money(invoice.paid)}</td>
                      <td data-label="Deducted">{money(invoice.deducted)}</td>
                      <td data-label="Balance"><strong>{money(invoice.balance)}</strong></td>
                      <td data-label="Status">{PAY_STATUS[invoice.status]}</td>
                      {canPay && <td data-label="">
                        {invoice.status !== 'PAID' && <button type="button" className="btn btn-sm" onClick={() => { setNotice(''); setPaying(invoice); }}>Record payment</button>}
                      </td>}
                    </tr>
                  ))}
                  {!vendorInvoices.length && <tr><td colSpan={canPay ? 8 : 7} className="muted">{needle ? 'No invoices match your search.' : 'No invoices uploaded for this vendor yet.'}</td></tr>}
                </tbody>
              </table>
            </div>
          </>
        )
      ) : (
        <>
          <div className="stats df-stats">
            <div className="stat stat-amber"><span className="stat-label">Outstanding</span><span className="stat-value">{money(total('outstanding'))}</span></div>
            <div className="stat stat-green"><span className="stat-label">{vendor ? 'Received' : 'Paid'}</span><span className="stat-value">{money(total('paid'))}</span></div>
            <div className="stat stat-blue"><span className="stat-label">Invoiced</span><span className="stat-value">{money(total('invoiced'))}</span></div>
            <div className="stat stat-violet"><span className="stat-label">Not invoiced yet</span><span className="stat-value">{money(total('notInvoiced'))}</span></div>
          </div>
          {total('toDeduct') > 0 && <p className="muted">Damaged returns of {money(total('toDeduct'))} will be deducted from the next payment.</p>}

          {!vendor && rows.length > 0 && (
            <>
              <h2 className="df-section-title">By vendor</h2>
              <div className="card table-wrap" style={{ marginBottom: 18 }}>
                <table className="dense cards">
                  <thead><tr><th>Vendor</th><th>Invoiced</th><th>Paid</th><th>Deducted</th><th>Outstanding</th><th>Return to deduct</th><th>Not invoiced yet</th></tr></thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.vendor.id}>
                        <td data-label="Vendor">{row.vendor.name}</td>
                        <td data-label="Invoiced">{money(row.invoiced)}</td>
                        <td data-label="Paid">{money(row.paid)}</td>
                        <td data-label="Deducted">{money(row.deducted)}</td>
                        <td data-label="Outstanding"><strong>{money(row.outstanding)}</strong></td>
                        <td data-label="Return to deduct">{money(row.toDeduct)}</td>
                        <td data-label="Not invoiced yet">{money(row.notInvoiced)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <div className="tabs" role="tablist" aria-label="Invoices by payment">
            {(vendor ? VENDOR_PAY_TABS : PAY_TABS).map(([value, label]) => (
              <button key={value} type="button" role="tab" aria-selected={tab === value} aria-controls="df-invoices-by-payment" className={tab === value ? 'tab active' : 'tab'} onClick={() => setTab(value)}>
                {label} ({data.invoices.filter((invoice) => inTab(invoice, value)).length})
              </button>
            ))}
          </div>
          <div className="card table-wrap" id="df-invoices-by-payment" style={{ marginBottom: 18 }}>
            <table className="dense cards">
              <thead>
                <tr>
                  <th>Invoice ID</th>
                  {!vendor && <th>Vendor</th>}
                  <th>Uploaded</th>
                  <th>Invoice total</th>
                  <th>{vendor ? 'Received' : 'Paid'}</th>
                  <th>Deducted</th>
                  <th>Balance</th>
                  <th>Status</th>
                  {canPay && <th />}
                </tr>
              </thead>
              <tbody>
                {shown.map((invoice) => (
                  <tr key={invoice.traceNumber}>
                    <td data-label="Invoice ID"><strong>{invoice.traceNumber}</strong><div className="muted">{invoice.challanNumbers.join(', ')} · {invoice.models.map(orderType).join(', ')}</div></td>
                    {!vendor && <td data-label="Vendor">{invoice.vendor.name}</td>}
                    <td data-label="Uploaded">{formatDateOnly(invoice.uploadedAt.slice(0, 10))}
                      {invoice.status !== 'PAID' && <div className="muted">{invoice.ageDays === 0 ? 'Today' : `${invoice.ageDays} ${invoice.ageDays === 1 ? 'day' : 'days'} ago`}</div>}
                    </td>
                    <td data-label="Invoice total">{money(invoice.total)}</td>
                    <td data-label={vendor ? 'Received' : 'Paid'}>{money(invoice.paid)}</td>
                    <td data-label="Deducted">{money(invoice.deducted)}</td>
                    <td data-label="Balance"><strong>{money(invoice.balance)}</strong></td>
                    <td data-label="Status">{(vendor ? VENDOR_PAY_STATUS : PAY_STATUS)[invoice.status]}</td>
                    {canPay && <td data-label="">
                      {invoice.status !== 'PAID' && <button type="button" className="btn btn-sm" onClick={() => { setNotice(''); setPaying(invoice); }}>Record payment</button>}
                    </td>}
                  </tr>
                ))}
                {!shown.length && <tr><td colSpan={(vendor ? 7 : 8) + (canPay ? 1 : 0)} className="muted">{tab === 'PAID' ? (vendor ? 'No invoice is fully received yet.' : 'No invoice is fully paid yet.') : tab === 'OPEN' ? 'Nothing is outstanding.' : 'No invoices uploaded yet.'}</td></tr>}
              </tbody>
            </table>
          </div>

          <h2 className="df-section-title">Payment history</h2>
          <div className="card table-wrap">
            <table className="dense cards">
              <thead><tr><th>Date</th>{!vendor && <th>Vendor</th>}<th>Invoice ID</th><th>{vendor ? 'Amount received' : 'Amount paid'}</th><th>Damaged deduction</th><th>UTR</th><th>Note</th></tr></thead>
              <tbody>
                {data.payments.map((payment) => (
                  <tr key={payment.id}>
                    <td data-label="Date">{formatDateTime(payment.paidAt)}</td>
                    {!vendor && <td data-label="Vendor">{payment.vendor.name}</td>}
                    <td data-label="Invoice ID">{payment.invoiceTraceNumber ?? '—'}</td>
                    <td data-label={vendor ? 'Amount received' : 'Amount paid'}>{money(payment.amount)}</td>
                    <td data-label="Damaged deduction">{money(payment.deduction)}</td>
                    <td data-label="UTR">{payment.utr}</td>
                    <td data-label="Note">{payment.note ?? '—'}</td>
                  </tr>
                ))}
                {!data.payments.length && <tr><td colSpan={vendor ? 6 : 7} className="muted">No payments recorded.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
      {paying && (
        <RecordPayment
          invoice={paying}
          toDeduct={toDeductOf(paying.vendor.id)}
          onClose={() => setPaying(null)}
          onSaved={(balance) => {
            setNotice(balance > 0
              ? `Payment on ${paying.traceNumber} is recorded. ${money(balance)} is still outstanding.`
              : `Invoice ${paying.traceNumber} is fully paid.`);
            setPaying(null);
            void load();
          }}
        />
      )}
    </>
  );
}

function RecordPayment({ invoice, toDeduct, onClose, onSaved }: { invoice: PayableInvoice; toDeduct: number; onClose: () => void; onSaved: (balance: number) => void }) {
  const deduction = Math.min(toDeduct, invoice.balance);
  const payable = Math.round((invoice.balance - deduction) * 100) / 100;
  const [amount, setAmount] = useState(String(payable));
  const [utr, setUtr] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const value = Number(amount);
    if (payable > 0 && !(value > 0)) {
      setError('Enter the amount paid.');
      return;
    }
    if (value > payable) {
      setError(`The most that can be paid on this invoice is ${money(payable)}.`);
      return;
    }
    if (value > 0 && !utr.trim()) {
      setError('Enter the UTR.');
      return;
    }
    setBusy(true);
    try {
      const result = await api<{ balance: number }>('/df/payments', { method: 'POST', body: { invoiceTraceNumber: invoice.traceNumber, amount: value, utr: utr.trim() || undefined, note: note.trim() || undefined } });
      onSaved(result.balance);
    } catch (err) {
      setError(message(err, 'Could not record the payment'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Pay invoice ${invoice.traceNumber}`} onClose={onClose}>
      <p className="muted df-modal-note">
        {invoice.vendor.name} · balance {money(invoice.balance)}.
        {deduction > 0 && ` Damaged return deduction ${money(deduction)}, so pay ${money(payable)}.`}
        {' '}You can pay part of it now and the rest later.
      </p>
      {error && <div className="alert" style={{ marginBottom: 12 }}>{error}</div>}
      <div className="df-form-grid">
        <label>Amount paid<input className="input" type="number" min={0} max={payable} step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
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
