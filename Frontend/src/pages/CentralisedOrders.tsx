import { useEffect, useRef, useState } from 'react';
import { api, downloadFile, uploadFile } from '../lib/api';
import { useAuth } from '../auth/AuthContext';
import { useLive } from '../lib/live';
import { formatDateOnly, formatDateTime } from '../lib/dates';
import { TableLoading } from '../components/TableFeedback';
import '../styles/df.css';

const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const message = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

interface Challan {
  id: string;
  /** Null until the warehouse has accepted and the vendor has uploaded the seal: there is no challan before that. */
  number: string | null;
  challanDate: string;
  stage: 'AWAITING' | 'RECEIVED' | 'SHIPPED';
  needsSeal: boolean;
  sealFileName: string | null;
  signatureFileName: string | null;
  invoiceTraceNumber: string | null;
  uploadedInvoiceFileName: string | null;
  vendor: { id: string; name: string };
  pieces: number;
  short: number;
  lines: { id: string; sku: string; asin: string | null; qty: number; receivedQty: number | null }[];
}

interface Assignment {
  id: string;
  sku: string;
  asin: string | null;
  qty: number;
  rate: number | null;
  status: 'UNASSIGNED' | 'PENDING' | 'ACCEPTED';
  note: string | null;
  /** Pieces the warehouse did not accept, asked from the same vendor again. */
  resend: boolean;
  vendor: string | null;
  challanNumber: string | null;
  options: { vendorId: string; name: string; rate: number; inventory: number; tatDays: number | null }[];
}

interface Upload {
  id: string;
  fileName: string;
  createdAt: string;
  orders: number | null;
  pieces: number;
  assignments: Assignment[];
  challans: Challan[];
}

interface ReceivingChallan extends Challan {
  orders: { id: string; orderId: string; sku: string; qty: number; trackingId: string | null }[];
}

const STAGES = { AWAITING: 'Waiting for the AFK warehouse to accept', RECEIVED: 'Accepted, to be shipped', SHIPPED: 'Shipped' };
const stageText = (challan: Challan) => (challan.stage === 'RECEIVED' && challan.short === challan.pieces ? 'Nothing accepted' : STAGES[challan.stage]);
const staffText = (challan: Challan) => `${stageText(challan)}${challan.needsSeal ? ' · waiting for the vendor’s seal or signature' : ''}`;

function useData<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api<T>(path)
    .then((result) => setData(result))
    .catch((err) => setError(message(err, 'Could not load Centralised orders')));
  useEffect(() => { void load(); }, [path]);
  useLive(load);
  /** Runs one action, shows its result, and reloads. */
  const run = async (action: () => Promise<string>) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      setNotice(await action());
    } catch (err) {
      setError(message(err, 'Something went wrong'));
    } finally {
      await load();
      setBusy(false);
    }
  };
  return { data, error, notice, busy, run };
}

function FileButton({ label, accept, disabled, onFile }: { label: string; accept: string; disabled?: boolean; onFile: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept={accept}
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) onFile(file);
        }}
      />
      <button type="button" className="btn btn-sm" disabled={disabled} onClick={() => input.current?.click()}>{label}</button>
    </>
  );
}

const IMAGES = '.png,.jpg,.jpeg,image/png,image/jpeg';

type Run = (action: () => Promise<string>) => Promise<void>;

/** The vendor's items on one upload. Accept takes the asked quantity for every waiting item. */
function VendorItems({ upload, busy, run }: { upload: Upload; busy: boolean; run: Run }) {
  const pending = upload.assignments.filter((item) => item.status === 'PENDING');

  const accept = () => run(async () => {
    const items = pending.map((item) => ({ id: item.id, qty: item.qty }));
    const result = await api<{ accepted: number; passedOn: number }>(`/df-central/uploads/${upload.id}/respond`, { body: { items } });
    return result.accepted
      ? `You accepted ${result.accepted} pieces. They are sent to the AFK warehouse to be checked.`
      : '';
  });

  return (
    <>
      <table className="dense cards df-lines">
        <thead><tr><th>SKU</th><th>ASIN</th><th>Asked</th><th>Wh TP</th></tr></thead>
        <tbody>
          {upload.assignments.map((item) => (
            <tr key={item.id}>
              <td data-label="SKU"><strong>{item.sku}</strong>{item.resend && <div className="df-inline-error">{item.note}</div>}</td>
              <td data-label="ASIN">{item.asin ?? '—'}</td>
              <td data-label="Asked">{item.qty}</td>
              <td data-label="Wh TP">{item.rate === null ? '—' : rupees.format(item.rate)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {pending.length > 0 && (
        <div className="df-central-step">
          <span>Accept the asked quantity and send the goods to the AFK warehouse.</span>
          <button type="button" className="btn" disabled={busy} onClick={() => void accept()}>Accept</button>
        </div>
      )}
    </>
  );
}

/** What AFK sees for one upload: who got each SKU, and anything that still needs a vendor. */
function StaffItems({ upload, busy, run, canAssign }: { upload: Upload; busy: boolean; run: Run; canAssign: boolean }) {
  const unassigned = upload.assignments.some((item) => item.status === 'UNASSIGNED');
  return (
    <>
      <table className="dense cards df-lines">
        <thead><tr><th>SKU</th><th>Pieces</th><th>Vendor</th><th>Wh TP</th><th>Status</th></tr></thead>
        <tbody>
          {upload.assignments.map((item) => (
            <tr key={item.id}>
              <td data-label="SKU"><strong>{item.sku}</strong>{item.asin && <div className="muted">{item.asin}</div>}{item.resend && <div className="df-inline-error">{item.note}</div>}</td>
              <td data-label="Pieces">{item.qty}</td>
              <td data-label="Vendor">
                {item.status === 'UNASSIGNED' && canAssign && item.options.length ? (
                  <select
                    className="input df-assign"
                    aria-label={`Choose a vendor for ${item.sku}`}
                    value=""
                    disabled={busy}
                    onChange={(event) => {
                      const vendorId = event.target.value;
                      void run(async () => {
                        await api(`/df-central/assignments/${item.id}/assign`, { body: { vendorId } });
                        return `${item.sku} is sent to the vendor for acceptance.`;
                      });
                    }}
                  >
                    <option value="" disabled>Choose vendor</option>
                    {item.options.map((option) => (
                      <option key={option.vendorId} value={option.vendorId}>
                        {option.name} · {rupees.format(option.rate)} · stock {option.inventory} · TAT {option.tatDays ?? '—'}
                      </option>
                    ))}
                  </select>
                ) : item.vendor ?? '—'}
              </td>
              <td data-label="Wh TP">{item.rate === null ? '—' : rupees.format(item.rate)}</td>
              <td data-label="Status">
                {item.status === 'UNASSIGNED' ? <span className="df-inline-error">{item.note}</span>
                  : item.status === 'PENDING' ? 'Waiting for vendor'
                    : item.challanNumber ? `Challan ${item.challanNumber}` : 'Accepted, no challan yet'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {unassigned && canAssign && (
        <div className="df-central-step">
          <span>Corrected the item or its price? Run the vendor selection again.</span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() => void run(async () => {
              const result = await api<{ assigned: number }>(`/df-central/uploads/${upload.id}/assign-again`, { method: 'POST' });
              return result.assigned ? `${result.assigned} pieces are now sent to vendors.` : 'No more pieces could be assigned.';
            })}
          >
            Assign again
          </button>
        </div>
      )}
    </>
  );
}

function ChallanRow({ challan, busy, run, vendor }: { challan: Challan; busy: boolean; run: Run; vendor: boolean }) {
  return (
    <div className="df-central-challan">
      <div>
        <strong>{challan.number ? `Challan ${challan.number}` : 'Accepted quantity'}</strong>
        <div className="muted">
          {vendor ? '' : `${challan.vendor.name} · `}{formatDateOnly(challan.challanDate)} · {challan.short > 0 ? `${challan.pieces - challan.short} of ${challan.pieces} pcs accepted` : `${challan.pieces} pcs`} · {vendor ? (challan.needsSeal ? 'Accepted by the warehouse. Upload your seal or signature to get the challan' : stageText(challan)) : staffText(challan)}
          {challan.short > 0 && <span className="df-inline-error"> · {challan.short} short</span>}
        </div>
        {challan.number && (
          <div className="muted">
            {challan.invoiceTraceNumber
              ? `Invoice ID ${challan.invoiceTraceNumber}`
              : 'Invoice not uploaded'}
          </div>
        )}
      </div>
      <div className="df-file-actions">
        {challan.uploadedInvoiceFileName && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void run(async () => {
              await downloadFile(`/df/self-shipped/challans/${challan.id}/invoice`, challan.uploadedInvoiceFileName!);
              return '';
            })}
          >
            Download invoice
          </button>
        )}
        {vendor && challan.needsSeal && (
          <FileButton
            label="Upload seal / signature"
            accept={IMAGES}
            disabled={busy}
            onFile={(file) => void run(async () => {
              await uploadFile(`/df/self-shipped/challans/${challan.id}/seal`, file);
              return 'Your challan is created. You can download it now.';
            })}
          />
        )}
        {challan.number && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void run(async () => {
              await downloadFile(`/df/challans/${challan.id}/pdf`, `Challan-${challan.number}.pdf`);
              return '';
            })}
          >
            Download challan
          </button>
        )}
        {vendor && challan.number && (
          <FileButton
            label="Replace seal / signature"
            accept={IMAGES}
            disabled={busy}
            onFile={(file) => void run(async () => {
              await uploadFile(`/df/self-shipped/challans/${challan.id}/seal`, file);
              return 'The seal / signature is updated.';
            })}
          />
        )}
      </div>
    </div>
  );
}

/** One uploaded file. The product details stay closed until clicked; the challan and its buttons are always shown. */
function UploadCard({ upload, challans, invoiced, busy, run, vendor, canAssign }: { upload: Upload; challans: Challan[]; invoiced: boolean; busy: boolean; run: Run; vendor: boolean; canAssign: boolean }) {
  const [open, setOpen] = useState(false);
  const toAccept = !invoiced && vendor && upload.assignments.some((item) => item.status === 'PENDING');
  const needsVendor = !invoiced && !vendor && upload.assignments.some((item) => item.status === 'UNASSIGNED');
  const products = new Set(upload.assignments.map((item) => item.sku)).size;
  return (
    <section className="card df-central-card">
      <div className="df-central-head">
        <h2>
          <button type="button" className="df-expand" aria-expanded={open} onClick={() => setOpen(!open)}>
            <span aria-hidden="true">{open ? '▾' : '▸'}</span> {upload.fileName}
          </button>
        </h2>
        <span className="muted">
          {formatDateTime(upload.createdAt)} · {upload.orders === null ? '' : `${upload.orders} orders · `}{products} {products === 1 ? 'product' : 'products'} · {upload.pieces} pieces
          {needsVendor && <span className="df-inline-error"> · needs a vendor</span>}
        </span>
      </div>
      {toAccept && !open && (
        <div className="df-central-step">
          <span>{upload.assignments.some((item) => item.status === 'PENDING' && item.resend)
            ? 'The warehouse did not accept some pieces. Please send them again.'
            : 'Waiting for you to accept.'}</span>
          <button type="button" className="btn btn-sm" onClick={() => setOpen(true)}>View and accept</button>
        </div>
      )}
      {/* kept in the page while closed */}
      <div className="df-central-details" hidden={!open}>
        {vendor
          ? <VendorItems upload={upload} busy={busy} run={run} />
          : <StaffItems upload={upload} busy={busy} run={run} canAssign={canAssign} />}
      </div>
      {challans.map((challan) => <ChallanRow key={challan.id} challan={challan} busy={busy} run={run} vendor={vendor} />)}
    </section>
  );
}

const hasInvoice = (challan: Challan) => Boolean(challan.invoiceTraceNumber);

/** The files and challans that belong on one tab. A file with nothing invoiced stays on the open tab. */
function onTab(uploads: Upload[], invoiced: boolean) {
  return uploads.flatMap((upload) => {
    const challans = upload.challans.filter((challan) => hasInvoice(challan) === invoiced);
    const waiting = !invoiced && upload.assignments.some((item) => item.status !== 'ACCEPTED');
    const untouched = !invoiced && upload.challans.length === 0;
    return challans.length || waiting || untouched ? [{ upload, challans }] : [];
  });
}

export function CentralisedOrders() {
  const { user } = useAuth();
  const vendor = user?.role === 'VENDOR';
  const canUpload = user?.role === 'ADMIN' || user?.role === 'PURCHASE';
  const [tab, setTab] = useState<'OPEN' | 'INVOICED'>('OPEN');
  const { data, error, notice, busy, run } = useData<{ uploads: Upload[] }>('/df-central/uploads');

  const upload = (file: File) => run(async () => {
    const result = await uploadFile<{ orders: number; pieces: number; unassigned: number; duplicates: number; skipped: number }>('/df-central/uploads', file);
    return [
      `${result.orders} orders (${result.pieces} pieces) are sorted by vendor.`,
      result.unassigned ? `${result.unassigned} pieces still need a vendor.` : '',
      result.duplicates ? `${result.duplicates} rows were already uploaded and are skipped.` : '',
      result.skipped ? `${result.skipped} rows were missing an order ID, item or quantity.` : '',
    ].filter(Boolean).join(' ');
  });

  return (
    <>
      <header className="page-head tone-teal df-head">
        <div>
          <h1>Centralised Orders</h1>
          <p>{vendor
            ? 'Accept the order and send the goods. After the AFK warehouse accepts it, upload your seal or signature. You can then download the challan and invoice it on the Invoices page.'
            : 'Upload the order file. Each SKU goes to the vendor with the best profit, then TAT, then stock. The vendor accepts it, the warehouse checks and accepts it, then labels and ships. The challan is created when the vendor uploads the seal or signature.'}</p>
        </div>
        {canUpload && <FileButton label={busy ? 'Please wait…' : 'Upload Excel file'} accept=".xlsx" disabled={busy} onFile={(file) => void upload(file)} />}
      </header>

      {error && <div className="alert" style={{ marginBottom: 16 }}>{error}</div>}
      {notice && <div className="alert alert-ok" style={{ marginBottom: 16 }}>{notice}</div>}

      <div className="tabs" role="tablist" aria-label="Challans by invoice">
        {([['OPEN', 'New challans'], ['INVOICED', 'Invoiced']] as const).map(([value, label]) => (
          <button key={value} type="button" role="tab" aria-selected={tab === value} className={tab === value ? 'tab active' : 'tab'} onClick={() => setTab(value)}>
            {label}{data ? ` (${data.uploads.flatMap((item) => item.challans).filter((challan) => hasInvoice(challan) === (value === 'INVOICED')).length})` : ''}
          </button>
        ))}
      </div>

      {!data ? <TableLoading label="Loading Centralised orders…" /> : onTab(data.uploads, tab === 'INVOICED').length === 0 ? (
        <div className="card empty-list">{tab === 'INVOICED' ? 'No challan is invoiced yet.' : data.uploads.length ? 'No new challans.' : vendor ? 'No Centralised orders for you yet.' : 'No orders uploaded yet.'}</div>
      ) : onTab(data.uploads, tab === 'INVOICED').map(({ upload: item, challans }) => (
        <UploadCard key={item.id} upload={item} challans={challans} invoiced={tab === 'INVOICED'} busy={busy} run={run} vendor={vendor} canAssign={canUpload} />
      ))}
    </>
  );
}

function ReceivingCard({ challan, busy, run, canReceive, canDownload }: { challan: ReceivingChallan; busy: boolean; run: Run; canReceive: boolean; canDownload: boolean }) {
  const [counts, setCounts] = useState<Record<string, string>>({});
  const awaiting = challan.stage === 'AWAITING';
  const counting = awaiting && canReceive;
  const [open, setOpen] = useState(false);

  const receive = () => run(async () => {
    const lines = challan.lines.map((line) => ({ id: line.id, value: (counts[line.id] ?? '').trim() }));
    if (lines.some((line) => line.value === '' || !Number.isInteger(Number(line.value)))) {
      throw new Error(`Count every SKU from ${challan.vendor.name} and enter the quantity. Enter 0 if none arrived.`);
    }
    const result = await api<{ number: string | null; needsSeal: boolean; short: number }>(`/df-central/challans/${challan.id}/receive`, {
      body: { lines: lines.map((line) => ({ id: line.id, receivedQty: Number(line.value) })) },
    });
    const again = result.short ? ` The vendor is asked to send the ${result.short} short ${result.short === 1 ? 'piece' : 'pieces'} again.` : '';
    if (result.needsSeal) return `Quantity accepted. The challan is created when the vendor uploads the seal or signature.${again}`;
    if (!result.number) return `Nothing was accepted, so no challan is created.${again}`;
    return `Challan ${result.number} is created.${again}`;
  });

  return (
    <section className="card df-central-card">
      <div className="df-central-head">
        <h2>
          <button type="button" className="df-expand" aria-expanded={open} onClick={() => setOpen(!open)}>
            <span aria-hidden="true">{open ? '▾' : '▸'}</span> {challan.number ? `Challan ${challan.number} · ` : ''}{challan.vendor.name}
          </button>
        </h2>
        <span className="muted">
          {formatDateOnly(challan.challanDate)} · {challan.pieces} pieces · {staffText(challan)}
          {challan.short > 0 && <span className="df-inline-error"> · {challan.short} short</span>}
        </span>
      </div>
      {awaiting && !open && (
        <div className="df-central-step">
          <span>{canReceive ? 'Waiting to be counted.' : 'Waiting for the warehouse to count and accept.'}</span>
          {canReceive && <button type="button" className="btn btn-sm" onClick={() => setOpen(true)}>Count and accept</button>}
        </div>
      )}
      {/* kept in the page while closed, so typed counts are not lost */}
      <div className="df-central-details" hidden={!open}>
        <table className="dense cards df-lines">
          <thead><tr><th>SKU</th><th>ASIN</th><th>Vendor quantity</th><th>Accepted</th></tr></thead>
          <tbody>
            {challan.lines.map((line) => (
              <tr key={line.id}>
                <td data-label="SKU"><strong>{line.sku}</strong></td>
                <td data-label="ASIN">{line.asin ?? '—'}</td>
                <td data-label="Vendor quantity">{line.qty}</td>
                <td data-label="Accepted">
                  {counting ? (
                    <input
                      className="input df-qty"
                      type="number"
                      min={0}
                      max={line.qty}
                      aria-label={`Quantity accepted of ${line.sku}`}
                      value={counts[line.id] ?? ''}
                      onChange={(event) => setCounts((current) => ({ ...current, [line.id]: event.target.value }))}
                    />
                  ) : awaiting ? '—' : line.receivedQty}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <details className="df-central-labels">
          <summary>Customer orders to label ({challan.orders.length})</summary>
          <table className="dense cards df-lines">
            <thead><tr><th>Order ID</th><th>SKU</th><th>Qty</th><th>Tracking ID</th></tr></thead>
            <tbody>
              {challan.orders.map((order) => (
                <tr key={order.id}>
                  <td data-label="Order ID"><strong>{order.orderId}</strong></td>
                  <td data-label="SKU">{order.sku}</td>
                  <td data-label="Qty">{order.qty}</td>
                  <td data-label="Tracking ID">{order.trackingId ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
        {counting && (
          <div className="df-central-step">
            <span>Count the goods, then accept. This cannot be changed later.</span>
            <button type="button" className="btn" disabled={busy} onClick={() => void receive()}>Accept quantity</button>
          </div>
        )}
        {awaiting && !canReceive && (
          <p className="muted" style={{ margin: '12px 0 0' }}>Only the warehouse manager can enter the accepted quantity.</p>
        )}
      </div>
      {canDownload && challan.number && (
        <div className="df-central-step">
          <span>The vendor has created this challan.</span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() => void run(async () => {
              await downloadFile(`/df/challans/${challan.id}/pdf`, `Challan-${challan.number}.pdf`);
              return '';
            })}
          >
            Download challan
          </button>
        </div>
      )}
      {challan.stage === 'RECEIVED' && challan.pieces > challan.short && (
        <div className="df-central-step">
          <span>After the labels are on and the parcels have left:</span>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void run(async () => {
              await api(`/df-central/challans/${challan.id}/ship`, { method: 'POST' });
              return `The goods from ${challan.vendor.name} are marked shipped.`;
            })}
          >
            Mark shipped
          </button>
        </div>
      )}
    </section>
  );
}

export function CentralisedReceiving() {
  const role = useAuth().user?.role;
  const canReceive = role === 'WAREHOUSE';
  const canDownload = role === 'ADMIN';
  const { data, error, notice, busy, run } = useData<{ challans: ReceivingChallan[] }>('/df-central/receiving');
  return (
    <>
      <header className="page-head tone-teal">
        <h1>Centralised Receiving</h1>
        <p>{canReceive
          ? 'Goods coming from vendors for customer orders. Count them and accept the quantity, then label and ship.'
          : 'Goods coming from vendors for customer orders. The warehouse manager counts them and accepts the quantity.'}</p>
      </header>
      {error && <div className="alert" style={{ marginBottom: 16 }}>{error}</div>}
      {notice && <div className="alert alert-ok" style={{ marginBottom: 16 }}>{notice}</div>}
      {!data ? <TableLoading label="Loading Centralised challans…" /> : data.challans.length === 0
        ? <div className="card empty-list">No goods are on the way.</div>
        : data.challans.map((challan) => <ReceivingCard key={challan.id} challan={challan} busy={busy} run={run} canReceive={canReceive} canDownload={canDownload} />)}
    </>
  );
}
