import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useLive } from '../lib/live';
import { Pagination } from '../components/Pagination';
import { TableLoading } from '../components/TableFeedback';

interface MasterRow {
  masterSku: string;
  brand: string | null;
  skuCount: number;
  styleCount: number;
  styles: string[];
  vendors: string[];
  salesOrderCount: number;
  salesOrderQty: number;
  purchaseOrderCount: number;
  purchaseOrderQty: number;
}

const units = (count: number, qty: number) => count ? `${qty.toLocaleString('en-IN')} units` : null;

export function MasterSkus() {
  const [rows, setRows] = useState<MasterRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [error, setError] = useState('');

  const load = () =>
    api<{ masterSkus: MasterRow[]; total: number; pageSize: number }>(`/products/master-skus?q=${encodeURIComponent(q)}&page=${page}`)
      .then((r) => {
        setRows(r.masterSkus);
        setTotal(r.total);
        setPageSize(r.pageSize);
        setError('');
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load Master SKUs'));

  useEffect(() => {
    const t = setTimeout(load, 200);
    return () => clearTimeout(t);
  }, [q, page]);
  useLive(load);

  return (
    <>
      <header className="page-head tone-green">
        <h1>Master SKUs</h1>
        <p>Each Master SKU groups its styles, sizes, vendors, sales orders, and purchase orders.</p>
      </header>

      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}

      <div className="list-toolbar">
        <span className="muted">{rows ? `${total.toLocaleString('en-IN')} Master SKUs` : ''}</span>
        <input className="input search-box" type="search" aria-label="Search Master SKUs" placeholder="Search Master SKU, style, SKU, vendor, SO or PO" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
      </div>

      {rows === null && !error && <TableLoading label="Loading Master SKUs…" />}
      {rows && !rows.length && <div className="card empty-list" style={{ marginTop: 16 }}>{q ? 'No Master SKU matches your search.' : 'No Master SKUs yet. Add items first.'}</div>}

      {!!rows?.length && (
        <div className="card table-wrap" style={{ marginTop: 16 }}>
          <table className="dense cards">
            <thead>
              <tr>
                <th>Master SKU</th>
                <th>Brand</th>
                <th>Styles</th>
                <th>SKUs</th>
                <th>Vendors</th>
                <th>Sales orders</th>
                <th>Purchase orders</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.masterSku}>
                  <td>
                    <Link className="record-link" to={`/master-skus/${encodeURIComponent(row.masterSku)}`}>{row.masterSku}</Link>
                    {row.styles.length > 0 && <span className="cell-subtext">{row.styles.join(', ')}</span>}
                  </td>
                  <td>{row.brand || '—'}</td>
                  <td>{row.styleCount}</td>
                  <td>{row.skuCount}</td>
                  <td>{row.vendors.join(', ') || '—'}</td>
                  <td>
                    {row.salesOrderCount}
                    {units(row.salesOrderCount, row.salesOrderQty) && <span className="cell-subtext">{units(row.salesOrderCount, row.salesOrderQty)}</span>}
                  </td>
                  <td>
                    {row.purchaseOrderCount}
                    {units(row.purchaseOrderCount, row.purchaseOrderQty) && <span className="cell-subtext">{units(row.purchaseOrderCount, row.purchaseOrderQty)}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination page={page} pageSize={pageSize} total={total} onPage={setPage} />
    </>
  );
}
