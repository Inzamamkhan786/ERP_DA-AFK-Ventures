import { Fragment, useEffect, useRef, useState } from 'react';
import { api, downloadFile, uploadFile } from '../lib/api';
import { useAuth } from '../auth/AuthContext';
import { useLive } from '../lib/live';
import { formatDateOnly, formatDateTime } from '../lib/dates';
import { TableLoading } from '../components/TableFeedback';
import '../styles/df.css';

const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (value: number) => rupees.format(value);
const message = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

interface ChallanSummary {
  id: string;
  number: string;
  challanDate: string;
  invoiceTraceNumber: string | null;
  uploadedInvoiceFileName: string | null;
  sealFileName: string | null;
  signatureFileName: string | null;
  units: number;
  taxable: number;
  verifiedPieces: number | null;
  overpiecedPieces: number | null;
  invoiceablePieces: number | null;
}

interface AmazonUpload {
  id: string;
  fileName: string;
  sheetName: string;
  imported: number;
  duplicates: number;
  pieces: number;
  hasFile: boolean;
  createdAt: string;
}

interface AmazonLine {
  id: string;
  rowNumber: number;
  orderId: string;
  trackingId: string | null;
  sku: string | null;
  asin: string | null;
  qty: number;
  invoiceId: string | null;
}

interface Manifest {
  id: string;
  kind: 'upload' | 'challan';
  fileName: string;
  sheetName: string | null;
  createdAt: string;
  vendor: { id: string; name: string };
  orders: number | null;
  pieces: number;
  notOnChallan: number;
  challans: ChallanSummary[];
  items?: { sku: string; asin: string | null; qty: number; amount: number }[];
}

interface ManifestLine {
  id: string;
  orderDate: string | null;
  orderId: string;
  asin: string | null;
  sku: string;
  masterSku: string | null;
  qty: number;
  trackingId: string | null;
  rate: number | null;
  matched: boolean;
  verifiedQty: number;
  invoicedQty: number;
  verifyRemark: string | null;
  invoiceId: string | null;
  challan: { id: string; number: string } | null;
}

interface UploadResult {
  fileName: string;
  sheetName: string;
  imported: number;
  duplicates: number;
  skipped: number;
  otherVendor: number;
  unmatched: number;
  withoutPrice: number;
  notOnChallan: number;
  challan: { id: string; number: string } | null;
}

function challanFullyVerified(challan: ChallanSummary) {
  return challan.verifiedPieces !== null
    && challan.verifiedPieces > 0
    && challan.verifiedPieces >= challan.units
    && (challan.overpiecedPieces ?? 0) === 0;
}

function VerifiedTick({ label }: { label: string }) {
  return <span className="df-verified-tick" title="Verified" aria-label={label}>✓</span>;
}

function DownloadButton({ path, fileName, label, disabled = false, title }: { path: string; fileName: string; label: string; disabled?: boolean; title?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <>
      <button
        type="button"
        className="btn btn-sm"
        disabled={busy || disabled}
        title={title}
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

export function SelfShippedManifest() {
  const { user } = useAuth();
  const vendor = user?.role === 'VENDOR';
  const admin = user?.role === 'ADMIN';
  const fileInput = useRef<HTMLInputElement>(null);
  const amazonInput = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [data, setData] = useState<{ manifests: Manifest[] } | null>(null);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [uploading, setUploading] = useState(false);
  const feedback = useRef<HTMLDivElement>(null);
  const [vendorId, setVendorId] = useState('');
  const [vendors, setVendors] = useState<{ id: string; name: string }[]>([]);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [details, setDetails] = useState<Record<string, ManifestLine[]>>({});
  const [amazonUploads, setAmazonUploads] = useState<AmazonUpload[] | null>(null);
  const [amazonOpen, setAmazonOpen] = useState<string>('');
  const [amazonLines, setAmazonLines] = useState<Record<string, AmazonLine[]>>({});
  const [tab, setTab] = useState<'vendor' | 'amazon'>('vendor');

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(q.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [q]);

  useEffect(() => {
    if (vendor) return;
    api<{ vendors: { id: string; name: string }[] }>('/df/vendors').then((result) => setVendors(result.vendors)).catch(() => {});
  }, [vendor]);

  const load = () => {
    const params = new URLSearchParams();
    if (search) params.set('q', search);
    if (!vendor && vendorId) params.set('vendorId', vendorId);
    const manifests = api<{ manifests: Manifest[] }>(`/df/self-shipped/manifests?${params}`)
      .then((result) => { setData(result); setLoadError(''); })
      .catch((err) => setLoadError(message(err, 'Could not load the orders')));
    if (vendor) return manifests;
    const amazon = api<{ uploads: AmazonUpload[] }>('/df/self-shipped/amazon-orders')
      .then((result) => setAmazonUploads(result.uploads))
      .catch((err) => setLoadError(message(err, 'Could not load the Amazon orders files')));
    return Promise.all([manifests, amazon]);
  };

  useEffect(() => { void load(); }, [search, vendorId, vendor]);
  useLive(load);
  useEffect(() => {
    if (notice || error || loadError) feedback.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [notice, error, loadError]);

  const upload = async (file: File) => {
    setUploading(true);
    setError('');
    setNotice('');
    try {
      const result = await uploadFile<UploadResult>('/df/self-shipped/manifests/upload', file);
      const parts = [`${result.fileName} is uploaded with ${result.imported} ${result.imported === 1 ? 'order row' : 'order rows'}.`];
      if (result.challan) parts.push(`Challan ${result.challan.number} is created on the right side of this file. Upload your seal or signature there. The challan can be downloaded after the seal or signature is uploaded.`);
      else parts.push('No challan could be created because none of the orders has a linked item with a Wh TP.');
      if (result.notOnChallan) parts.push(`${result.notOnChallan} ${result.notOnChallan === 1 ? 'order is' : 'orders are'} not on the challan because the item is not linked to your vendor or has no Wh TP.`);
      if (result.duplicates) parts.push(`${result.duplicates} ${result.duplicates === 1 ? 'row was' : 'rows were'} uploaded earlier and ${result.duplicates === 1 ? 'was' : 'were'} skipped.`);
      if (result.otherVendor) parts.push(`${result.otherVendor} ${result.otherVendor === 1 ? 'row belongs' : 'rows belong'} to another vendor and ${result.otherVendor === 1 ? 'was' : 'were'} skipped.`);
      if (result.skipped) parts.push(`${result.skipped} ${result.skipped === 1 ? 'row was' : 'rows were'} missing an order ID, item, or quantity.`);
      setNotice(parts.join(' '));
      await load();
    } catch (err) {
      setError(message(err, 'Could not upload the file'));
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const uploadAmazon = async (file: File) => {
    setUploading(true);
    setError('');
    setNotice('');
    if (!/\.(xlsx|csv)$/i.test(file.name)) {
      setError(`${file.name} was not uploaded. Upload the Amazon orders file as Excel or CSV.`);
      setUploading(false);
      if (amazonInput.current) amazonInput.current.value = '';
      return;
    }
    try {
      const result = await uploadFile<{ fileName?: string; orders: number; duplicates: number; skipped: number; invoiceIdsUpdated?: number; verifiedPieces: number; overpiecedPieces: number; waitingPieces?: number }>('/df/self-shipped/amazon-orders', file);
      const uploadedName = result.fileName || file.name;
      const parts = [result.orders
        ? `${uploadedName} is uploaded. ${result.orders} Amazon ${result.orders === 1 ? 'order is' : 'orders are'} added.`
        : `${uploadedName} updated the Invoice ID on Amazon orders that were already uploaded.`];
      parts.push(`${result.verifiedPieces} challan ${result.verifiedPieces === 1 ? 'piece is' : 'pieces are'} verified.`);
      if (result.waitingPieces) parts.push(`${result.waitingPieces} ${result.waitingPieces === 1 ? 'piece is' : 'pieces are'} still waiting for an Amazon match.`);
      if (result.invoiceIdsUpdated) parts.push(`${result.invoiceIdsUpdated} Invoice ${result.invoiceIdsUpdated === 1 ? 'ID is' : 'IDs are'} saved on the matching orders.`);
      if (result.overpiecedPieces) parts.push(`${result.overpiecedPieces} ${result.overpiecedPieces === 1 ? 'piece is' : 'pieces are'} over-pieced or not matched, and ${result.overpiecedPieces === 1 ? 'stays' : 'stay'} on the challan with a remark.`);
      if (result.duplicates && result.orders) parts.push(`${result.duplicates} ${result.duplicates === 1 ? 'row was' : 'rows were'} uploaded earlier and ${result.duplicates === 1 ? 'was' : 'were'} skipped.`);
      if (result.skipped) parts.push(`${result.skipped} ${result.skipped === 1 ? 'row was' : 'rows were'} missing an order ID, item, or quantity.`);
      setNotice(parts.join(' '));
      setDetails({});
      setAmazonLines({});
      setTab('amazon');
      await load();
    } catch (err) {
      setError(`${file.name} was not uploaded. ${message(err, 'Could not upload the Amazon orders file')}`);
    } finally {
      setUploading(false);
      if (amazonInput.current) amazonInput.current.value = '';
    }
  };

  const uploadDocument = async (challan: ChallanSummary, file: File) => {
    setError('');
    setNotice('');
    try {
      await uploadFile(`/df/self-shipped/challans/${challan.id}/seal`, file);
      setNotice(`Seal / signature uploaded for challan ${challan.number}. It is printed on the challan.`);
      await load();
    } catch (err) {
      setError(message(err, 'Could not upload the seal or signature'));
    }
  };

  const toggle = async (manifest: Manifest) => {
    const next = new Set(open);
    if (next.has(manifest.id)) next.delete(manifest.id);
    else {
      next.add(manifest.id);
      if (manifest.kind === 'upload' && !details[manifest.id]) {
        try {
          const result = await api<{ lines: ManifestLine[] }>(`/df/self-shipped/manifests/${manifest.id}/lines`);
          setDetails((current) => ({ ...current, [manifest.id]: result.lines }));
        } catch (err) {
          setError(message(err, 'Could not load the orders in this file'));
        }
      }
    }
    setOpen(next);
  };

  const toggleAmazon = async (upload: AmazonUpload) => {
    if (amazonOpen === upload.id) {
      setAmazonOpen('');
      return;
    }
    setAmazonOpen(upload.id);
    if (!amazonLines[upload.id]) {
      try {
        const result = await api<{ lines: AmazonLine[] }>(`/df/self-shipped/amazon-orders/${upload.id}/lines`);
        setAmazonLines((current) => ({ ...current, [upload.id]: result.lines }));
      } catch (err) {
        setError(message(err, 'Could not load the Amazon orders in this file'));
      }
    }
  };

  const columns = vendor ? 6 : 7;

  return (
    <>
      <header className="page-head tone-teal df-head">
        <div>
          <h1>Self-Shipped Orders</h1>
          <p>{vendor
            ? 'Upload the Self-Shipped sheet as Excel or CSV. The order ID is taken from Reference Code. The challan for each file is created automatically. Upload your seal or signature on the right side of that file. You can then download the challan, with it printed on it. After Admin verifies the Amazon orders, a challan can be invoiced only when every item on it is verified. Over-pieced orders stay on the challan with a remark.'
            : 'Each row is one Excel file uploaded by a vendor. Its challan stays as created. Admin uploads the Amazon orders file, Excel or CSV. Verification matches Order ID, Tracking ID, SKU or ASIN, and Item Quantity. Over-pieced orders stay on the challan with a remark, and the vendor can invoice a challan only after every item on it is verified.'}</p>
        </div>
        {admin && (
          <>
            <input
              ref={amazonInput}
              type="file"
              accept=".xlsx,.csv,.pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv,application/pdf"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void uploadAmazon(file);
              }}
            />
            <button type="button" className="btn" disabled={uploading} onClick={() => amazonInput.current?.click()}>
              {uploading ? 'Uploading…' : 'Upload Amazon orders'}
            </button>
          </>
        )}
        {vendor && (
          <>
            <input
              ref={fileInput}
              type="file"
              accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void upload(file);
              }}
            />
            <button type="button" className="btn" disabled={uploading} onClick={() => fileInput.current?.click()}>
              {uploading ? 'Uploading…' : 'Upload sheet'}
            </button>
          </>
        )}
      </header>

      <div ref={feedback}>
        {(error || loadError) && <div className="alert" role="alert" style={{ marginBottom: 16 }}>{error || loadError}</div>}
        {notice && <div className="alert alert-ok" role="status" style={{ marginBottom: 16 }}>{notice}</div>}
      </div>

      {!vendor && (
        <div className="df-page-tabs" role="tablist" aria-label="Self-Shipped lists">
          <button type="button" role="tab" aria-selected={tab === 'vendor'} onClick={() => setTab('vendor')}>
            Vendor files{data ? ` (${data.manifests.length})` : ''}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'amazon'} onClick={() => setTab('amazon')}>
            Amazon orders{amazonUploads ? ` (${amazonUploads.length})` : ''}
          </button>
        </div>
      )}

      {!vendor && tab === 'amazon' && (
        <section className="card table-wrap">
          <div style={{ padding: '14px 16px 0' }}>
            <p className="muted" style={{ margin: '0 0 12px' }}>Each Amazon orders file Admin uploads is saved here. Open a file to see its orders.</p>
          </div>
          {!amazonUploads ? <TableLoading label="Loading Amazon orders…" /> : (
            <table className="dense cards df-challan-table df-manifest-table">
              <thead>
                <tr>
                  <th>File</th>
                  <th>Uploaded</th>
                  <th>Orders</th>
                  <th>Pieces</th>
                  <th>File</th>
                </tr>
              </thead>
              <tbody>
                {amazonUploads.map((upload) => (
                  <Fragment key={upload.id}>
                    <tr>
                      <td data-label="File">
                        <button type="button" className="df-expand" aria-expanded={amazonOpen === upload.id} onClick={() => void toggleAmazon(upload)}>
                          <span aria-hidden="true">{amazonOpen === upload.id ? '▾' : '▸'}</span> {upload.fileName}
                        </button>
                        {upload.sheetName && <div className="muted">{upload.sheetName}</div>}
                      </td>
                      <td data-label="Uploaded">{formatDateTime(upload.createdAt)}</td>
                      <td data-label="Orders">{upload.imported}</td>
                      <td data-label="Pieces">{upload.pieces}</td>
                      <td data-label="Download">
                        {upload.hasFile
                          ? <DownloadButton path={`/df/self-shipped/amazon-orders/${upload.id}/file`} fileName={upload.fileName} label="Download file" />
                          : <span className="muted">Orders saved. Original file was not kept.</span>}
                      </td>
                    </tr>
                    {amazonOpen === upload.id && (
                      <tr className="df-detail-row">
                        <td colSpan={5} className="df-detail-cell">
                          {!amazonLines[upload.id] ? <span className="muted">Loading orders…</span> : (
                            <table className="dense cards df-lines">
                              <thead>
                                <tr>
                                  <th>Row</th>
                                  <th>Order ID</th>
                                  <th>SKU</th>
                                  <th>ASIN</th>
                                  <th>Qty</th>
                                  <th>Tracking ID</th>
                                  <th>Invoice ID</th>
                                </tr>
                              </thead>
                              <tbody>
                                {amazonLines[upload.id]!.map((line) => (
                                  <tr key={line.id}>
                                    <td data-label="Row">{line.rowNumber}</td>
                                    <td data-label="Order ID"><strong>{line.orderId}</strong></td>
                                    <td data-label="SKU">{line.sku || '—'}</td>
                                    <td data-label="ASIN">{line.asin || '—'}</td>
                                    <td data-label="Qty">{line.qty}</td>
                                    <td data-label="Tracking ID">{line.trackingId || '—'}</td>
                                    <td data-label="Invoice ID">{line.invoiceId || '—'}</td>
                                  </tr>
                                ))}
                                {!amazonLines[upload.id]!.length && (
                                  <tr><td colSpan={7} className="muted">No Amazon orders in this file.</td></tr>
                                )}
                              </tbody>
                            </table>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
                {!amazonUploads.length && (
                  <tr>
                    <td colSpan={5} className="muted">No Amazon orders file has been uploaded yet.</td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </section>
      )}

      {(vendor || tab === 'vendor') && (
        <>
          <div className="df-toolbar df-manifest-toolbar">
        {!vendor && (
          <select className="input df-vendor-filter" aria-label="Filter by vendor" value={vendorId} onChange={(event) => setVendorId(event.target.value)}>
            <option value="">All vendors</option>
            {vendors.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        )}
            <input className="input search-box" type="search" aria-label="Search Self-Shipped orders" placeholder="Search file, challan, order ID, SKU, ASIN or Invoice ID" value={q} onChange={(event) => setQ(event.target.value)} />
          </div>

      {!data ? <TableLoading label="Loading orders…" /> : (
        <div className="card table-wrap">
          <table className="dense cards df-challan-table df-manifest-table">
            <thead>
              <tr>
                <th>File</th>
                <th>Uploaded</th>
                {!vendor && <th>Vendor</th>}
                <th>Orders</th>
                <th>Pieces</th>
                <th>Challan</th>
                <th>Challan, invoice and seal / signature</th>
              </tr>
            </thead>
            <tbody>
              {data.manifests.map((manifest) => (
                <Fragment key={`${manifest.kind}-${manifest.id}`}>
                  <tr>
                    <td data-label="File">
                      <button type="button" className="df-expand" aria-expanded={open.has(manifest.id)} onClick={() => void toggle(manifest)}>
                        <span aria-hidden="true">{open.has(manifest.id) ? '▾' : '▸'}</span> {manifest.fileName}
                      </button>
                      {manifest.kind === 'challan' && <div className="muted">Created without a file upload</div>}
                      {manifest.sheetName && <div className="muted">{manifest.sheetName}</div>}
                    </td>
                    <td data-label="Uploaded">{manifest.kind === 'upload' ? formatDateTime(manifest.createdAt) : formatDateOnly(manifest.createdAt.slice(0, 10))}</td>
                    {!vendor && <td data-label="Vendor">{manifest.vendor.name}</td>}
                    <td data-label="Orders">{manifest.orders ?? '—'}</td>
                    <td data-label="Pieces">{manifest.pieces}</td>
                    <td data-label="Challan">
                      {manifest.challans.length
                        ? manifest.challans.map((challan) => (
                          <div key={challan.id}>
                            <div className="df-challan-number">
                              <strong>{challan.number}</strong>
                              {challanFullyVerified(challan) && <VerifiedTick label={`Challan ${challan.number} is verified`} />}
                            </div>
                            <div className="muted">{challan.units} pcs · {money(challan.taxable)}</div>
                            {challan.verifiedPieces !== null && (
                              <div className={challanFullyVerified(challan) ? 'df-verified-text' : 'muted'}>
                                {challan.verifiedPieces} verified · {challan.overpiecedPieces ?? 0} over-pieced
                              </div>
                            )}
                          </div>
                        ))
                        : <span className="muted">Not created</span>}
                      {manifest.notOnChallan > 0 && (
                        <div className="df-inline-error">{manifest.notOnChallan} {manifest.notOnChallan === 1 ? 'order is' : 'orders are'} not on a challan</div>
                      )}
                    </td>
                    <td data-label="Challan, invoice and seal / signature">
                      {manifest.challans.length ? manifest.challans.map((challan) => (
                        <div key={challan.id} className="df-manifest-actions">
                          {manifest.challans.length > 1 && <div className="muted">Challan {challan.number}</div>}
                          <div className="df-file-actions df-manifest-button-row">
                            <DownloadButton
                              path={`/df/challans/${challan.id}/pdf`}
                              fileName={`Challan-${challan.number}.pdf`}
                              label="Download challan"
                              disabled={!challan.sealFileName && !challan.signatureFileName}
                              title={challan.sealFileName || challan.signatureFileName ? 'Download the challan' : 'Upload the seal or signature first.'}
                            />
                            {!vendor && challan.uploadedInvoiceFileName && (
                              <DownloadButton path={`/df/self-shipped/challans/${challan.id}/invoice`} fileName={challan.uploadedInvoiceFileName} label="Download invoice" />
                            )}
                            {!vendor && !challan.uploadedInvoiceFileName && <span className="muted">Invoice not uploaded</span>}
                            {vendor && (
                              <FileUploadButton
                                label={challan.sealFileName || challan.signatureFileName ? 'Replace seal / signature' : 'Upload seal / signature'}
                                accept=".png,.jpg,.jpeg,image/png,image/jpeg"
                                onFile={(file) => uploadDocument(challan, file)}
                              />
                            )}
                            {!vendor && !challan.sealFileName && !challan.signatureFileName && <span className="muted">Seal / signature not uploaded</span>}
                          </div>
                          <div className="df-file-actions df-manifest-saved-files">
                            {!challan.sealFileName && !challan.signatureFileName && (
                              <span className="df-inline-error">Upload the seal or signature to download the challan.</span>
                            )}
                            {vendor && challan.uploadedInvoiceFileName && (
                              <DownloadButton path={`/df/self-shipped/challans/${challan.id}/invoice`} fileName={challan.uploadedInvoiceFileName} label="Download invoice" />
                            )}
                            <span className="muted df-trace">
                              {challan.invoiceablePieces
                                ? `${challan.invoiceablePieces} verified ${challan.invoiceablePieces === 1 ? 'piece is' : 'pieces are'} ready to invoice`
                                : challan.invoiceTraceNumber ? `Invoice ID ${challan.invoiceTraceNumber}` : challan.verifiedPieces === 0 ? 'Waiting for Amazon verification' : challanFullyVerified(challan) ? 'No invoice yet' : 'Waiting for every item to be verified'}
                            </span>
                          </div>
                        </div>
                      )) : <span className="muted">No challan for this file</span>}
                    </td>
                  </tr>
                  {open.has(manifest.id) && (
                    <tr className="df-detail-row">
                      <td colSpan={columns} className="df-detail-cell">
                        {manifest.kind === 'challan' ? (
                          <table className="dense cards df-lines">
                            <thead><tr><th>S. No.</th><th>Particular</th><th>ASIN</th><th>Total Pcs</th><th>Amount</th></tr></thead>
                            <tbody>
                              {(manifest.items ?? []).map((item, index) => (
                                <tr key={`${item.sku}-${index}`}>
                                  <td data-label="S. No.">{index + 1}</td>
                                  <td data-label="Particular">{item.sku}</td>
                                  <td data-label="ASIN">{item.asin ?? '—'}</td>
                                  <td data-label="Total Pcs">{item.qty}</td>
                                  <td data-label="Amount">{money(item.amount)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        ) : !details[manifest.id] ? <span className="muted">Loading orders…</span> : (
                          <table className="dense cards df-lines">
                            <thead>
                              <tr>
                                <th>Order date</th>
                                <th>Order ID</th>
                                <th>SKU</th>
                                <th>ASIN</th>
                                <th>Qty</th>
                                <th>Tracking ID</th>
                                <th>Wh TP</th>
                                <th>Verified</th>
                                <th>Remark</th>
                                <th>Challan</th>
                                <th>Invoice ID</th>
                              </tr>
                            </thead>
                            <tbody>
                              {details[manifest.id]!.map((line) => (
                                <tr key={line.id}>
                                  <td data-label="Order date">{line.orderDate ? formatDateOnly(line.orderDate) : '—'}</td>
                                  <td data-label="Order ID"><strong>{line.orderId}</strong></td>
                                  <td data-label="SKU">
                                    {line.sku}
                                    {line.masterSku && line.masterSku !== line.sku && <div className="muted">{line.masterSku}</div>}
                                    {!line.matched && <div className="df-inline-error">Not linked to this vendor</div>}
                                  </td>
                                  <td data-label="ASIN">{line.asin ?? '—'}</td>
                                  <td data-label="Qty">{line.qty}</td>
                                  <td data-label="Tracking ID">{line.trackingId ?? '—'}</td>
                                  <td data-label="Wh TP">{line.rate === null ? <span className="muted">No Wh TP</span> : money(line.rate)}</td>
                                  <td data-label="Verified">
                                    {line.challan ? (
                                      <span className="df-challan-number">
                                        {`${line.verifiedQty} of ${line.qty}`}
                                        {line.verifiedQty >= line.qty && <VerifiedTick label={`Order ${line.orderId} is verified`} />}
                                      </span>
                                    ) : '—'}
                                  </td>
                                  <td data-label="Remark">{line.verifyRemark ? <span className="df-inline-error">{line.verifyRemark}</span> : line.challan && line.verifiedQty >= line.qty ? <span className="df-verified-text">Verified</span> : '—'}</td>
                                  <td data-label="Challan">{line.challan ? line.challan.number : <span className="muted">Not on a challan</span>}</td>
                                  <td data-label="Invoice ID">{line.invoiceId || '—'}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
              {!data.manifests.length && (
                <tr>
                  <td colSpan={columns} className="muted">
                    {search ? 'No orders match your search.' : vendor ? 'No orders yet. Upload the Self-Shipped sheet, and its challan is created.' : 'No orders yet.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
        </>
      )}
    </>
  );
}
