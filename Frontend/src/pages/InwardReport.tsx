import { useEffect, useMemo, useState } from 'react';
import { api, downloadFile } from '../lib/api';
import { useAuth } from '../auth/AuthContext';
import { useLive } from '../lib/live';
import { TZ } from '../lib/dates';
import { SortBar, SortTh, useSort } from '../components/sorting';
import { TableLoading } from '../components/TableFeedback';

interface ItemRow {
  key: string;
  sku: string;
  asin: string | null;
  name: string | null;
  vendor: { id: string; name: string };
  qty: number;
  receipts: number;
  amount?: number | null;
}

interface Report {
  totalQty: number;
  itemCount: number;
  receiptCount: number;
  totalTaxable?: number | null;
  totalGst?: number | null;
  totalAmount?: number | null;
  items: ItemRow[];
  vendors: { id: string; name: string }[];
}

const todayIst = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });
const monthStartIst = () => `${todayIst().slice(0, 8)}01`;
const money = (value: number | null | undefined) => (value == null ? '—' : `₹${value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

const reportCopy = (df: boolean, showPrices: boolean) => {
  if (df) {
    return showPrices
      ? 'Units the AFK warehouse accepted on Centralised orders, which items those units were, and the amount payable for them.'
      : 'Units the AFK warehouse accepted on Centralised orders, and which items those units were.';
  }
  return showPrices
    ? 'Units received at the warehouse on purchase-order GRNs, which items those units were, and the amount payable for them.'
    : 'Units received at the warehouse on purchase-order GRNs, and which items those units were.';
};

/** Units the warehouse received between two dates, and which items those units were. */
export function InwardReport({ model, embedded }: { model: 'PO' | 'DF'; embedded?: boolean }) {
  const role = useAuth().user?.role;
  const isVendor = role === 'VENDOR';
  const showPrices = role !== 'WAREHOUSE';
  const [from, setFrom] = useState(monthStartIst);
  const [to, setTo] = useState(todayIst);
  const [vendorId, setVendorId] = useState('');
  const [report, setReport] = useState<Report | null>(null);
  const [vendors, setVendors] = useState<{ id: string; name: string }[]>([]);
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const [downloading, setDownloading] = useState(false);
  const df = model === 'DF';

  const load = () => {
    if (!from || !to) return;
    if (from > to) {
      setError('The from date cannot be after the to date');
      setReport(null);
      return;
    }
    const params = new URLSearchParams({ model, from, to });
    if (!isVendor && vendorId) params.set('vendorId', vendorId);
    return api<Report>(`/inward-report?${params}`)
      .then((result) => {
        setReport(result);
        if (result.vendors.length) setVendors(result.vendors);
        setError('');
      })
      .catch((e) => {
        setReport(null);
        setError(e instanceof Error ? e.message : 'Could not load the inward report');
      });
  };

  useEffect(() => {
    void load();
    // load closes over the filters that should refresh the report
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, from, to, vendorId, isVendor]);
  useLive(() => { void load(); });

  const needle = q.trim().toLowerCase();
  const shown = useMemo(
    () => (report?.items ?? []).filter((row) => !needle || [row.sku, row.asin, row.name, row.vendor.name].some((value) => value?.toLowerCase().includes(needle))),
    [report, needle],
  );
  const { sorted, sorting } = useSort(shown, {
    sku: (row) => row.sku,
    vendor: (row) => row.vendor.name,
    qty: (row) => row.qty,
    receipts: (row) => row.receipts,
    amount: (row) => row.amount ?? null,
  }, { key: 'qty', dir: 'desc' });

  const receiptWord = df ? 'receipt' : 'GRN';
  const canDownload = Boolean(from && to && from <= to && report);

  const downloadReport = async () => {
    if (!canDownload) return;
    const params = new URLSearchParams({ model, from, to });
    if (!isVendor && vendorId) params.set('vendorId', vendorId);
    setDownloading(true);
    try {
      await downloadFile(`/inward-report/excel?${params}`, `inward-report-${model}-${from}-to-${to}.xlsx`);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not download the inward report');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <>
      {!embedded && (
        <header className="page-head tone-amber">
          <h1>Inward report</h1>
          <p>{reportCopy(df, showPrices)}</p>
        </header>
      )}
      {embedded && (
        <p className="muted" style={{ margin: '0 0 18px' }}>
          {reportCopy(df, showPrices)}
        </p>
      )}

      <div style={{ display: 'flex', alignItems: 'flex-end', flexWrap: 'wrap', gap: 16, marginBottom: 18 }}>
        <div className="field" style={{ margin: 0 }}>
          <label htmlFor="inward-from">From</label>
          <input id="inward-from" className="input" type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div className="field" style={{ margin: 0 }}>
          <label htmlFor="inward-to">To</label>
          <input id="inward-to" className="input" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        </div>
        {!isVendor && (
          <div className="field" style={{ margin: 0, minWidth: 220 }}>
            <label htmlFor="inward-vendor">Vendor</label>
            <select id="inward-vendor" className="input" value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
              <option value="">All vendors</option>
              {vendors.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}
            </select>
          </div>
        )}
        <button type="button" className="btn btn-quiet" disabled={!canDownload || downloading} onClick={() => void downloadReport()}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />
          </svg>
          {downloading ? 'Downloading…' : 'Download Excel'}
        </button>
      </div>

      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}

      {report && (
        <div className="card po-totals" style={{ width: '100%', margin: '0 0 18px' }}>
          <div>
            <span>Items inward</span>
            <strong>{report.itemCount.toLocaleString('en-IN')}</strong>
          </div>
          <div>
            <span>{df ? 'Receipts' : 'GRNs'}</span>
            <strong>{report.receiptCount.toLocaleString('en-IN')}</strong>
          </div>
          <div className={showPrices ? undefined : 'po-grand'}>
            <span>Total quantity</span>
            <strong>{report.totalQty.toLocaleString('en-IN')}</strong>
          </div>
          {showPrices && (
            <>
              <div>
                <span>GST</span>
                <strong>{money(report.totalGst)}</strong>
              </div>
              <div className="po-grand">
                <span>Total amount</span>
                <strong>{money(report.totalAmount)}</strong>
              </div>
            </>
          )}
        </div>
      )}
      {report && showPrices && (
        <p className="muted" style={{ margin: '-8px 0 18px' }}>Amount is what is payable for the units received, including GST.</p>
      )}

      <div className="list-toolbar">
        <span className="muted">{report ? `${shown.length.toLocaleString('en-IN')} ${shown.length === 1 ? 'item' : 'items'}` : ''}</span>
        <input className="input search-box" type="search" aria-label="Search inward items" placeholder="Search SKU, ASIN, item or vendor" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="mobile-sort">
        <SortBar sorting={sorting} options={[
          { key: 'qty', label: 'Quantity' },
          { key: 'sku', label: 'SKU' },
          ...(!isVendor ? [{ key: 'vendor', label: 'Vendor' }] : []),
          { key: 'receipts', label: df ? 'Receipts' : 'GRNs' },
          ...(showPrices ? [{ key: 'amount', label: 'Amount' }] : []),
        ]} />
      </div>

      {report === null && !error && <TableLoading label="Loading inward report…" />}
      {report && (
        <div className="card table-wrap">
          <table className="dense cards">
            <thead>
              <tr>
                <SortTh label="SKU" k="sku" sorting={sorting} />
                <th>ASIN</th>
                <th>Item</th>
                {!isVendor && <SortTh label="Vendor" k="vendor" sorting={sorting} />}
                <SortTh label={df ? 'Receipts' : 'GRNs'} k="receipts" sorting={sorting} />
                <SortTh label="Quantity" k="qty" sorting={sorting} align="right" />
                {showPrices && <SortTh label="Amount (₹)" k="amount" sorting={sorting} align="right" />}
              </tr>
            </thead>
            <tbody>
              {sorted.map((row) => (
                <tr key={row.key}>
                  <td style={{ fontWeight: 500 }}>{row.sku}</td>
                  <td className="muted">{row.asin || '—'}</td>
                  <td className="muted" title={row.name ?? undefined} style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis' }}>{row.name || '—'}</td>
                  {!isVendor && <td>{row.vendor.name}</td>}
                  <td>{row.receipts}</td>
                  <td style={{ textAlign: 'right' }}><strong>{row.qty.toLocaleString('en-IN')}</strong></td>
                  {showPrices && <td style={{ textAlign: 'right' }}><strong>{money(row.amount)}</strong></td>}
                </tr>
              ))}
              {!sorted.length && (
                <tr>
                  <td colSpan={(isVendor ? 5 : 6) + (showPrices ? 1 : 0)} className="muted">
                    {needle ? 'No inward items match your search.' : `No ${receiptWord} quantity was received between these dates.`}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
