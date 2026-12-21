import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useLive } from '../lib/live';
import { afkProfitPercent, profitOf } from '../lib/items';
import type { ItemUpload, Product } from '../lib/types';
import { ItemForm } from './ItemForm';
import { DeleteItemAction } from './DeleteItemAction';
import { Pagination } from './Pagination';
import '../styles/items.css';

const currency = new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 2,
});
const price = (value: number | string | null) => value == null ? '—' : currency.format(Number(value));

function Profit({ cost, item }: { cost: number | null; item: Product }) {
  const afk = item.afkRate == null ? null : Number(item.afkRate);
  const percent = afkProfitPercent(cost, afk);
  const tone = afk == null || !cost || cost < 0 || afk === cost ? '' : afk > cost ? 'catalog-gain' : 'catalog-loss';
  return <span className={tone}>{percent}</span>;
}

type Offer = Product['vendors'][number];

function activeRate(offer: Offer) {
  const rate = Number(offer.whRate);
  return offer.vendor.isActive && rate > 0 ? rate : null;
}

function ItemDetails({ item, offers, onDeleted }: { item: Product; offers: Offer[]; onDeleted: () => void }) {
  const facts = [
    ['ASIN', item.asin || '—'], ['Marketplace', item.marketplace], ['Master SKU', item.masterSku || '—'], ['MRP', price(item.mrp)],
    ['Category', item.category], ['Brand', item.brand], ['Style ID', item.styleId], ['Fabric', item.fabric],
    ['Colour', item.colour], ['Size', item.size],
  ];
  return (
    <div className="catalog-details">
      <dl className="catalog-facts">
        {facts.map(([label, value]) => value && (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{label === 'Master SKU' && item.masterSku ? <Link className="record-link" to={`/master-skus/${encodeURIComponent(item.masterSku)}`}>{item.masterSku}</Link> : value}</dd>
          </div>
        ))}
      </dl>
      {offers.length ? (
        <table className="catalog-offers" aria-label={`Vendor offers for ${item.sku}`}>
          <thead>
            <tr><th>Vendor</th><th>WH TP</th><th>Profit / unit</th><th>Profit %</th></tr>
          </thead>
          <tbody>
            {offers.map((offer) => {
              const profit = profitOf(offer.whRate, item.afkRate);
              return (
                <tr key={offer.vendor.id}>
                  <td>{offer.vendor.name}{offer.vendor.isActive === false && <span className="muted"> (inactive)</span>}</td>
                  <td data-label="WH TP">{price(offer.whRate)}</td>
                  <td data-label="Profit / unit">{price(profit?.amount ?? null)}</td>
                  <td data-label="Profit %"><Profit item={item} cost={offer.whRate == null ? null : Number(offer.whRate)} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : <p className="muted">No vendors linked to this SKU.</p>}
      <DeleteItemAction item={item} onDeleted={onDeleted} />
    </div>
  );
}

function ItemRow({ item, onEdit, onDeleted }: { item: Product; onEdit: (button: HTMLButtonElement) => void; onDeleted: () => void }) {
  const [open, setOpen] = useState(false);
  const panelId = 'offers-' + item.id;
  // Keep the original vendor order for editing. Show the lowest active rate first in the comparison.
  const offers = [...item.vendors].sort((a, b) => (activeRate(a) ?? Infinity) - (activeRate(b) ?? Infinity));
  const lowest = offers[0] ? activeRate(offers[0]) : null;
  return (
    <tbody className={open ? 'catalog-item is-open' : 'catalog-item'}>
      <tr className="catalog-row" onClick={() => setOpen(!open)}>
        <td className="catalog-name">
          <button type="button" aria-expanded={open} aria-controls={open ? panelId : undefined} title={open ? 'Hide details' : 'Show item and vendor details'}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m9 6 6 6-6 6" />
            </svg>
            <span>
              <strong>{item.name || item.sku}</strong>
              {item.name && <small>{item.sku}</small>}
            </span>
          </button>
        </td>
        <td className="catalog-count" data-label="Vendors">{item.vendors.length}</td>
        <td data-label="AFK TP">{price(item.afkRate)}</td>
        <td data-label="Lowest WH TP">{price(lowest)}</td>
        <td data-label="Best profit"><Profit item={item} cost={lowest} /></td>
        <td className="catalog-edit">
          <button type="button" aria-label={`Edit ${item.sku}`} onClick={(event) => {
            event.stopPropagation();
            onEdit(event.currentTarget);
          }}>Edit</button>
        </td>
      </tr>
      {open && (
        <tr className="catalog-panel" id={panelId}>
          <td colSpan={6}><ItemDetails item={item} offers={offers} onDeleted={onDeleted} /></td>
        </tr>
      )}
    </tbody>
  );
}

interface ItemsResult {
  upload?: ItemUpload;
  total: number;
  pageSize: number;
  products: Product[];
}

/** Shared by the full catalog and the items from one upload. */
export function UploadItems({ id, onLoaded }: { id?: string; onLoaded?: (u: ItemUpload) => void }) {
  const [result, setResult] = useState<ItemsResult | null>(null);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState<Product | null>(null);
  const editTrigger = useRef<HTMLButtonElement | null>(null);
  const [error, setError] = useState('');
  const [deletedSku, setDeletedSku] = useState('');

  useEffect(() => {
    if (!deletedSku) return;
    const timer = setTimeout(() => setDeletedSku(''), 4500);
    return () => clearTimeout(timer);
  }, [deletedSku]);

  // items added or edited by anyone else show up without a refresh
  useLive(() => setRevision((v) => v + 1));

  useEffect(() => {
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const path = id ? `/products/uploads/${id}` : '/products';
        const data = await api<ItemsResult>(`${path}?q=${encodeURIComponent(q)}&page=${page}`);
        if (!current) return;
        if (data.upload) onLoaded?.(data.upload);
        setError('');
        setResult(data);
      } catch (e) {
        if (current) setError(e instanceof Error ? e.message : 'Could not load items.');
      }
    }, q ? 250 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [q, page, id, revision, onLoaded]);

  function closeEditor() {
    setEditing(null);
    requestAnimationFrame(() => editTrigger.current?.focus());
  }

  function itemDeleted(item: Product) {
    setDeletedSku(item.sku);
    setResult((current) => current && ({
      ...current,
      total: current.total - 1,
      products: current.products.filter((product) => product.id !== item.id),
    }));
    if (result?.products.length === 1 && page > 1) setPage(page - 1);
    setRevision((v) => v + 1);
  }

  return (
    <>
      {editing && (
        <section className="catalog-editor">
          <h2>Edit {editing.sku}</h2>
          <ItemForm item={editing} onCancel={closeEditor} onDone={() => {
            closeEditor();
            setRevision((v) => v + 1);
          }} />
        </section>
      )}
      <div hidden={editing !== null}>
        <section className="card catalog" aria-label="Item list">
          <div className="catalog-toolbar">
            <label className="catalog-search">
              <svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" aria-hidden="true">
                <circle cx="10.5" cy="10.5" r="7" /><path d="m16 16 5 5" />
              </svg>
              <input type="search" className="input" aria-label="Search items by name, SKU, ASIN or attributes" placeholder="Search by name, SKU or ASIN" value={q} onChange={(e) => {
                setQ(e.target.value);
                setPage(1);
              }} />
            </label>
            <span role="status">{result && !error && `${result.total.toLocaleString('en-IN')} ${result.total === 1 ? 'item' : 'items'}`}</span>
          </div>
          {error ? (
            <div className="alert" role="alert">{error}</div>
          ) : !result ? (
            <p className="catalog-empty" role="status">Loading items…</p>
          ) : !result.products.length ? (
            <p className="catalog-empty">{q ? 'No matching items.' : id ? 'No items remain in this upload.' : 'No items yet.'}</p>
          ) : (
            <table className="catalog-table" aria-label="Items and pricing">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="catalog-count">Vendors</th>
                  <th title="Selling rate before GST">AFK TP</th>
                  <th title="Lowest positive purchase rate from active vendors">Lowest WH TP</th>
                  <th title="Profit percentage at the lowest active vendor rate">Best profit</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              {result.products.map((item) => (
                <ItemRow key={item.id} item={item} onDeleted={() => itemDeleted(item)} onEdit={(button) => {
                  editTrigger.current = button;
                  setEditing(item);
                }} />
              ))}
            </table>
          )}
        </section>
        {result && !error && <div className="catalog-pagination"><Pagination page={page} pageSize={result.pageSize} total={result.total} onPage={setPage} /></div>}
        {deletedSku && <div className="catalog-deleted" role="status">Deleted <strong>{deletedSku}</strong>.</div>}
      </div>
    </>
  );
}
