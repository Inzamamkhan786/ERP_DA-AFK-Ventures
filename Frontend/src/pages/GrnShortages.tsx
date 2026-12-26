import { Fragment, useEffect, useMemo, useState } from 'react';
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

interface PoGroup {
  id: string;
  purchaseOrder: Shortage['purchaseOrder'];
  salesOrder: Shortage['salesOrder'];
  vendor: Shortage['vendor'];
  rows: Shortage[];
  sent: number;
  received: number;
  short: number;
  stillShort: number;
  replacementSent: number;
  status: Status;
}

function groupStatus(rows: Shortage[]): Status {
  if (rows.some((row) => row.status === 'STILL_SHORT' || row.status === 'PARTLY_SENT')) {
    return rows.some((row) => row.replacementSent > 0) ? 'PARTLY_SENT' : 'STILL_SHORT';
  }
  if (rows.some((row) => row.status === 'SENT_AGAIN')) return 'SENT_AGAIN';
  return 'MADE_UP';
}

function groupByPo(rows: Shortage[]): PoGroup[] {
  const groups = new Map<string, Shortage[]>();
  for (const row of rows) {
    const list = groups.get(row.purchaseOrder.id) ?? [];
    list.push(row);
    groups.set(row.purchaseOrder.id, list);
  }
  return [...groups.entries()].map(([id, list]) => ({
    id,
    purchaseOrder: list[0].purchaseOrder,
    salesOrder: list[0].salesOrder,
    vendor: list[0].vendor,
    rows: list,
    sent: list.reduce((n, row) => n + row.sent, 0),
    received: list.reduce((n, row) => n + row.received, 0),
    short: list.reduce((n, row) => n + row.short, 0),
    stillShort: list.reduce((n, row) => n + row.stillShort, 0),
    replacementSent: list.reduce((n, row) => n + row.replacementSent, 0),
    status: groupStatus(list),
  }));
}

function groupFollowUp(group: PoGroup) {
  const skus = `${group.rows.length} ${group.rows.length === 1 ? 'SKU' : 'SKUs'}`;
  if (group.status === 'MADE_UP') return `The missing ${group.short} ${group.short === 1 ? 'unit' : 'units'} on ${skus} ${group.short === 1 ? 'was' : 'were'} sent again and received.`;
  if (group.status === 'SENT_AGAIN') return `Vendor sent ${group.replacementSent} again. Waiting for GRN.`;
  if (group.status === 'PARTLY_SENT') return `Vendor sent ${group.replacementSent} of ${group.short} again. ${group.stillShort} still short.`;
  return `Vendor still needs to send ${group.stillShort} ${group.stillShort === 1 ? 'unit' : 'units'}.`;
}

export function GrnShortages() {
  const role = useAuth().user?.role;
  const isVendor = role === 'VENDOR';
  const canOpenPo = role !== 'WAREHOUSE' && role !== 'VENDOR';
  const [rows, setRows] = useState<Shortage[] | null>(null);
  const [view, setView] = useState<View>('open');
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const [open, setOpen] = useState<Set<string>>(new Set());

  const toggle = (id: string) => setOpen((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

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
    const all = rows ?? [];
    const matches = (row: Shortage) => !needle || [row.sku, row.asin ?? '', row.title ?? '', row.grn.number, row.dispatch.number, row.purchaseOrder.number, row.vendor.name, row.vendor.warehouseName ?? '', row.salesOrder.poNo]
      .some((v) => v.toLowerCase().includes(needle));
    const matchedPos = new Set(all.filter((row) => inView(row, view) && matches(row)).map((row) => row.purchaseOrder.id));
    return groupByPo(all.filter((row) => inView(row, view) && matchedPos.has(row.purchaseOrder.id)));
  }, [rows, view, needle]);

  const countOf = (v: View) => groupByPo((rows ?? []).filter((row) => inView(row, v))).length;
  const columnCount = isVendor ? 8 : 9;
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
          {rows ? (view === 'open' ? `${openUnits} ${openUnits === 1 ? 'unit' : 'units'} still short` : `${shown.length} ${shown.length === 1 ? 'purchase order' : 'purchase orders'}`) : ''}
        </span>
        <input className="input search-box" type="search" aria-label="Search GRN shortages" placeholder="Search SKU, GRN, vendor or PO" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      {rows === null && !error && <TableLoading label="Loading GRN shortages…" />}
      {rows && !shown.length && (
        <div className="card empty-list" style={{ marginTop: 16 }}>
          {needle ? 'No purchase orders match your search.' : view === 'open' ? 'No GRN is waiting for missing units.' : 'No GRN shortages in this list.'}
        </div>
      )}

      {!!shown.length && (
        <div className="card table-wrap" style={{ marginTop: 16 }}>
          <table className="dense cards shortage-table">
            <thead>
              <tr>
                <th>Purchase order</th>
                {!isVendor && <th>Vendor</th>}
                <th>SKUs</th>
                <th>Sent</th>
                <th>Received</th>
                <th>Short</th>
                <th>Still short</th>
                <th>Status</th>
                <th>Follow up</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((group) => {
                const expanded = open.has(group.id);
                const grns = [...new Map(group.rows.map((row) => [row.grn.id, row.grn])).values()];
                return (
                  <Fragment key={group.id}>
                    <tr>
                      <td data-label="Purchase order">
                        <button type="button" className="table-action" aria-expanded={expanded} onClick={() => toggle(group.id)} style={{ textAlign: 'left' }}>
                          {expanded ? '−' : '+'} {group.purchaseOrder.number}
                        </button>
                        <span className="cell-subtext">{group.salesOrder.poNo}</span>
                        {canOpenPo && <Link className="record-link cell-subtext" to={`/purchase-orders/${group.purchaseOrder.id}`}>Open purchase order</Link>}
                        <span className="cell-subtext">
                          {grns.map((grn, index) => (
                            <span key={grn.id}>
                              {index > 0 && ', '}
                              <Link className="record-link" to={`/dispatches/${group.rows.find((row) => row.grn.id === grn.id)!.dispatch.id}`}>{grn.number}</Link>
                            </span>
                          ))}
                        </span>
                      </td>
                      {!isVendor && <td>{group.vendor.warehouseName || group.vendor.name}</td>}
                      <td>{group.rows.length}</td>
                      <td>{group.sent}</td>
                      <td>{group.received}</td>
                      <td><strong>{group.short}</strong></td>
                      <td>{group.stillShort ? <strong className="short-qty">{group.stillShort}</strong> : <span className="muted">0</span>}</td>
                      <td><span className={LOOK[group.status].className}>{LOOK[group.status].label}</span></td>
                      <td className="muted">{groupFollowUp(group)}</td>
                    </tr>
                    {expanded && (
                      <tr>
                        <td colSpan={columnCount} className="shortage-detail-cell" style={{ background: 'var(--bg-hover, transparent)' }}>
                          <table className="dense cards shortage-details">
                            <thead>
                              <tr>
                                <th>SKU</th>
                                <th>GRN</th>
                                <th>Sent</th>
                                <th>Received</th>
                                <th>Short</th>
                                <th>Still short</th>
                                <th>Status</th>
                                <th>Follow up</th>
                              </tr>
                            </thead>
                            <tbody>
                              {group.rows.map((row) => (
                                <tr key={row.id}>
                                  <td data-label="SKU">
                                    <strong>{row.sku}</strong>
                                    {row.title && <span className="cell-subtext" title={row.title}>{row.title}</span>}
                                  </td>
                                  <td data-label="GRN">
                                    <Link className="record-link" to={`/dispatches/${row.dispatch.id}`}>{row.grn.number}</Link>
                                    <span className="cell-subtext">{formatDate(row.grn.receivedAt)}</span>
                                  </td>
                                  <td data-label="Sent">{row.sent}</td>
                                  <td data-label="Received">{row.received}</td>
                                  <td data-label="Short"><strong>{row.short}</strong></td>
                                  <td data-label="Still short">{row.stillShort ? <strong className="short-qty">{row.stillShort}</strong> : <span className="muted">0</span>}</td>
                                  <td data-label="Status"><span className={LOOK[row.status].className}>{LOOK[row.status].label}</span></td>
                                  <td data-label="Follow up" className="muted">{followUp(row)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
