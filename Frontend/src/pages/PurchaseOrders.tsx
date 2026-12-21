import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, downloadFile, uploadFile } from '../lib/api';
import { useLive } from '../lib/live';
import { formatDateOnly, formatDateShort } from '../lib/dates';
import { afkProfitPercent, rupees } from '../lib/items';
import type { PoSummary } from '../lib/types';
import { FileDrop } from '../components/FileDrop';
import { ManualSalesOrder } from '../components/ManualSalesOrder';
import { useAuth } from '../auth/AuthContext';
import { SoStatus } from '../components/PoStatus';
import { SortBar, SortTh, useSort } from '../components/sorting';

const money = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 0 });

export function PurchaseOrders() {
  const navigate = useNavigate();
  const role = useAuth().user?.role;
  const canConfirm = role === 'ADMIN' || role === 'PURCHASE';
  const [tab, setTab] = useState<'all' | 'manual' | 'bulk'>('all');
  const [sub, setSub] = useState<'all' | 'unconfirmed' | 'confirmed'>('all');
  const [query, setQuery] = useState('');
  const [pos, setPos] = useState<PoSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { sorted, sorting } = useSort(
    pos,
    {
      order: (p) => p.poNo,
      status: (p) => p.status,
      uploaded: (p) => new Date(p.createdAt).getTime(),
      items: (p) => p.lineCount,
      qty: (p) => p.totalQty,
      amount: (p) => p.totalAmount,
      split: (p) => p.shortLines,
      received: (p) => (p.status === 'CONFIRMED' ? p.funnel.received / (p.funnel.ordered || 1) : null),
    },
    { key: 'uploaded', dir: 'desc' },
    'erp:sort:sales-orders',
  );

  const unconfirmedCount = pos.filter((p) => p.status === 'UNCONFIRMED').length;
  const confirmedCount = pos.length - unconfirmedCount;
  const listed = sorted.filter((p) => (sub === 'all' || p.status === sub.toUpperCase()) && p.poNo.toLowerCase().includes(query.trim().toLowerCase()));
  const isList = tab === 'all';

  const load = () =>
    api<{ purchaseOrders: PoSummary[] }>('/purchase-orders')
      .then((r) => setPos(r.purchaseOrders))
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));

  useEffect(() => {
    load();
  }, []);
  // sales orders, vendor replies and GRN progress update without a refresh
  useLive(load);

  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState('');

  /** As soon as a file and PO number are chosen, read the sheet on the server (nothing is saved) and show what it would create. */
  async function showPreview(file: File | null, poNo: string) {
    setPreview(null);
    setPreviewError('');
    if (!file) return;
    setPreviewing(true);
    try {
      setPreview(await uploadFile<Preview>('/purchase-orders/import', file, { poNo: poNo.trim(), preview: '1' }));
    } catch (e) {
      setPreviewError(e instanceof Error ? e.message : 'Could not read the file');
    } finally {
      setPreviewing(false);
    }
  }

  async function upload(file: File, poNo: string) {
    if (!poNo.trim()) {
      setError('Enter the Amazon PO number first.');
      return false;
    }
    setBusy(true);
    setError('');
    try {
      const r = await uploadFile<{ id: string }>('/purchase-orders/import', file, { poNo: poNo.trim() });
      navigate(`/sales-orders/${r.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Upload failed');
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <header className="page-head tone-green">
        <h1>Sales Order</h1>
        <p>Each SKU goes to the vendor with the best price. If two vendors match, the faster delivery wins, then the higher stock. If they still match, you choose the vendor.</p>
      </header>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'all'} className={tab === 'all' ? 'tab active' : 'tab'} onClick={() => setTab('all')}>
          All Sales Orders
        </button>
        <button role="tab" aria-selected={tab === 'manual'} className={tab === 'manual' ? 'tab active' : 'tab'} onClick={() => setTab('manual')}>
          Add Sales Order
        </button>
        <button role="tab" aria-selected={tab === 'bulk'} className={tab === 'bulk' ? 'tab active' : 'tab'} onClick={() => setTab('bulk')}>
          Bulk Upload
        </button>
      </div>

      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}

      {tab === 'manual' && <ManualSalesOrder onCreated={(id) => navigate(`/sales-orders/${id}`)} />}

      {tab === 'bulk' && (
        <>
          <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, padding: '16px 20px', marginBottom: 18 }}>
            <strong style={{ fontWeight: 500 }}>Sample sheet</strong>
            <button className="btn btn-quiet" onClick={() => downloadFile('/purchase-orders/sample', 'sales-order-sample-sheet.xlsx').catch((e) => setError(e.message))}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />
              </svg>
              Download sample sheet
            </button>
          </div>
          <FileDrop
            title="Upload sales order sheet"
            busy={busy}
            onSubmit={upload}
            onPick={showPreview}
            blocked={previewing || !preview || !!preview.blocker}
            ask={{
              title: 'Amazon PO number',
              label: 'Enter the PO number you received from Amazon.',
              placeholder: 'e.g. 6MWXF7HI',
            }}
          >
            {previewing && <div className="card" style={{ marginTop: 14, padding: 18 }}><span className="muted">Reading the sheet…</span></div>}
            {previewError && <div className="alert" style={{ marginTop: 14 }}>{previewError}</div>}
            {preview && <UploadPreview preview={preview} />}
          </FileDrop>
        </>
      )}

      {isList && (
        <div className="subtabs" role="tablist" aria-label="Sales order status">
          {([['all', 'All', pos.length], ['unconfirmed', 'Not confirmed', unconfirmedCount], ['confirmed', 'Confirmed', confirmedCount]] as const).map(([k, label, n]) => (
            <button key={k} role="tab" aria-selected={sub === k} className={sub === k ? 'subtab active' : 'subtab'} onClick={() => setSub(k)}>
              {label} ({n})
            </button>
          ))}
        </div>
      )}

      {isList && (
        <div className="mobile-sort">
        <SortBar
          sorting={sorting}
          options={[
            { key: 'uploaded', label: 'Uploaded' },
            { key: 'order', label: 'Sales order' },
            { key: 'status', label: 'Status' },
            { key: 'items', label: 'Items' },
            { key: 'qty', label: 'Qty' },
            { key: 'amount', label: 'Amount' },
            { key: 'split', label: 'Split' },
            { key: 'received', label: 'Received' },
          ]}
        />
        </div>
      )}

      {isList && <div className="list-toolbar"><span className="muted">{listed.length} sales orders</span><input className="input search-box" type="search" aria-label="Search sales orders" placeholder="Search sales order number" value={query} onChange={(e) => setQuery(e.target.value)} /></div>}

      {isList && (
        <div className="card table-wrap">
          <table className="cards nowrap">
            <thead><tr>
              <SortTh label="Sales order" k="order" sorting={sorting} />
              <SortTh label="Uploaded" k="uploaded" sorting={sorting} />
              <SortTh label="Items" k="items" sorting={sorting} />
              <SortTh label="Qty" k="qty" sorting={sorting} />
              <SortTh label="Amount (₹)" k="amount" sorting={sorting} />
              <SortTh label="Vendor allocation" k="split" sorting={sorting} />
              <SortTh label="Status" k="status" sorting={sorting} />
              <SortTh label="Received" k="received" sorting={sorting} />
              {canConfirm && <th>Action</th>}
            </tr></thead>
            <tbody>
              {listed.map((p) => <tr key={p.id}>
                <td><Link className="record-link" to={`/sales-orders/${p.id}`}>{p.poNo}</Link></td>
                <td className="muted">{formatDateShort(p.createdAt)}</td>
                <td>{p.lineCount}</td>
                <td>{p.totalQty}</td>
                <td>{money(p.totalAmount)}</td>
                <td>{p.shortLines ? <span className="badge" title={p.unmatchedLines ? `${p.unmatchedLines} of them have a SKU that is not in Items` : undefined}>{p.shortLines} {p.shortLines === 1 ? 'SKU needs' : 'SKUs need'} a vendor</span> : <span className="badge badge-accent">Vendors assigned</span>}</td>
                <td><SoStatus status={p.status} /></td>
                <td>{p.status === 'CONFIRMED' ? <ReceivedBar received={p.funnel.received} ordered={p.funnel.ordered} /> : <span className="muted">—</span>}</td>
                {canConfirm && <td>{p.status === 'UNCONFIRMED' && <Link className="record-link" to={`/sales-orders/${p.id}`}>Open order</Link>}</td>}
              </tr>)}
              {!listed.length && <tr><td colSpan={canConfirm ? 9 : 8} className="muted">{loading ? 'Loading sales orders…' : query ? 'No sales orders match your search.' : pos.length ? (sub === 'unconfirmed' ? 'No sales orders waiting to be confirmed.' : sub === 'confirmed' ? 'No confirmed sales orders.' : 'No sales orders.') : 'No sales orders yet. Use Bulk Upload to add one.'}</td></tr>}
            </tbody>
          </table>
        </div>
      )}

    </>
  );
}

/** How much of a confirmed sales order has reached our main warehouse. */
function ReceivedBar({ received, ordered }: { received: number; ordered: number }) {
  const pct = Math.round((received / (ordered || 1)) * 100);
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 110 }} title={`${received} of ${ordered} units received at the main warehouse`}>
      <span className="funnel-bar" style={{ flex: 1 }} aria-hidden="true">
        <span style={{ width: `${Math.min(pct, 100)}%`, background: pct >= 100 ? 'var(--success)' : undefined }} />
      </span>
      <span className="muted" style={{ fontVariantNumeric: 'tabular-nums' }}>{received}/{ordered}</span>
    </div>
  );
}

interface Preview {
  poNo: string;
  fileName: string;
  expectedDate: string | null;
  duplicate: boolean;
  /** Why the sheet cannot be uploaded; null when it can. */
  blocker: string | null;
  notInItems: string[];
  noVendor: string[];
  lines: { sku: string; asin: string | null; title: string | null; qty: number; unitCost: number; afkRate: number | null; vendor: string | null; whRate: number | null; offers: { vendorId: string; vendor: string; qty: number; whRate: number | null }[]; problem: 'not-in-items' | 'no-vendor' | 'no-positive-profit' | 'manual-vendor' | null }[];
}

/** What the chosen sheet will create, line by line, and anything that stops it from being uploaded. */
function UploadPreview({ preview }: { preview: Preview }) {
  const units = preview.lines.reduce((n, l) => n + l.qty, 0);
  const value = preview.lines.reduce((n, l) => n + l.qty * l.unitCost, 0);
  const vendors = new Set(preview.lines.flatMap((l) => l.offers.map((o) => o.vendorId))).size;
  const bad = preview.lines.filter((l) => l.problem === 'not-in-items' || l.problem === 'no-vendor');
  const review = preview.lines.filter((line) => line.problem === 'no-positive-profit' || line.problem === 'manual-vendor');
  const lines = [...bad, ...review, ...preview.lines.filter((l) => !l.problem)];

  return (
    <section className="card upload-preview">
      <div className="upload-preview-head">
        <div>
          <h3>Preview · Amazon PO {preview.poNo}</h3>
          <p className="muted">Nothing is saved until you click Upload.</p>
        </div>
        <dl>
          <div><dt>SKUs</dt><dd>{preview.lines.length}</dd></div>
          <div><dt>Units</dt><dd>{units.toLocaleString('en-IN')}</dd></div>
          <div><dt>Value</dt><dd>₹{money(value)}</dd></div>
          <div><dt>Vendors</dt><dd>{vendors}</dd></div>
          <div><dt>Expected</dt><dd>{preview.expectedDate ? formatDateOnly(preview.expectedDate) : '—'}</dd></div>
        </dl>
      </div>

      {preview.duplicate ? (
        <div className="alert">A sales order with Amazon PO number <strong>{preview.poNo}</strong> already exists. Use Change to enter a different PO number.</div>
      ) : bad.length ? (
        <div className="alert upload-blocker">
          {/* just the gist; the SKUs themselves are the red rows at the top of the list below */}
          <strong>Can't upload: {bad.length} {bad.length === 1 ? 'SKU has' : 'SKUs have'} no vendor</strong>
          {' '}({[
            preview.notInItems.length ? `${preview.notInItems.length} not in Items` : '',
            preview.noVendor.length ? `${preview.noVendor.length} with no active vendor` : '',
          ].filter(Boolean).join(', ')}). They are marked in red below. Add them in Items with a vendor, then choose the file again.
        </div>
      ) : !review.length && (
        <div className="alert alert-ok">Every SKU has a vendor. Check the lines below, then click Upload.</div>
      )}
      {review.length > 0 && (
        <div className="confirmation-warning" role="status">
          <strong>{review.length} {review.length === 1 ? 'SKU will' : 'SKUs will'} need a vendor after upload.</strong>{' '}
          Check the rates in Items, or choose the vendor yourself if two vendors match.
        </div>
      )}

      <div className="table-wrap upload-preview-table">
        <table className="dense">
          <thead>
            <tr>
              <th>SKU</th>
              <th>Title</th>
              <th>Qty</th>
              <th>Unit cost (₹)</th>
              <th>AFK TP (₹)</th>
              <th>Vendor warehouse</th>
              <th>Wh TP (₹)</th>
              <th>AFK profit %</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={`${l.sku}-${i}`} className={l.problem === 'no-positive-profit' || l.problem === 'manual-vendor' ? 'upload-review' : l.problem ? 'upload-bad' : undefined}>
                <td style={{ fontWeight: 600 }}>{l.sku}</td>
                <td className="muted" title={l.title ?? undefined} style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis' }}>{l.title ?? '—'}</td>
                <td>{l.qty}</td>
                <td>{rupees(l.unitCost)}</td>
                <td>{l.afkRate == null ? '—' : rupees(l.afkRate)}</td>
                <td>{l.problem === 'no-positive-profit' || l.problem === 'manual-vendor'
                  ? <strong>{l.problem === 'manual-vendor' ? 'Please choose a vendor' : l.afkRate == null ? 'AFK price is missing' : 'No vendor price gives a profit'}</strong>
                  : l.offers.length ? `${l.offers.map((o) => `${o.vendor} (${o.qty})`).join(', ')}${l.qty > l.offers.reduce((n, o) => n + o.qty, 0) ? ` · ${l.qty - l.offers.reduce((n, o) => n + o.qty, 0)} unassigned` : ''}` : <span className="upload-reason">{l.problem === 'not-in-items' ? 'Not in Items' : 'No eligible vendor'}</span>}</td>
                <td>{l.offers.length > 1 ? 'Various' : l.whRate === null ? '—' : rupees(l.whRate)}</td>
                <td>{l.offers.length > 1 ? 'Various' : afkProfitPercent(l.whRate, l.afkRate)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
