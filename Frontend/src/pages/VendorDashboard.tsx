import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useLive } from '../lib/live';
import { formatDateOnly } from '../lib/dates';
import '../styles/vendor-dashboard.css';

const RANGES = ['7D', '30D', '90D', '1Y'] as const;
type Range = typeof RANGES[number];

interface Metric {
  current: number;
  previous: number;
  trend: number[];
}

const STATUS = {
  RAISED: { label: 'Awaiting acceptance', tone: 'warning' },
  ACCEPTED: { label: 'Accepted', tone: 'primary' },
  PART_RECEIVED: { label: 'Partly received', tone: 'secondary' },
  RECEIVED: { label: 'Received', tone: 'success' },
  OVERDUE: { label: 'Past expected delivery', tone: 'danger' },
} as const;

interface Analytics {
  period: { start: string; end: string; previousStart: string; previousEnd: string };
  metrics: { orderValue: Metric; receivedValue: Metric; orderedUnits: Metric; receivedUnits: Metric };
  trend: { date: string; label: string; orderValue: number; receivedValue: number }[];
  status: { status: keyof typeof STATUS; count: number }[];
  skus: { sku: string; name: string | null; ordered: number; received: number }[];
  stock: { listed: number; low: number; out: number; unreported: number };
  valuation: { unpricedOrderedUnits: number; unpricedReceivedUnits: number };
}

const number = new Intl.NumberFormat('en-IN');
const axisNumber = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat('en-IN', { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' });
const tooltipStyle = { background: 'var(--bg-card)', border: '1px solid var(--border-default)', borderRadius: 4, color: 'var(--text-main)' };
const tickStyle = { fill: 'var(--text-secondary)', fontSize: 11 };
const ORDER_COLOR = 'var(--chart-primary)';
const RECEIVED_COLOR = 'var(--chart-received)';

type LoadState = { range: Range; attempt: number; data: Analytics } | { range: Range; attempt: number; error: string };

function periodText(start: string, end: string) {
  return `${formatDateOnly(start)} – ${formatDateOnly(end)}`;
}

function amountTick(value: number) {
  const magnitude = Math.abs(value);
  if (magnitude >= 10_000_000) return `₹${axisNumber.format(value / 10_000_000)}Cr`;
  if (magnitude >= 100_000) return `₹${axisNumber.format(value / 100_000)}L`;
  if (magnitude >= 1_000) return `₹${axisNumber.format(value / 1_000)}k`;
  return `₹${axisNumber.format(value)}`;
}

export function VendorDashboard() {
  const [range, setRange] = useState<Range>('30D');
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<LoadState | null>(null);
  const current = load?.range === range && load.attempt === attempt ? load : null;
  const data = current && 'data' in current ? current.data : null;

  useEffect(() => {
    let active = true;
    api<Analytics>(`/vendor-analytics?range=${range}`)
      .then((data) => { if (active) setLoad({ range, attempt, data }); })
      .catch((err: unknown) => {
        if (active) setLoad({ range, attempt, error: err instanceof Error ? err.message : 'Could not load your overview.' });
      });
    return () => { active = false; };
  }, [range, attempt]);

  // quiet reload of the figures being shown whenever something changes
  useLive(() => api<Analytics>(`/vendor-analytics?range=${range}`).then((fresh) => setLoad({ range, attempt, data: fresh })).catch(() => {}));

  return (
    <div className="vendor-dashboard">
      <header className="vendor-dashboard-heading">
        <div>
          <h1>Overview</h1>
          <p>{data ? periodText(data.period.start, data.period.end) : 'Purchase orders and warehouse receipts'}</p>
        </div>
        <div className="vendor-dashboard-period" role="group" aria-label="Reporting period">
          {RANGES.map((option) => (
            <button key={option} type="button" aria-pressed={range === option} onClick={() => setRange(option)}>{option}</button>
          ))}
        </div>
      </header>
      {!current && <DashboardSkeleton />}
      {current && 'error' in current && (
        <div className="vendor-dashboard-error" role="alert">
          <div><strong>Overview unavailable</strong><p>{current.error}</p></div>
          <button className="btn btn-quiet" type="button" onClick={() => setAttempt((value) => value + 1)}>Retry</button>
        </div>
      )}
      {data && <DashboardContent data={data} />}
    </div>
  );
}

function DashboardContent({ data }: { data: Analytics }) {
  const prior = periodText(data.period.previousStart, data.period.previousEnd);
  const missing = data.valuation.unpricedOrderedUnits + data.valuation.unpricedReceivedUnits;

  return (
    <>
      <section className="vendor-dashboard-kpis" aria-label="Period totals">
        <Kpi label="Purchase order value" metric={data.metrics.orderValue} format={rupees} color={ORDER_COLOR} prior={prior} />
        <Kpi label="Received goods value" metric={data.metrics.receivedValue} format={rupees} color={RECEIVED_COLOR} prior={prior} />
        <Kpi label="Units ordered" metric={data.metrics.orderedUnits} format={number} color={ORDER_COLOR} prior={prior} />
        <Kpi label="Units received" metric={data.metrics.receivedUnits} format={number} color={RECEIVED_COLOR} prior={prior} />
      </section>

      <div className="vendor-dashboard-grid">
        <Panel title="Order and receipt value" detail="POs raised and goods received, at vendor rates before GST">
          <ValueChart rows={data.trend} />
          {missing > 0 && <p className="vendor-dashboard-note">Values exclude {number.format(data.valuation.unpricedOrderedUnits)} ordered and {number.format(data.valuation.unpricedReceivedUnits)} received units with no rate.</p>}
        </Panel>
        <Panel title="Purchase order status" detail="Current status of POs raised in this period" action={<Link to="/purchase-orders">View orders</Link>}>
          <StatusChart rows={data.status} />
        </Panel>
        <Panel title="Top SKUs by units received" detail="Order and warehouse receipt quantities in this period">
          <SkuChart rows={data.skus} />
        </Panel>
        <Panel title="Stock snapshot" detail="Latest stock reports across linked SKUs" action={<Link to="/stock">Update stock</Link>}>
          <StockSnapshot stock={data.stock} />
        </Panel>
      </div>
    </>
  );
}

function Kpi({ label, metric, format, color, prior }: { label: string; metric: Metric; format: Intl.NumberFormat; color: string; prior: string }) {
  const change = metric.previous ? (metric.current - metric.previous) / metric.previous : 0;
  const newMetric = metric.previous === 0 && metric.current > 0;
  const tone = change > 0 || newMetric ? 'success' : change < 0 ? 'danger' : 'neutral';
  const trend = metric.trend.map((value, index) => ({ index, value }));

  return (
    <article className="vendor-dashboard-kpi" data-series={color === RECEIVED_COLOR ? 'receipt' : 'order'}>
      <h2>{label}</h2>
      <div className="vendor-dashboard-kpi-value">{format.format(metric.current)}</div>
      <div className="vendor-dashboard-kpi-footer">
        <div className="vendor-dashboard-comparison" title={`Previous period ${prior}`}>
          <span className={`vendor-dashboard-delta ${tone}`}>{newMetric ? 'New' : percent.format(change)}</span>
          <span>vs prior period</span>
        </div>
        <div className="vendor-dashboard-spark" aria-hidden="true">
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <LineChart data={trend} accessibilityLayer={false} margin={{ top: 4, bottom: 4, left: 2, right: 2 }}>
              <Line type="linear" dataKey="value" stroke={color} strokeWidth={1.5} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>
    </article>
  );
}

function Panel({ title, detail, action, children }: { title: string; detail: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="vendor-dashboard-panel">
      <header className="vendor-dashboard-panel-head">
        <div><h2>{title}</h2><p>{detail}</p></div>
        {action}
      </header>
      {children}
    </section>
  );
}

const SERIES = {
  orderValue: { name: 'PO value', color: ORDER_COLOR, tone: 'primary' },
  receivedValue: { name: 'Received value', color: RECEIVED_COLOR, tone: 'success' },
} as const;
type ValueSeries = keyof typeof SERIES;

function ValueChart({ rows }: { rows: Analytics['trend'] }) {
  const [visible, setVisible] = useState<ValueSeries[]>(['orderValue', 'receivedValue']);
  const series = Object.keys(SERIES) as ValueSeries[];
  if (!rows.some((row) => row.orderValue || row.receivedValue)) return <div className="vendor-dashboard-empty">No priced order or receipt activity in this period.</div>;

  function toggle(key: ValueSeries) {
    setVisible((selected) => selected.includes(key) ? selected.filter((item) => item !== key) : [...selected, key]);
  }

  return (
    <>
      <div className="vendor-dashboard-legend" role="group" aria-label="Value chart series">
        {series.map((key) => (
          <button key={key} type="button" aria-pressed={visible.includes(key)} disabled={visible.length === 1 && visible.includes(key)} onClick={() => toggle(key)}>
            <i className={`vendor-dashboard-line-key ${SERIES[key].tone}`} aria-hidden="true" />{SERIES[key].name}
          </button>
        ))}
      </div>
      <div className="vendor-dashboard-value-chart" role="group" aria-label="Chart of purchase order value and received goods value">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <LineChart data={rows} margin={{ top: 8, right: 12, bottom: 2, left: 4 }}>
            <CartesianGrid stroke="var(--border-default)" strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="label" tick={tickStyle} tickLine={false} axisLine={{ stroke: 'var(--border-default)' }} minTickGap={28} tickMargin={8} />
            <YAxis tick={tickStyle} tickLine={false} axisLine={false} tickFormatter={amountTick} width={64} />
            <Tooltip contentStyle={tooltipStyle} labelStyle={{ color: 'var(--text-main)' }} itemStyle={{ color: 'var(--text-main)' }} formatter={(value) => rupees.format(Number(value))} />
            {visible.map((key) => (
              <Line key={key} type="linear" dataKey={key} name={SERIES[key].name}
                stroke={SERIES[key].color} strokeWidth={2.5}
                strokeDasharray={key === 'receivedValue' ? '6 4' : undefined}
                dot={false} isAnimationActive={false} />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <details className="vendor-dashboard-data">
        <summary>View values</summary>
        <div className="vendor-dashboard-table">
          <table>
            <thead><tr><th scope="col">Period start</th><th scope="col">PO value</th><th scope="col">Received value</th></tr></thead>
            <tbody>{rows.map((row) => <tr key={row.date}><th scope="row">{formatDateOnly(row.date)}</th><td>{rupees.format(row.orderValue)}</td><td>{rupees.format(row.receivedValue)}</td></tr>)}</tbody>
          </table>
        </div>
      </details>
    </>
  );
}

function StatusChart({ rows }: { rows: Analytics['status'] }) {
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  if (!total) return <div className="vendor-dashboard-empty">No purchase orders were raised in this period.</div>;

  return (
    <>
      <p className="vendor-dashboard-total"><strong>{number.format(total)}</strong> purchase {total === 1 ? 'order' : 'orders'}</p>
      <div className="vendor-dashboard-stack" aria-hidden="true">
        {rows.filter((row) => row.count > 0).map((row) => (
          <span key={row.status} className={`vendor-dashboard-swatch ${STATUS[row.status].tone}`} style={{ flexGrow: row.count }} title={`${STATUS[row.status].label} · ${number.format(row.count)}`}>
            {row.count / total >= 0.18 ? number.format(row.count) : null}
          </span>
        ))}
      </div>
      <ul className="vendor-dashboard-status-list">
        {rows.map((row) => (
          <li key={row.status}>
            <span><i className={`vendor-dashboard-swatch ${STATUS[row.status].tone}`} />{STATUS[row.status].label}</span>
            <strong>{number.format(row.count)}</strong>
          </li>
        ))}
      </ul>
    </>
  );
}

function SkuChart({ rows }: { rows: Analytics['skus'] }) {
  if (!rows.length) return <div className="vendor-dashboard-empty">No SKU activity in this period.</div>;

  return (
    <>
      <div className="vendor-dashboard-legend vendor-dashboard-static-legend" aria-hidden="true">
        <span><i className="vendor-dashboard-swatch primary" />Ordered</span>
        <span><i className="vendor-dashboard-swatch success" />Received</span>
      </div>
      <div className="vendor-dashboard-sku-chart" style={{ height: 38 * rows.length + 34 }} role="group" aria-label="Top SKU chart of ordered and received quantities">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <BarChart data={rows} layout="vertical" margin={{ top: 2, right: 14, bottom: 2, left: 0 }}>
            <CartesianGrid stroke="var(--border-default)" strokeDasharray="3 3" horizontal={false} />
            <XAxis type="number" tick={tickStyle} tickLine={false} axisLine={false} allowDecimals={false} />
            <YAxis type="category" dataKey="sku" tick={tickStyle} tickLine={false} axisLine={false} width={120} tickFormatter={(value: string) => value.length > 17 ? `${value.slice(0, 16)}…` : value} />
            <Tooltip formatter={(value) => number.format(Number(value))} contentStyle={tooltipStyle} itemStyle={{ color: 'var(--text-main)' }} cursor={{ fill: 'var(--bg-hover)' }} />
            <Bar dataKey="ordered" name="Ordered" fill={ORDER_COLOR} barSize={8} isAnimationActive={false} />
            <Bar dataKey="received" name="Received" fill={RECEIVED_COLOR} barSize={8} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <details className="vendor-dashboard-data">
        <summary>View quantities</summary>
        <div className="vendor-dashboard-table">
          <table>
            <thead><tr><th scope="col">SKU</th><th scope="col">Ordered</th><th scope="col">Received</th></tr></thead>
            <tbody>{rows.map((row) => <tr key={row.sku}><th scope="row">{row.sku}{row.name && <small>{row.name}</small>}</th><td>{number.format(row.ordered)}</td><td>{number.format(row.received)}</td></tr>)}</tbody>
          </table>
        </div>
      </details>
    </>
  );
}

function StockSnapshot({ stock }: { stock: Analytics['stock'] }) {
  if (!stock.listed) return <div className="vendor-dashboard-empty">No SKUs are linked to your vendor account.</div>;
  const rows = [
    { label: 'In stock', detail: 'More than 10 units', count: stock.listed - stock.low - stock.out - stock.unreported, tone: 'success' },
    { label: 'Low stock', detail: '1–10 units', count: stock.low, tone: 'warning' },
    { label: 'Out of stock', detail: '0 units reported', count: stock.out, tone: 'danger' },
    { label: 'Unreported', detail: 'Waiting for first report', count: stock.unreported, tone: 'muted' },
  ];

  return (
    <ul className="vendor-dashboard-stock-list">
      {rows.map((row) => (
        <li key={row.label}>
          <div><strong>{row.label}</strong><small>{row.detail}</small></div>
          <span className="vendor-dashboard-stock-track" aria-hidden="true">
            <i className={`vendor-dashboard-swatch ${row.tone}`} style={{ width: `${(row.count / stock.listed) * 100}%` }} />
          </span>
          <strong>{number.format(row.count)}</strong>
        </li>
      ))}
    </ul>
  );
}

function DashboardSkeleton() {
  return (
    <div className="vendor-dashboard-loading" role="status">
      <span className="vendor-dashboard-sr">Loading vendor overview…</span>
      <div className="vendor-dashboard-kpis" aria-hidden="true">
        {RANGES.map((range) => <div className="vendor-dashboard-kpi vendor-dashboard-placeholder" key={range}><i /><b /><i /></div>)}
      </div>
      <div className="vendor-dashboard-grid" aria-hidden="true">
        <div className="vendor-dashboard-panel vendor-dashboard-placeholder"><i /><b className="block" /></div>
        <div className="vendor-dashboard-panel vendor-dashboard-placeholder"><i /><b className="block" /></div>
      </div>
    </div>
  );
}
