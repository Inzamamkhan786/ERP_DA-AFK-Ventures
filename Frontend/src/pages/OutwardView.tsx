import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useLive } from '../lib/live';
import { formatDate, formatDateTime } from '../lib/dates';
import { useAuth } from '../auth/AuthContext';
import { BackLink } from '../components/BackLink';

interface Outward {
  id: string;
  number: string;
  challanNo: string | null;
  vehicleNo: string | null;
  note: string | null;
  sentAt: string;
  salesOrder: { id: string; poNo: string };
  units: number;
  lines: {
    id: string;
    lineId: string;
    sku: string;
    asin: string | null;
    title: string | null;
    ordered: number;
    qty: number;
  }[];
}

export function OutwardView() {
  const { id } = useParams();
  const role = useAuth().user?.role;
  const [o, setO] = useState<Outward | null>(null);
  const [error, setError] = useState('');

  const load = () =>
    api<{ outward: Outward }>(`/outwards/${id}`)
      .then((r) => { setO(r.outward); setError(''); })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load outward GRN'));

  useEffect(() => { load(); }, [id]);
  useLive(load);

  if (!o) return error ? <div className="alert">{error}</div> : <div className="splash">Loading…</div>;

  const facts: [string, ReactNode][] = [
    ['To', 'Cocoblue'],
    ['From', 'DA AFK main warehouse'],
    ['Sales order', role === 'WAREHOUSE' ? o.salesOrder.poNo : <Link to={`/sales-orders/${o.salesOrder.id}`}>{o.salesOrder.poNo}</Link>],
    ['Challan / invoice no.', o.challanNo],
    ['Vehicle / LR', o.vehicleNo],
    ['Sent', formatDateTime(o.sentAt)],
    ['Note', o.note],
  ];

  return (
    <>
      <BackLink to="/outwards">Outward</BackLink>
      <header className="page-head tone-teal">
        <h1 className="po-title">
          {o.number}
          <span className="po-pill po-pill-accepted" style={{ marginLeft: 10 }}>Shared to Cocoblue</span>
        </h1>
        <p>
          {o.lines.length} {o.lines.length === 1 ? 'SKU' : 'SKUs'} · {o.units} units · {formatDate(o.sentAt)}
        </p>
      </header>

      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}

      <div className="card po-facts">
        {facts.filter(([, value]) => value).map(([label, value]) => (
          <div key={label}>
            <div className="po-fact-label">{label}</div>
            <div>{value}</div>
          </div>
        ))}
      </div>

      <div className="card table-wrap" style={{ marginTop: 24 }}>
        <table className="dense cards">
          <thead>
            <tr>
              <th>SKU</th>
              <th>ASIN</th>
              <th>Item name</th>
              <th>SO qty</th>
              <th>Shared</th>
            </tr>
          </thead>
          <tbody>
            {o.lines.map((l) => (
              <tr key={l.id}>
                <td style={{ fontWeight: 500 }}>{l.sku}</td>
                <td className="muted">{l.asin ?? '—'}</td>
                <td className="muted" title={l.title ?? undefined} style={{ maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis' }}>{l.title ?? '—'}</td>
                <td>{l.ordered}</td>
                <td>{l.qty}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card po-totals">
        <div>
          <span>Units shared</span>
          <strong>{o.units}</strong>
        </div>
      </div>
    </>
  );
}
