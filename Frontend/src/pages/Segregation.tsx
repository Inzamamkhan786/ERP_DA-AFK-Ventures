import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { api } from '../lib/api';
import { useLive } from '../lib/live';
import { formatDateOnly } from '../lib/dates';

interface RequestRow {
  id: string;
  requestedQty: number;
  reportedStock: number | null;
  acceptedQty: number | null;
  status: 'PENDING' | 'ACCEPTED' | 'PARTIAL' | 'REJECTED';
  reason: string | null;
  sentAt: string;
  salesOrder: { id?: string; poNo: string; expectedDate: string | null };
  line: { sku: string; title: string | null; asin: string | null; qty: number };
}

interface Notice { id: string; salesOrderId: string; message: string; createdAt: string; readAt: string | null }

/** Turn saved reply notes into a plain sentence for the admin. */
function plainNotice(message: string) {
  const match = message.match(/^(.+) acknowledged ([^:]+): (\d+) of (\d+) requested units(?:; (.+))?$/);
  if (!match) return message;
  const [, vendor, sku, accepted, requested, reason] = match;
  if (accepted === '0') return `${vendor} cannot supply ${sku}${reason ? `. ${reason}` : ''}`;
  if (accepted !== requested) return `${vendor} can supply ${accepted} of ${requested} units for ${sku}${reason ? `. ${reason}` : ''}`;
  return `${vendor} can supply all ${accepted} units for ${sku}`;
}

const REASON_OPTIONS = [
  'Cannot fulfil within the time limit',
  'Not accepting requests right now',
  'Insufficient stock',
  'Other',
] as const;

type VendorPpo = {
  key: string;
  salesOrder: RequestRow['salesOrder'];
  pending: RequestRow[];
  replied: RequestRow[];
  sentAt: string;
};

function groupVendorPpos(requests: RequestRow[]): VendorPpo[] {
  const map = new Map<string, VendorPpo>();
  for (const row of requests) {
    const key = row.salesOrder.id ?? row.salesOrder.poNo;
    const current = map.get(key) ?? {
      key,
      salesOrder: row.salesOrder,
      pending: [],
      replied: [],
      sentAt: row.sentAt,
    };
    if (row.status === 'PENDING') current.pending.push(row);
    else current.replied.push(row);
    if (row.sentAt > current.sentAt) current.sentAt = row.sentAt;
    map.set(key, current);
  }
  return [...map.values()].sort((a, b) => b.sentAt.localeCompare(a.sentAt));
}

export function Segregation({ showRecent = true }: { showRecent?: boolean }) {
  const role = useAuth().user?.role;
  const isVendor = role === 'VENDOR';
  const [requests, setRequests] = useState<RequestRow[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [otherReasons, setOtherReasons] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const unreadNotices = notices.filter((notice) => !notice.readAt);
  const recentReadNotices = notices.filter((notice) => notice.readAt).slice(0, 5);

  const ppos = useMemo(() => groupVendorPpos(requests), [requests]);
  const openPpos = ppos.filter((p) => p.pending.length > 0);
  const closedPpos = ppos.filter((p) => !p.pending.length && p.replied.length > 0).slice(0, 5);

  async function load() {
    try {
      if (isVendor) setRequests((await api<{ requests: RequestRow[] }>('/segregation/mine')).requests);
      else if (role === 'ADMIN') setNotices((await api<{ notifications: Notice[] }>('/segregation/notifications')).notifications);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load Pre Purchase Orders'); }
  }
  useEffect(() => {
    void load();
  }, [role]);
  // new requests and vendor replies arrive immediately (the live module also re-checks every 30 seconds)
  useLive(load);

  function reasonFor(row: RequestRow, acceptedQty: number) {
    if (acceptedQty >= row.requestedQty) return undefined;
    return reasons[row.id] === 'Other' ? otherReasons[row.id] : reasons[row.id] || undefined;
  }

  function rowReady(row: RequestRow) {
    const quantityText = quantities[row.id] ?? '';
    const quantity = quantityText.trim() === '' ? Number.NaN : Number(quantityText);
    const needsReason = quantity < row.requestedQty;
    const missingReason = needsReason && (!reasons[row.id] || (reasons[row.id] === 'Other' && !otherReasons[row.id]?.trim()));
    const invalidQuantity = !Number.isInteger(quantity) || quantity < 0 || quantity > row.requestedQty;
    return { quantity, ready: !invalidQuantity && !missingReason };
  }

  async function respond(row: RequestRow, acceptedQty: number) {
    setBusy(row.id);
    setError('');
    try {
      await api(`/segregation/${row.id}/respond`, {
        method: 'POST',
        body: { acceptedQty, reason: reasonFor(row, acceptedQty) },
      });
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not send your reply'); }
    finally { setBusy(null); }
  }

  async function respondReady(rows: RequestRow[]) {
    const ready = rows.map((row) => ({ row, ...rowReady(row) })).filter((entry) => entry.ready);
    if (!ready.length) return;
    setBusy('batch');
    setError('');
    try {
      for (const entry of ready) {
        await api(`/segregation/${entry.row.id}/respond`, {
          method: 'POST',
          body: { acceptedQty: entry.quantity, reason: reasonFor(entry.row, entry.quantity) },
        });
      }
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not send your replies'); }
    finally { setBusy(null); }
  }

  const skuRow = (row: RequestRow) => {
    if (row.status !== 'PENDING') {
      return (
        <tr key={row.id}>
          <td style={{ fontWeight: 500 }}>
            {row.line.sku}
            {row.line.title && <span className="cell-subtext" title={row.line.title}>{row.line.title}</span>}
          </td>
          <td className="muted">{row.line.asin ?? '—'}</td>
          <td>{row.requestedQty}</td>
          <td className="muted">{row.reportedStock ?? '—'}</td>
          <td>{row.acceptedQty ?? '—'}</td>
          <td><span className="muted">{row.status === 'ACCEPTED' ? 'Confirmed' : row.status === 'PARTIAL' ? 'Partly confirmed' : row.status === 'REJECTED' ? 'Declined' : 'Waiting'}</span></td>
          <td className="muted" colSpan={2}>
            {row.acceptedQty !== null && row.acceptedQty < row.requestedQty && row.reason ? row.reason : '—'}
          </td>
        </tr>
      );
    }

    const quantityText = quantities[row.id] ?? '';
    const quantity = quantityText.trim() === '' ? Number.NaN : Number(quantityText);
    const needsReason = Number.isInteger(quantity) && quantity < row.requestedQty;
    const { ready } = rowReady(row);

    return (
      <tr key={row.id}>
        <td style={{ fontWeight: 500 }}>
          {row.line.sku}
          {row.line.title && <span className="cell-subtext" title={row.line.title}>{row.line.title}</span>}
        </td>
        <td className="muted">{row.line.asin ?? '—'}</td>
        <td>{row.requestedQty}</td>
        <td className="muted">{row.reportedStock ?? '—'}</td>
        <td>
          <input
            className="input"
            style={{ width: 96 }}
            type="number"
            min={0}
            max={row.requestedQty}
            step={1}
            value={quantityText}
            placeholder="Qty"
            aria-label={`Units for ${row.line.sku}`}
            onChange={(event) => setQuantities((current) => ({ ...current, [row.id]: event.target.value }))}
          />
        </td>
        <td>
          {needsReason ? (
            <select
              className="input"
              value={reasons[row.id] || ''}
              onChange={(e) => setReasons({ ...reasons, [row.id]: e.target.value })}
              aria-label={`Reason for ${row.line.sku}`}
            >
              <option value="">Why fewer units?</option>
              {REASON_OPTIONS.map((option) => <option key={option} value={option}>{option}</option>)}
            </select>
          ) : <span className="muted">—</span>}
        </td>
        <td>
          {needsReason && reasons[row.id] === 'Other' ? (
            <input
              className="input"
              maxLength={500}
              value={otherReasons[row.id] || ''}
              placeholder="Explain"
              onChange={(e) => setOtherReasons({ ...otherReasons, [row.id]: e.target.value })}
            />
          ) : null}
        </td>
        <td>
          <button
            className="btn btn-sm"
            type="button"
            disabled={busy !== null || !ready}
            onClick={() => void respond(row, quantity)}
          >
            {busy === row.id ? '…' : quantity === 0 ? 'Decline' : 'Confirm'}
          </button>
        </td>
      </tr>
    );
  };

  const ppoCard = (ppo: VendorPpo, formOpen: boolean) => {
    const readyCount = ppo.pending.filter((row) => rowReady(row).ready).length;
    const expandedOpen = expanded[ppo.key] === true;
    const skuCount = ppo.pending.length + ppo.replied.length;
    return (
      <section className="card ppo-vendor-card" key={ppo.key}>
        <header className="ppo-vendor-card-head">
          <button
            type="button"
            className="ppo-vendor-card-toggle"
            aria-expanded={expandedOpen}
            onClick={() => setExpanded((current) => ({ ...current, [ppo.key]: !expandedOpen }))}
          >
            <span className="ppo-vendor-card-chevron" aria-hidden>{expandedOpen ? '▾' : '▸'}</span>
            <span>
              <h3>Pre Purchase Order · {ppo.salesOrder.poNo}</h3>
              <p className="muted">
                {skuCount} {skuCount === 1 ? 'SKU' : 'SKUs'}
                {ppo.pending.length ? ` · please reply for ${ppo.pending.length} ${ppo.pending.length === 1 ? 'SKU' : 'SKUs'}` : ' · you have replied'}
                {ppo.salesOrder.expectedDate ? ` · due ${formatDateOnly(ppo.salesOrder.expectedDate)}` : ''}
                {!expandedOpen ? (formOpen && ppo.pending.length ? ' · open to reply' : ' · open to view') : ''}
              </p>
            </span>
          </button>
          {expandedOpen && formOpen && readyCount > 0 && (
            <button
              className="btn"
              type="button"
              disabled={busy !== null}
              onClick={() => void respondReady(ppo.pending)}
            >
              {busy === 'batch' ? 'Submitting…' : `Confirm ${readyCount} filled ${readyCount === 1 ? 'SKU' : 'SKUs'}`}
            </button>
          )}
        </header>
        {expandedOpen && (
        <div className="table-wrap">
          <table className="dense cards">
            <thead>
              <tr>
                <th>SKU</th>
                <th>ASIN</th>
                <th>Requested</th>
                <th>Your stock</th>
                <th>{formOpen ? 'Units I can supply' : 'Confirmed'}</th>
                <th>{formOpen ? 'Reason' : 'Status'}</th>
                {formOpen && <th>Note</th>}
                {formOpen && <th>Action</th>}
                {!formOpen && <th colSpan={2}>Note</th>}
              </tr>
            </thead>
            <tbody>
              {[...ppo.pending, ...ppo.replied].map(skuRow)}
            </tbody>
          </table>
        </div>
        )}
      </section>
    );
  };

  return <section className="ppo-page-panel" style={{ marginBottom: 24 }}>
    {error && <div className="alert" style={{ marginBottom: 16 }}>{error}</div>}
    {isVendor ? <>
      <div style={{ display: 'grid', gap: 16 }}>
        {openPpos.map((ppo) => ppoCard(ppo, true))}
        {!openPpos.length && (
          <div className="card empty-list muted ppo-empty">
            No requests waiting. New Pre Purchase Orders will appear here.
          </div>
        )}
        {showRecent && closedPpos.length > 0 && (
          <details style={{ marginTop: 8 }}>
            <summary>Recent requests you replied to ({closedPpos.length})</summary>
            <div style={{ display: 'grid', gap: 14, marginTop: 14 }}>
              {closedPpos.map((ppo) => ppoCard(ppo, false))}
            </div>
          </details>
        )}
      </div>
    </> : role === 'ADMIN' ? <details className="card" style={{ padding: '16px 20px' }}>
      <summary style={{ cursor: 'pointer', fontSize: 20, fontWeight: 600 }}>
        Vendor replies ({unreadNotices.length} unread)
      </summary>
      <div style={{ display: 'grid', gap: 10, marginTop: 16 }}>
        {[...unreadNotices, ...recentReadNotices].map((notice) => <div className="card" key={notice.id} style={{ padding: 18, display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <Link to={`/sales-orders/${notice.salesOrderId}`}>{plainNotice(notice.message)}</Link>
            <div className="muted">{new Date(notice.createdAt).toLocaleString('en-IN')}</div>
          </div>
          {!notice.readAt && <button className="btn btn-quiet btn-sm" onClick={async () => {
            await api(`/segregation/notifications/${notice.id}/read`, { method: 'POST' });
            await load();
            window.dispatchEvent(new Event('acknowledgements-changed'));
          }}>Mark read</button>}
        </div>)}
        {!notices.length && <div className="muted">No vendor replies yet.</div>}
      </div>
    </details> : null}
  </section>;
}
