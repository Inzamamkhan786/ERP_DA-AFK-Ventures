import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { formatDateTime } from '../lib/dates';
import { Pagination } from '../components/Pagination';
import { TableLoading } from '../components/TableFeedback';

interface StockItem {
  productId: string;
  sku: string;
  asin: string | null;
  name: string | null;
  masterSku: string | null;
  whRate: string | null;
  inventory: number;
  stockReportedAt: string | null;
}

interface StockResponse {
  items: StockItem[];
  total: number;
  unreported: number;
  pageSize: number;
}

function StockLevel({ item }: { item: StockItem }) {
  if (!item.stockReportedAt) return <span className="stock-level muted">Unreported</span>;
  const level = item.inventory === 0
    ? { tone: 'empty', label: 'Out of stock' }
    : item.inventory <= 10
      ? { tone: 'low', label: 'Low stock' }
      : { tone: 'available', label: 'In stock' };

  return <span className={`stock-level stock-level-${level.tone}`}>
    <span className="stock-level-track" aria-hidden="true"><span /><span /></span>
    {level.label}
  </span>;
}

export function VendorStock() {
  const [items, setItems] = useState<StockItem[]>([]);
  const [total, setTotal] = useState(0);
  const [unreported, setUnreported] = useState(0);
  const [pageSize, setPageSize] = useState(100);
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      api<StockResponse>(`/vendor-stock?q=${encodeURIComponent(query)}&page=${page}`)
        .then((result) => {
          if (!active) return;
          setItems(result.items);
          setTotal(result.total);
          setUnreported(result.unreported);
          setPageSize(result.pageSize);
          setDrafts({});
          setError('');
        })
        .catch((err: unknown) => {
          if (active) setError(err instanceof Error ? err.message : 'Could not load stock');
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [query, page]);

  async function save(item: StockItem) {
    const value = drafts[item.productId] ?? String(item.inventory);
    const inventory = Number(value);
    if (!Number.isInteger(inventory) || inventory < 0 || value.trim() === '') {
      setError('Enter a whole number of available units, zero or more.');
      return;
    }

    setSaving(item.productId);
    setError('');
    setNotice('');
    try {
      const result = await api<{ stock: { inventory: number; stockReportedAt: string } }>(`/vendor-stock/${item.productId}`, {
        method: 'PATCH',
        body: { inventory, expectedInventory: item.inventory },
      });
      setItems((current) => current.map((row) => row.productId === item.productId ? { ...row, ...result.stock } : row));
      setDrafts((current) => {
        const next = { ...current };
        delete next[item.productId];
        return next;
      });
      if (!item.stockReportedAt) setUnreported((count) => Math.max(0, count - 1));
      setNotice(`Saved stock for ${item.sku}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save stock');
    } finally {
      setSaving(null);
    }
  }

  return <>
    <header className="page-head tone-teal">
      <h1>My stock</h1>
      <p>Update how many units you can supply for each item. Enter 0 when out of stock.</p>
    </header>
    {error && <div className="alert" style={{ marginBottom: 16 }}>{error}</div>}
    {notice && <div className="alert alert-ok" style={{ marginBottom: 16 }}>{notice}</div>}
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, marginBottom: 12 }}>
      <span className="muted">{total.toLocaleString()} linked SKUs · {unreported.toLocaleString()} awaiting first stock report</span>
      <input className="input search-box" type="search" aria-label="Search inventory" placeholder="Search SKU, name or ASIN" value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} />
    </div>
    {loading ? <TableLoading label="Loading stock…" /> : <div className="card table-wrap">
      <table className="dense cards sticky-cols">
        <thead><tr>
          <th className="stick-a">SKU</th>
          <th className="stick-b">Item name</th>
          <th>ASIN</th>
          <th>Master SKU</th>
          <th>Wh TP (₹)</th>
          <th>Available inventory</th>
          <th>Stock level</th>
          <th />
        </tr></thead>
        <tbody>
          {items.map((item) => {
            const draft = drafts[item.productId] ?? String(item.inventory);
            return <tr key={item.productId}>
              <td className="stick-a"><div className="clip" title={item.sku}>{item.sku}</div></td>
              <td className="muted stick-b"><div className="clip" title={item.name ?? undefined}>{item.name ?? '—'}</div></td>
              <td className="muted">{item.asin ?? '—'}</td>
              <td className="muted">{item.masterSku ?? '—'}</td>
              <td>{item.whRate ?? '—'}</td>
              <td><input
                aria-label={`Available inventory for ${item.sku}`}
                className="input input-sm"
                style={{ width: 110 }}
                type="number"
                min={0}
                step={1}
                value={draft}
                onChange={(event) => setDrafts((current) => ({ ...current, [item.productId]: event.target.value }))}
              /></td>
              <td>
                <StockLevel item={item} />
                <details className="stock-item-details">
                  <summary>Last reported</summary>
                  <dl><dt>Updated</dt><dd>{item.stockReportedAt ? formatDateTime(item.stockReportedAt) : 'Not reported'}</dd></dl>
                </details>
              </td>
              <td><button className="btn btn-sm" aria-label={`Save stock for ${item.sku}`} disabled={saving === item.productId} onClick={() => save(item)}>
                {saving === item.productId ? 'Saving…' : 'Save'}
              </button></td>
            </tr>;
          })}
          {!items.length && <tr><td colSpan={8} className="muted">{query ? 'No linked SKUs match your search.' : 'No SKUs are linked to your vendor yet.'}</td></tr>}
        </tbody>
      </table>
    </div>}
    <Pagination page={page} pageSize={pageSize} total={total} onPage={setPage} />
  </>;
}
