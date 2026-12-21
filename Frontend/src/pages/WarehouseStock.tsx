import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useLive } from '../lib/live';
import { formatDateTime } from '../lib/dates';
import { Pagination } from '../components/Pagination';
import { TableLoading } from '../components/TableFeedback';

interface StockRow {
  productId: string;
  sku: string;
  asin: string | null;
  name: string | null;
  masterSku: string | null;
  free: number;
  held: number;
  total: number;
}

interface StockResponse {
  items: StockRow[];
  total: number;
  page: number;
  pageSize: number;
  inStock: number;
  freeUnits: number;
  heldUnits: number;
  asOf?: string;
}

type View = 'in-stock' | 'all';

/** Live AFK warehouse balances — free drops the moment segregation reserves stock for a Cocoblue SO. */
export function WarehouseStock() {
  const [rows, setRows] = useState<StockRow[] | null>(null);
  const [meta, setMeta] = useState({ total: 0, pageSize: 100, inStock: 0, freeUnits: 0, heldUnits: 0 });
  const [asOf, setAsOf] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [view, setView] = useState<View>('in-stock');
  const [error, setError] = useState('');
  const qRef = useRef(q);
  const pageRef = useRef(page);
  const viewRef = useRef(view);
  qRef.current = q;
  pageRef.current = page;
  viewRef.current = view;

  const load = useCallback(() => {
    const qs = new URLSearchParams({
      q: qRef.current,
      page: String(pageRef.current),
      view: viewRef.current,
      _: String(Date.now()),
    });
    return api<StockResponse>(`/warehouse-stock?${qs}`)
      .then((r) => {
        setRows(r.items);
        setMeta({
          total: r.total,
          pageSize: r.pageSize,
          inStock: r.inStock,
          freeUnits: r.freeUnits,
          heldUnits: r.heldUnits,
        });
        setAsOf(r.asOf ?? new Date().toISOString());
        setError('');
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load warehouse stock'));
  }, []);

  // Filter / page changes
  useEffect(() => {
    const t = window.setTimeout(() => { void load(); }, 150);
    return () => window.clearTimeout(t);
  }, [q, page, view, load]);

  // Server push (segregation / GRN / outward) + focus
  useLive(load);

  // Fast safety poll while this page is open so Free / Held stay in sync with segregation
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') void load();
    };
    const id = window.setInterval(tick, 5_000);
    return () => window.clearInterval(id);
  }, [load]);

  return (
    <>
      <header className="page-head tone-teal">
        <h1>Warehouse stock</h1>
        <p>
          Live units at the DA AFK main warehouse. Inward GRN adds stock; segregation for a Cocoblue sales order moves units from Free to Held; Outward to Cocoblue removes them.
        </p>
      </header>

      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}

      <div className="card po-totals" style={{ marginBottom: 18 }}>
        <div>
          <span>SKUs in stock</span>
          <strong>{meta.inStock}</strong>
        </div>
        <div>
          <span>Free units</span>
          <strong>{meta.freeUnits}</strong>
        </div>
        <div>
          <span>Held for sales orders</span>
          <strong>{meta.heldUnits}</strong>
        </div>
        <div className="po-grand">
          <span>Total at warehouse</span>
          <strong>{meta.freeUnits + meta.heldUnits}</strong>
        </div>
      </div>

      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={view === 'in-stock'} className={view === 'in-stock' ? 'tab active' : 'tab'} onClick={() => { setView('in-stock'); setPage(1); }}>
          In stock ({meta.inStock})
        </button>
        <button type="button" role="tab" aria-selected={view === 'all'} className={view === 'all' ? 'tab active' : 'tab'} onClick={() => { setView('all'); setPage(1); }}>
          All SKUs
        </button>
      </div>

      <div className="list-toolbar" style={{ marginTop: 16 }}>
        <span className="muted">
          {rows ? `${meta.total.toLocaleString()} ${meta.total === 1 ? 'SKU' : 'SKUs'}` : ''}
          {asOf ? ` · Updated ${formatDateTime(asOf)}` : ''}
        </span>
        <input
          className="input search-box"
          type="search"
          aria-label="Search warehouse stock"
          placeholder="Search SKU, name or ASIN"
          value={q}
          onChange={(e) => { setQ(e.target.value); setPage(1); }}
        />
      </div>

      {rows === null && !error && <TableLoading label="Loading warehouse stock…" />}
      {rows && !rows.length && (
        <div className="card empty-list" style={{ marginTop: 16 }}>
          {q ? 'No SKUs match your search.' : view === 'in-stock' ? 'No stock at the warehouse right now. Complete an inward GRN to add units.' : 'No items yet.'}
        </div>
      )}
      {!!rows?.length && (
        <>
          <div className="card table-wrap" style={{ marginTop: 16 }}>
            <table className="dense cards">
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>ASIN</th>
                  <th>Item name</th>
                  <th title="Available for the next segregation">Free</th>
                  <th title="Reserved when a sales order was segregated; waiting to share to Cocoblue">Held for SO</th>
                  <th>Total</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.productId}>
                    <td style={{ fontWeight: 500 }}>{r.sku}</td>
                    <td className="muted">{r.asin ?? '—'}</td>
                    <td className="muted" title={r.name ?? undefined} style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.name ?? '—'}</td>
                    <td>{r.free}</td>
                    <td>{r.held || <span className="muted">0</span>}</td>
                    <td><strong>{r.total}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination page={page} pageSize={meta.pageSize} total={meta.total} onPage={setPage} />
        </>
      )}
    </>
  );
}
