import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useLive } from '../lib/live';
import { formatDate } from '../lib/dates';
import { useAuth } from '../auth/AuthContext';
import { TableLoading } from '../components/TableFeedback';

type Status = 'STILL_SHORT' | 'PARTLY_SENT' | 'SENT_AGAIN' | 'MADE_UP';
type View = 'open' | 'sent' | 'made-up' | 'all';

interface Shortage {
  id: string;
  status: Status;
  short: number;
  sent: number;
  received: number;
  stillShort: number;
  replacementSent: number;
  replacementReceived: number;
  sku: string;
  asin: string | null;
  title: string | null;
  grn: { id: string; number: string; receivedAt: string };
  dispatch: { id: string; number: string };
  purchaseOrder: { id: string; number: string };
  vendor: { id: string; name: string; warehouseName: string | null };
  salesOrder: { id: string; poNo: string };
}

const LOOK: Record<Status, { label: string; className: string }> = {
  STILL_SHORT: { label: 'Still short', className: 'po-pill po-pill-draft' },
  PARTLY_SENT: { label: 'Partly sent again', className: 'po-pill po-pill-raised' },
  SENT_AGAIN: { label: 'Sent again', className: 'po-pill po-pill-raised' },
  MADE_UP: { label: 'Made up', className: 'po-pill po-pill-accepted' },
};

function followUp(row: Shortage) {
  if (row.status === 'MADE_UP') return `Vendor sent the missing ${row.short} ${row.short === 1 ? 'unit' : 'units'} and they were received.`;
  if (row.status === 'SENT_AGAIN') return `Vendor sent ${row.replacementSent} again. Waiting for GRN.`;
  if (row.status === 'PARTLY_SENT') return `Vendor sent ${row.replacementSent} of ${row.short} again. ${row.stillShort} still short.`;
  return `Vendor still needs to send ${row.stillShort} ${row.stillShort === 1 ? 'unit' : 'units'}.`;
}

export function GrnShortages() {
  const role = useAuth().user?.role;
  const isVendor = role === 'VENDOR';
  const canOpenPo = role !== 'WAREHOUSE' && role !== 'VENDOR';
  const [rows, setRows] = useState<Shortage[] | null>(null);
  const [view, setView] = useState<View>('open');
  const [q, setQ] = useState('');
  const [error, setError] = useState('');

  const load = () =>
    api<{ shortages: Shortage[] }>('/grn-shortages')
      .then((r) => { setRows(r.shortages); setError(''); })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load GRN shortages'));

  useEffect(() => { load(); }, []);
  useLive(load);

  const needle = q.trim().toLowerCase();
  const inView = (row: Shortage, v: View) =>
    v === 'all'
    || (v === 'open' && (row.status === 'STILL_SHORT' || row.status === 'PARTLY_SENT'))
    || (v === 'sent' && row.status === 'SENT_AGAIN')
    || (v === 'made-up' && row.status === 'MADE_UP');

  const shown = useMemo(() => {
    return (rows ?? []).filter((row) =>
      inView(row, view)
      && (!needle || [row.sku, row.asin ?? '', row.title ?? '', row.grn.number, row.dispatch.number, row.purchaseOrder.number, row.vendor.name, row.vendor.warehouseName ?? '', row.salesOrder.poNo]
        .some((v) => v.toLowerCase().includes(needle))),
    );
  }, [rows, view, needle]);

  const countOf = (v: View) => (rows ?? []).filter((row) => inView(row, v)).length;
  const openUnits = (rows ?? []).filter((row) => inView(row, 'open')).reduce((n, row) => n + row.stillShort, 0);
  const tabs: [View, string][] = [['open', 'Still short'], ['sent', 'Sent again'], ['made-up', 'Made up'], ['all', 'All']];

  return (
    <>
      <header className="page-head tone-teal">
        <h1>GRN shortages</h1>
        <p>
          {isVendor
            ? 'Units the warehouse counted short on your GRNs. Send the missing units again on the purchase order.'
            : 'GRNs where the warehouse received fewer units than the vendor sent. Chase the vendor until the missing units are received.'}
        </p>
      </header>

      <div className="tabs" role="tablist">
        {tabs.map(([v, label]) => (
          <button key={v} role="tab" aria-selected={view === v} className={view === v ? 'tab active' : 'tab'} onClick={() => setView(v)}>
            {label}{rows ? ` (${countOf(v)})` : ''}
          </button>
        ))}
      </div>

      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}

      <div className="list-toolbar">
        <span className="muted">
          {rows ? (view === 'open' ? `${openUnits} ${openUnits === 1 ? 'unit' : 'units'} still short` : `${shown.length} ${shown.length === 1 ? 'shortage' : 'shortages'}`) : ''}
        </span>
        <input className="input search-box" type="search" aria-label="Search GRN shortages" placeholder="Search SKU, GRN, vendor or PO" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      {rows === null && !error && <TableLoading label="Loading GRN shortages…" />}
      {rows && !shown.length && (
        <div className="card empty-list" style={{ marginTop: 16 }}>
          {needle ? 'No shortages match your search.' : view === 'open' ? 'No GRN is waiting for missing units.' : 'No GRN shortages in this list.'}
        </div>
      )}

      {!!shown.length && (
        <div className="card table-wrap" style={{ marginTop: 16 }}>
          <table className="dense cards">
            <thead>
              <tr>
                <th>SKU</th>
                {!isVendor && <th>Vendor</th>}
                <th>GRN</th>
                <th>Purchase order</th>
                <th>Sent</th>
                <th>Received</th>
                <th>Short</th>
                <th>Status</th>
                <th>Follow up</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((row) => (
                <tr key={row.id}>
                  <td>
                    <strong>{row.sku}</strong>
                    {row.title && <span className="cell-subtext" title={row.title}>{row.title}</span>}
                  </td>
                  {!isVendor && <td>{row.vendor.warehouseName || row.vendor.name}</td>}
                  <td>
                    <Link className="record-link" to={`/dispatches/${row.dispatch.id}`}>{row.grn.number}</Link>
                    <span className="cell-subtext">{formatDate(row.grn.receivedAt)}</span>
                  </td>
                  <td>
                    {canOpenPo
                      ? <Link className="record-link" to={`/purchase-orders/${row.purchaseOrder.id}`}>{row.purchaseOrder.number}</Link>
                      : row.purchaseOrder.number}
                    <span className="cell-subtext">{row.salesOrder.poNo}</span>
                  </td>
                  <td>{row.sent}</td>
                  <td>{row.received}</td>
                  <td><strong>{row.short}</strong></td>
                  <td><span className={LOOK[row.status].className}>{LOOK[row.status].label}</span></td>
                  <td className="muted">{followUp(row)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
