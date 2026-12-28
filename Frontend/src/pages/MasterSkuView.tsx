import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useLive } from '../lib/live';
import { BackLink } from '../components/BackLink';
import { PoStatus, SoStatus, type PoStatusValue, type SalesOrderStatusValue } from '../components/PoStatus';
import { rupees } from '../lib/items';
import { formatDate, formatDateOnly } from '../lib/dates';

interface SkuRow {
  id: string;
  sku: string;
  size: string | null;
  colour: string | null;
  asin: string | null;
  warehouseQty: number;
  orderedQty: number;
  purchaseOrderQty: number;
  receivedQty: number;
  vendors: { id: string; name: string; whRate: number | null; inventory: number }[];
}

interface StyleRow {
  styleId: string;
  name: string | null;
  colour: string | null;
  vendors: { id: string; name: string }[];
  skus: SkuRow[];
}

interface SalesOrderRow {
  id: string;
  poNo: string;
  status: SalesOrderStatusValue;
  createdAt: string;
  expectedDate: string | null;
  qty: number;
  warehouseReservedQty: number;
  skus: string[];
}

interface PurchaseOrderRow {
  id: string;
  number: string;
  status: PoStatusValue;
  createdAt: string;
  vendor: { id: string; name: string };
  salesOrder: { id: string; poNo: string };
  qty: number;
  received: number;
  outstanding: number;
  skus: string[];
}

interface MasterDetail {
  masterSku: string;
  brand: string | null;
  category: string | null;
  fabric: string | null;
  skuCount: number;
  styleCount: number;
  vendorCount: number;
  warehouseQty: number;
  salesOrderCount: number;
  salesOrderQty: number;
  purchaseOrderCount: number;
  purchaseOrderQty: number;
  receivedQty: number;
  outstandingQty: number;
  vendors: { id: string; name: string; warehouseName: string | null; isActive: boolean; styles: string[]; skuCount: number; stock: number }[];
  salesOrders: SalesOrderRow[];
  purchaseOrders: PurchaseOrderRow[];
  styles: StyleRow[];
}

const TABS = ['vendors', 'sales-orders', 'purchase-orders', 'styles'] as const;
type Tab = (typeof TABS)[number];

export function MasterSkuView() {
  const { masterSku = '' } = useParams();
  // the open tab is kept in the address, so coming back from an order returns to it
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.find((value) => value === params.get('tab')) ?? 'vendors';
  const [detail, setDetail] = useState<MasterDetail | null>(null);
  const [error, setError] = useState('');

  const load = () =>
    api<MasterDetail>(`/products/master-skus/${encodeURIComponent(masterSku)}`)
      .then((r) => { setDetail(r); setError(''); })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load this Master SKU'));

  useEffect(() => { load(); }, [masterSku]);
  useLive(load);

  if (!detail) return error ? <div className="alert">{error}</div> : <div className="splash">Loading…</div>;

  const facts: [string, string][] = [
    ['Brand', detail.brand || '—'],
    ['Category', detail.category || '—'],
    ['Fabric', detail.fabric || '—'],
    ['Styles', String(detail.styleCount)],
    ['SKUs', String(detail.skuCount)],
    ['Vendors', String(detail.vendorCount)],
    ['Warehouse units', String(detail.warehouseQty)],
    ['Sales orders', String(detail.salesOrderCount)],
    ['Ordered units', String(detail.salesOrderQty)],
    ['Purchase orders', String(detail.purchaseOrderCount)],
    ['PO units', String(detail.purchaseOrderQty)],
    ['Received units', String(detail.receivedQty)],
    ['Still to receive', String(detail.outstandingQty)],
  ];

  const tabs: Record<Tab, string> = {
    vendors: `Vendors (${detail.vendors.length})`,
    'sales-orders': `Sales orders (${detail.salesOrders.length})`,
    'purchase-orders': `Purchase orders (${detail.purchaseOrders.length})`,
    styles: `Styles (${detail.styles.length})`,
  };

  return (
    <>
      <BackLink to="/master-skus">Master SKUs</BackLink>
      <header className="page-head tone-green">
        <h1>{detail.masterSku}</h1>
        <p>Vendors, styles, sales orders, and purchase orders for this Master SKU.</p>
      </header>
      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}

      <section className="card record-summary">
        <h2>Master SKU details</h2>
        <dl className="record-facts">
          {facts.map(([label, value]) => (
            <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
          ))}
        </dl>
      </section>

      <div className="tabs" role="tablist" aria-label="Vendors, orders and styles for this Master SKU" style={{ margin: '20px 0 16px' }}>
        {TABS.map((value) => (
          <button key={value} id={`master-tab-${value}`} type="button" role="tab" aria-selected={tab === value} aria-controls="master-tab-panel" className={tab === value ? 'tab active' : 'tab'} onClick={() => setParams(value === 'vendors' ? {} : { tab: value }, { replace: true })}>
            {tabs[value]}
          </button>
        ))}
      </div>

      <section className={tab === 'styles' ? undefined : 'card table-wrap'} id="master-tab-panel" role="tabpanel" aria-labelledby={`master-tab-${tab}`}>
        {tab === 'vendors' && (
          <table className="dense cards">
            <thead>
              <tr>
                <th>Vendor</th>
                <th>Styles they make</th>
                <th>SKUs</th>
                <th>Vendor stock</th>
              </tr>
            </thead>
            <tbody>
              {detail.vendors.map((vendor) => (
                <tr key={vendor.id}>
                  <td>
                    <Link className="record-link" to={`/vendors/${vendor.id}`}>{vendor.warehouseName || vendor.name}</Link>
                    {!vendor.isActive && <span className="cell-subtext">Inactive</span>}
                  </td>
                  <td>{vendor.styles.join(', ')}</td>
                  <td>{vendor.skuCount}</td>
                  <td>{vendor.stock}</td>
                </tr>
              ))}
              {!detail.vendors.length && <tr><td colSpan={4} className="muted">No vendor is linked to this Master SKU.</td></tr>}
            </tbody>
          </table>
        )}

        {tab === 'sales-orders' && (
          <>
          {detail.salesOrderCount > 0 && (
            <p className="muted" style={{ padding: '14px 16px', margin: 0 }}>
              {`${detail.salesOrderCount} sales ${detail.salesOrderCount === 1 ? 'order includes' : 'orders include'} this Master SKU, for ${detail.salesOrderQty.toLocaleString('en-IN')} units.`}
            </p>
          )}
          <table className="dense cards">
            <thead>
              <tr>
                <th>Sales order</th>
                <th>Status</th>
                <th>Expected</th>
                <th>SKUs</th>
                <th>Qty</th>
                <th>From warehouse</th>
              </tr>
            </thead>
            <tbody>
              {detail.salesOrders.map((order) => (
                <tr key={order.id}>
                  <td>
                    <Link className="record-link" to={`/sales-orders/${order.id}`}>{order.poNo}</Link>
                    <span className="cell-subtext">{formatDate(order.createdAt)}</span>
                  </td>
                  <td><SoStatus status={order.status} /></td>
                  <td>{order.expectedDate ? formatDateOnly(order.expectedDate) : '—'}</td>
                  <td>{order.skus.join(', ')}</td>
                  <td>{order.qty}</td>
                  <td>{order.warehouseReservedQty}</td>
                </tr>
              ))}
              {!detail.salesOrders.length && <tr><td colSpan={6} className="muted">No sales order includes this Master SKU.</td></tr>}
            </tbody>
          </table>
          </>
        )}

        {tab === 'purchase-orders' && (
          <>
          {detail.purchaseOrderCount > 0 && (
            <p className="muted" style={{ padding: '14px 16px', margin: 0 }}>
              {`${detail.purchaseOrderCount} purchase ${detail.purchaseOrderCount === 1 ? 'order includes' : 'orders include'} this Master SKU, for ${detail.purchaseOrderQty.toLocaleString('en-IN')} units.`}
            </p>
          )}
          <table className="dense cards">
            <thead>
              <tr>
                <th>Purchase order</th>
                <th>Vendor</th>
                <th>Sales order</th>
                <th>Status</th>
                <th>SKUs</th>
                <th>Qty</th>
                <th>Received</th>
                <th>Still to receive</th>
              </tr>
            </thead>
            <tbody>
              {detail.purchaseOrders.map((po) => (
                <tr key={po.id}>
                  <td>
                    <Link className="record-link" to={`/purchase-orders/${po.id}`}>{po.number}</Link>
                    <span className="cell-subtext">{formatDate(po.createdAt)}</span>
                  </td>
                  <td><Link className="record-link" to={`/vendors/${po.vendor.id}`}>{po.vendor.name}</Link></td>
                  <td><Link className="record-link" to={`/sales-orders/${po.salesOrder.id}`}>{po.salesOrder.poNo}</Link></td>
                  <td><PoStatus status={po.status} /></td>
                  <td>{po.skus.join(', ')}</td>
                  <td>{po.qty}</td>
                  <td>{po.received}</td>
                  <td>{po.outstanding}</td>
                </tr>
              ))}
              {!detail.purchaseOrders.length && <tr><td colSpan={8} className="muted">No purchase order includes this Master SKU.</td></tr>}
            </tbody>
          </table>
          </>
        )}

        {tab === 'styles' && detail.styles.map((style, index) => (
          <section key={style.styleId} className="card table-wrap" style={{ marginTop: index ? 16 : 0 }}>
            <h2 style={{ padding: '16px 16px 0', margin: 0, fontSize: 18 }}>Style {style.styleId}</h2>
            <p className="muted" style={{ padding: '6px 16px 14px', margin: 0 }}>
              {[style.colour, style.vendors.length ? `made by ${style.vendors.map((vendor) => vendor.name).join(', ')}` : 'Sizes under this style'].filter(Boolean).join(' · ')}
            </p>
            <table className="dense cards">
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Size</th>
                  <th>Colour</th>
                  <th>Warehouse</th>
                  <th>Ordered</th>
                  <th>On PO</th>
                  <th>Received</th>
                  <th>Vendors</th>
                </tr>
              </thead>
              <tbody>
                {style.skus.map((sku) => (
                  <tr key={sku.id}>
                    <td>
                      <strong>{sku.sku}</strong>
                      {sku.asin && <span className="cell-subtext">{sku.asin}</span>}
                    </td>
                    <td>{sku.size || '—'}</td>
                    <td>{sku.colour || '—'}</td>
                    <td>{sku.warehouseQty}</td>
                    <td>{sku.orderedQty}</td>
                    <td>{sku.purchaseOrderQty}</td>
                    <td>{sku.receivedQty}</td>
                    <td>
                      {sku.vendors.map((vendor) => (
                        <span key={vendor.id} className="cell-subtext">
                          {vendor.name}{vendor.whRate === null ? '' : ` · ₹${rupees(vendor.whRate)}`} · stock {vendor.inventory}
                        </span>
                      ))}
                      {!sku.vendors.length && '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}
      </section>
    </>
  );
}
