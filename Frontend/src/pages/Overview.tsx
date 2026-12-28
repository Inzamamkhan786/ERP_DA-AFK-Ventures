import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { useLive } from '../lib/live';
import { formatDateShort } from '../lib/dates';
import { Funnel } from '../components/Funnel';
import { OverviewBacklog } from '../components/OverviewBacklog';
import { OverviewFulfilment } from '../components/OverviewFulfilment';
import { useAuth } from '../auth/AuthContext';
import type { Funnel as FunnelData, PoSummary, Vendor } from '../lib/types';
import '../styles/overview.css';

const icons: Record<string, ReactNode> = {
  items: <path d="M21 8 12 3 3 8l9 5 9-5ZM3 8v8l9 5 9-5V8M12 13v8" />,
  vendors: <path d="M3 21V8l9-5 9 5v13M9 21v-6h6v6M3 21h18" />,
  orders: <path d="M7 3h10a2 2 0 0 1 2 2v16l-3-2-2 2-2-2-2 2-2-2-3 2V5a2 2 0 0 1 2-2Zm1 5h8M8 12h8" />,
  units: <path d="M4 7l8-4 8 4-8 4-8-4Zm0 5 8 4 8-4M4 17l8 4 8-4" />,
};

type StatNote = { note?: string; tone?: 'good' | 'warn' };

function Stat({ icon, label, value, note, tone }: { icon: string; label: string; value: string } & StatNote) {
  return (
    <div className="card overview-metric">
      <div className="overview-metric-text">
        <span className="overview-metric-label">{label}</span>
        <strong className="overview-metric-value">{value}</strong>
        <span className={tone ? `overview-metric-note ${tone}` : 'overview-metric-note'}>{note ?? '\u00a0'}</span>
      </div>
      <span className="overview-metric-icon">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {icons[icon]}
        </svg>
      </span>
    </div>
  );
}

export function Overview() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [items, setItems] = useState<number | null>(null);
  const [vendors, setVendors] = useState<number | null>(null);
  const [orders, setOrders] = useState<PoSummary[] | null>(null);

  // numbers come from the same lists the other pages use; a failure just leaves a dash
  const load = () => {
    api<{ total: number }>('/products?page=1').then((r) => setItems(r.total)).catch(() => {});
    api<{ vendors: Vendor[] }>('/vendors').then((r) => setVendors(r.vendors.filter((v) => v.isActive).length)).catch(() => {});
    api<{ purchaseOrders: PoSummary[] }>('/purchase-orders').then((r) => setOrders(r.purchaseOrders)).catch(() => {});
  };
  useEffect(load, []);
  useLive(load);

  const n = (v: number | null) => (v == null ? '—' : v.toLocaleString('en-IN'));
  const units = orders?.reduce((sum, o) => sum + o.totalQty, 0) ?? null;

  // the pipeline only counts orders that have not fully reached our warehouse yet
  const open = (orders ?? []).filter((o) => o.funnel.received < o.funnel.ordered);
  const pipeline = open.reduce<FunnelData>(
    (sum, o) => {
      for (const k of Object.keys(sum) as (keyof FunnelData)[]) sum[k] += o.funnel[k];
      return sum;
    },
    { ordered: 0, allocated: 0, raised: 0, accepted: 0, dispatched: 0, received: 0, inTransit: 0 },
  );

  const received = units == null ? 0 : units - (pipeline.ordered - pipeline.received);
  const ordersNote: StatNote = !orders?.length ? {}
    : open.length ? { note: `${n(open.length)} not fully received`, tone: 'warn' }
    : { note: 'All fully received', tone: 'good' };
  const unitsNote: StatNote = units
    ? { note: `${n(received)} received (${Math.min(Math.round((received / units) * 100), open.length ? 99 : 100)}%)`, tone: received ? 'good' : undefined }
    : {};

  const pipelinePanel = (
    <section className="card overview-panel overview-pipeline" aria-labelledby="overview-pipeline-title">
      <header className="overview-panel-head">
        <div>
          <h2 id="overview-pipeline-title">Open orders pipeline</h2>
          {orders && <p>{n(open.length)} sales {open.length === 1 ? 'order' : 'orders'} not fully received</p>}
        </div>
      </header>
      {orders && open.length > 0 ? (
        <Funnel data={pipeline} rows />
      ) : (
        <p className="overview-panel-message" role="status">{orders ? 'Nothing open. Every sales order has reached the warehouse.' : 'Loading…'}</p>
      )}
    </section>
  );

  const recentPanel = (
    <section className="card overview-panel overview-recent" aria-labelledby="overview-recent-title">
      <header className="overview-panel-head">
        <div>
          <h2 id="overview-recent-title">Recent sales orders</h2>
          <p>Latest uploaded buyer orders</p>
        </div>
        <Link to="/sales-orders" className="overview-orders-link">
          View all
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M5 12h14m-6-6 6 6-6 6" />
          </svg>
        </Link>
      </header>
      <div className="table-wrap">
        <table className="cards">
          <thead>
            <tr>
              <th>Sales order</th>
              <th>Uploaded</th>
              <th className="overview-number">Items</th>
              <th className="overview-number">Qty</th>
              <th>Assignment</th>
            </tr>
          </thead>
          <tbody>
            {(orders ?? []).slice(0, 5).map((o) => (
              <tr key={o.id} className="row-link" tabIndex={0} role="link" onClick={() => navigate(`/sales-orders/${o.id}`)} onKeyDown={(e) => e.key === 'Enter' && navigate(`/sales-orders/${o.id}`)}>
                <td className="overview-order-id">{o.poNo}</td>
                <td className="muted">{formatDateShort(o.createdAt)}</td>
                <td className="overview-number">{n(o.lineCount)}</td>
                <td className="overview-number">{n(o.totalQty)}</td>
                <td>{o.shortLines ? <span className="badge overview-assignment-pending">{n(o.shortLines)} {o.shortLines === 1 ? 'SKU needs' : 'SKUs need'} vendor</span> : <span className="badge overview-assignment-done">Vendors assigned</span>}</td>
              </tr>
            ))}
            {orders && !orders.length && (
              <tr><td colSpan={5} className="muted">No sales orders yet. Upload one from Sales orders.</td></tr>
            )}
            {!orders && <tr><td colSpan={5} className="muted">Loading orders…</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );

  const fulfilment = <OverviewFulfilment ordered={units} open={pipeline} />;

  return (
    <div className="overview">
      <header className="overview-head">
        <h1>Overview</h1>
        <p>Live purchase order health across open sales orders, vendor POs and warehouse receipts.</p>
      </header>

      <div className="overview-metrics">
        <Stat icon="items" label="Items" value={n(items)} note="SKUs in the catalog" />
        <Stat icon="vendors" label="Active vendors" value={n(vendors)} note="Linked suppliers" />
        <Stat icon="orders" label="Sales orders" value={n(orders?.length ?? null)} {...ordersNote} />
        <Stat icon="units" label="Units ordered" value={n(units)} {...unitsNote} />
      </div>

      {/* the stage chart is for admins; everyone else gets the pipeline beside the snapshot */}
      {user?.role === 'ADMIN' ? (
        <>
          <div className="overview-row overview-row-chart">
            <OverviewBacklog data={orders ? pipeline : null} />
            {fulfilment}
          </div>
          <div className="overview-row overview-row-orders">
            {pipelinePanel}
            {recentPanel}
          </div>
        </>
      ) : (
        <>
          <div className="overview-row overview-row-chart">
            {pipelinePanel}
            {fulfilment}
          </div>
          {recentPanel}
        </>
      )}
    </div>
  );
}
