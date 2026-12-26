import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { BackLink } from '../components/BackLink';
import { profitOf, rupees } from '../lib/items';
import type { Product, Vendor } from '../lib/types';
import { Pagination } from '../components/Pagination';

type VendorItem = Product & { position: number; whRate: string | null };

export function VendorView() {
  const { id } = useParams();
  const [vendor, setVendor] = useState<Vendor | null>(null);
  const [items, setItems] = useState<VendorItem[]>([]);
  const [total, setTotal] = useState(0);
  const [pageSize, setPageSize] = useState(100);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const t = setTimeout(
      () =>
        api<{ vendor: Vendor; total: number; pageSize: number; items: VendorItem[] }>(`/vendors/${id}?q=${encodeURIComponent(q)}&page=${page}`)
          .then((r) => {
            setVendor(r.vendor);
            setItems(r.items);
            setTotal(r.total);
            setPageSize(r.pageSize);
          })
          .catch((e) => setError(e.message)),
      250,
    );
    return () => clearTimeout(t);
  }, [id, q, page]);

  const details: [string, string | null | undefined][] = vendor
    ? [
        ['Warehouse', vendor.warehouseName],
        ['Address', vendor.address],
        ['GSTIN', vendor.gstin],
        ['GST %', vendor.gstPercent ? `${Number(vendor.gstPercent)}%` : null],
        ['TAT', vendor.tatDays === null ? null : `${vendor.tatDays} ${vendor.tatDays === 1 ? 'day' : 'days'}`],
        ['Category', vendor.category?.name],
        ['Marketplace', vendor.marketplace?.name],
        ['PO channel', vendor.poChannel?.name],
        ['Phone', vendor.phone],
      ]
    : [];

  return (
    <>
      <BackLink to="/vendors">Vendors</BackLink>
      <header className="page-head tone-amber">
        <h1>{vendor?.name ?? 'Vendor'}</h1>
        <p>SKUs assigned to this vendor.</p>
      </header>
      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}

      {vendor && (
        <section className="card record-summary">
          <h2>Vendor details</h2>
          <dl className="record-facts">
            {details.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value || '—'}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '0 0 12px', gap: 16 }}>
        <span className="muted">{total.toLocaleString()} SKUs</span>
        <input className="input search-box" placeholder="Search SKU, name or ASIN" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
      </div>

      <div className="card table-wrap">
        <table className="dense cards">
          <thead>
            <tr>
              <th>Item SKU</th>
              <th>Item name</th>
              <th>ASIN</th>
              <th>Master SKU</th>
              <th>MRP</th>
              <th>Wh TP</th>
              <th>AFK TP</th>
              <th>Profit</th>
              <th>Profit %</th>
              <th>Priority</th>
            </tr>
          </thead>
          <tbody>
            {items.map((p) => {
              const pr = profitOf(p.whRate, p.afkRate);
              return (
                <tr key={p.id}>
                  <td>{p.sku}</td>
                  <td className="muted" title={p.name ?? undefined} style={{ maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {p.name ?? '—'}
                  </td>
                  <td className="muted">{p.asin ?? '—'}</td>
                  <td className="muted">{p.masterSku ?? '—'}</td>
                  <td>{p.mrp ?? '—'}</td>
                  <td>{p.whRate ?? '—'}</td>
                  <td>{p.afkRate ?? '—'}</td>
                  <td>{pr ? rupees(pr.amount) : '—'}</td>
                  <td>{pr?.percent != null ? `${pr.percent.toFixed(2)}%` : '—'}</td>
                  <td>{p.position === 1 ? <span className="badge badge-accent">Vendor 1</span> : <span className="muted">Vendor {p.position}</span>}</td>
                </tr>
              );
            })}
            {!items.length && (
              <tr>
                  <td colSpan={10} className="muted">
                  {q ? 'No SKUs match your search.' : 'No SKUs are assigned to this vendor yet.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <Pagination page={page} pageSize={pageSize} total={total} onPage={setPage} />
    </>
  );
}
