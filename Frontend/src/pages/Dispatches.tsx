import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, downloadFile } from '../lib/api';
import { useLive } from '../lib/live';
import { formatDate } from '../lib/dates';
import { useAuth } from '../auth/AuthContext';
import { DispatchStatus, type DispatchStatusValue } from '../components/PoStatus';
import { SortBar, SortTh, useSort } from '../components/sorting';
import { ReceiptProgress, TableLoading } from '../components/TableFeedback';
import { InwardReport } from './InwardReport';

interface DispatchRow {
  id: string;
  number: string;
  status: DispatchStatusValue;
  challanNo: string | null;
  invoiceFileName: string | null;
  vehicleNo: string | null;
  dispatchedAt: string;
  purchaseOrder: { id: string; number: string };
  vendor: { id: string; name: string };
  salesOrder: { id: string; poNo: string };
  lines: number;
  units: number;
  grn: { id: string; number: string; receivedAt: string; units: number } | null;
}

type View = 'IN_TRANSIT' | 'RECEIVED' | 'all';
/** Warehouse pivot: group the same dispatches by vendor name or by purchase order. */
type Pivot = 'vendor' | 'po';

type PivotGroup = {
  key: string;
  label: string;
  eyebrow: string;
  rows: DispatchRow[];
  latest: string;
};

/** Vendors see the shipments they sent; our team sees everything coming into the main warehouse, waiting for GRN first. */
export function Dispatches() {
  const role = useAuth().user?.role;
  const isVendor = role === 'VENDOR';
  // vendors and the warehouse talk about GRNs rather than "received"
  const grnWords = isVendor || role === 'WAREHOUSE';
  // the warehouse has no access to purchase orders, so the PO number is shown without a link
  const canOpenPo = role !== 'WAREHOUSE';
  const [params, setParams] = useSearchParams();
  const reportTab = params.get('tab') === 'report';
  const [rows, setRows] = useState<DispatchRow[] | null>(null);
  const [view, setView] = useState<View>('IN_TRANSIT');
  const [pivot, setPivot] = useState<Pivot>('vendor');
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  // which pivot blocks are expanded; search auto-opens every block so matches stay visible
  const [openKeys, setOpenKeys] = useState<Set<string>>(new Set());

  const load = () =>
    api<{ dispatches: DispatchRow[] }>('/dispatches')
      .then((r) => { setRows(r.dispatches); setError(''); })
      .catch((e) => setError(e.message));

  useEffect(() => {
    load();
  }, []);
  // a new dispatch or GRN from anyone shows up here without a refresh
  useLive(load);

  const needle = q.trim().toLowerCase();
  const shown = useMemo(
    () =>
      (rows ?? []).filter(
        (r) =>
          (view === 'all' || r.status === view) &&
          (!needle || [r.number, r.vendor.name, r.purchaseOrder.number, r.salesOrder.poNo, r.challanNo ?? ''].some((v) => v.toLowerCase().includes(needle))),
      ),
    [rows, view, needle],
  );

  const { sorted, sorting } = useSort(
    shown,
    {
      number: (r) => r.number,
      sent: (r) => new Date(r.dispatchedAt).getTime(),
      units: (r) => r.units,
      received: (r) => r.grn?.units ?? null,
    },
    { key: 'sent', dir: 'desc' },
    'erp:sort:dispatches',
  );

  /**
   * Pivot groups: same filtered/sorted rows, either keyed by vendor.id or by purchaseOrder.id.
   * Latest sent date sorts the blocks so the busiest shipment group stays on top.
   */
  const groups = useMemo(() => {
    if (isVendor) {
      return [{ key: 'mine', label: 'Your dispatches', eyebrow: 'Dispatches', rows: sorted, latest: sorted[0]?.dispatchedAt ?? '' }] satisfies PivotGroup[];
    }
    const map = new Map<string, PivotGroup>();
    for (const r of sorted) {
      const key = pivot === 'vendor' ? r.vendor.id : r.purchaseOrder.id;
      const label = pivot === 'vendor' ? r.vendor.name : r.purchaseOrder.number;
      const eyebrow = pivot === 'vendor' ? 'Vendor' : 'Purchase order';
      const g = map.get(key) ?? { key, label, eyebrow, rows: [], latest: r.dispatchedAt };
      g.rows.push(r);
      if (Date.parse(r.dispatchedAt) > Date.parse(g.latest)) g.latest = r.dispatchedAt;
      map.set(key, g);
    }
    return [...map.values()].sort((a, b) => Date.parse(b.latest) - Date.parse(a.latest));
  }, [sorted, pivot, isVendor]);

  const isOpen = (key: string) => isVendor || !!needle || openKeys.has(key);
  const toggleGroup = (key: string) =>
    setOpenKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  // switching pivot clears which blocks were open so the new view starts collapsed
  useEffect(() => {
    setOpenKeys(new Set());
  }, [pivot]);

  const countOf = (v: View) => (rows ?? []).filter((r) => v === 'all' || r.status === v).length;
  const tabs: [View, string][] = [
    ['IN_TRANSIT', isVendor ? 'In transit' : 'Awaiting GRN'],
    ['RECEIVED', isVendor ? 'GRN' : grnWords ? 'GRN done' : 'Received'],
    ['all', 'All'],
  ];

  const summaryLabel = isVendor
    ? `${shown.length} dispatches`
    : pivot === 'vendor'
      ? `${shown.length} dispatches from ${groups.length} ${groups.length === 1 ? 'vendor' : 'vendors'}`
      : `${shown.length} dispatches across ${groups.length} purchase ${groups.length === 1 ? 'order' : 'orders'}`;

  return (
    <>
      <header className="page-head tone-teal">
        <h1>{isVendor ? 'Dispatches' : 'Inward'}</h1>
        <p>
          {reportTab
            ? 'Units received at the warehouse on purchase-order GRNs, and which items those units were.'
            : isVendor
              ? 'Shipments you have sent to the DA AFK main warehouse. To send more, open a purchase order under Open orders.'
              : 'Shipments vendors have sent to the main warehouse. Switch the pivot to review by vendor or by purchase order, then open a dispatch to GRN what arrived.'}
        </p>
      </header>

      <div className="tabs" role="tablist" aria-label="Inward view" style={{ marginBottom: 18 }}>
        <button type="button" role="tab" aria-selected={!reportTab} className={!reportTab ? 'tab active' : 'tab'} onClick={() => setParams({}, { replace: true })}>
          GRN
        </button>
        <button type="button" role="tab" aria-selected={reportTab} className={reportTab ? 'tab active' : 'tab'} onClick={() => setParams({ tab: 'report' }, { replace: true })}>
          Inward report
        </button>
      </div>

      {reportTab ? <InwardReport key="PO" model="PO" embedded /> : (
      <>
      <div className="tabs" role="tablist">
        {tabs.map(([v, label]) => (
          <button key={v} role="tab" aria-selected={view === v} className={view === v ? 'tab active' : 'tab'} onClick={() => setView(v)}>
            {label}{rows ? ` (${countOf(v)})` : ''}
          </button>
        ))}
      </div>

      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}

      {/* Warehouse / staff pivot: same data, two groupings */}
      {!isVendor && (
        <div className="subtabs" role="tablist" aria-label="Group dispatches">
          <button type="button" role="tab" aria-selected={pivot === 'vendor'} className={pivot === 'vendor' ? 'subtab active' : 'subtab'} onClick={() => setPivot('vendor')}>
            By vendor
          </button>
          <button type="button" role="tab" aria-selected={pivot === 'po'} className={pivot === 'po' ? 'subtab active' : 'subtab'} onClick={() => setPivot('po')}>
            By purchase order
          </button>
        </div>
      )}

      <div className="list-toolbar">
        <span className="muted">{rows ? summaryLabel : ''}</span>
        {!isVendor && groups.length > 1 && (
          <div className="group-toggles">
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => setOpenKeys(new Set(groups.map((g) => g.key)))}>Expand all</button>
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => setOpenKeys(new Set())}>Collapse all</button>
          </div>
        )}
        <input className="input search-box" type="search" aria-label="Search dispatches" placeholder="Search dispatch, PO, vendor or challan" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      <div className="mobile-sort">
        <SortBar
          sorting={sorting}
          options={[
            { key: 'sent', label: 'Sent' },
            { key: 'number', label: 'Dispatch' },
            { key: 'units', label: 'Units' },
            { key: 'received', label: grnWords ? 'GRN qty' : 'Received' },
          ]}
        />
      </div>

      {rows === null && !error && <TableLoading label="Loading dispatches…" />}
      {rows && !groups.length && (
        <div className="card table-wrap">
          <table className="cards nowrap">
            <tbody>
              <tr>
                <td className="muted">
                  {needle ? 'No dispatches match your search.' : view === 'IN_TRANSIT' ? 'Nothing is on the way right now.' : 'No dispatches yet.'}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
      {rows && !!groups.length && (
        <div className="purchase-groups">
          {groups.map((g) => {
            const open = isOpen(g.key);
            return (
              <section key={g.key} className={open ? 'purchase-group' : 'purchase-group folded'}>
                {!isVendor && (
                  <div className="purchase-group-head" style={{ cursor: 'pointer' }} onClick={() => toggleGroup(g.key)}>
                    <div>
                      <button type="button" className="group-toggle" aria-expanded={open} aria-label={`${open ? 'Minimise' : 'Maximise'} ${g.label}`} title={open ? 'Minimise' : 'Maximise'}>
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
                          {open ? <path d="M5 12h14" /> : <path d="M12 5v14M5 12h14" />}
                        </svg>
                      </button>
                      <span>{g.eyebrow}</span>
                      {pivot === 'po' && canOpenPo ? (
                        <Link to={`/purchase-orders/${g.key}`} onClick={(e) => e.stopPropagation()}>{g.label}</Link>
                      ) : (
                        <strong style={{ fontSize: 17 }}>{g.label}</strong>
                      )}
                    </div>
                    <p>
                      {g.rows.length} {g.rows.length === 1 ? 'dispatch' : 'dispatches'} <span aria-hidden="true">·</span> {g.rows.reduce((n, r) => n + r.units, 0)} units sent
                      {g.rows.some((r) => r.status === 'IN_TRANSIT') && <> <span aria-hidden="true">·</span> {g.rows.filter((r) => r.status === 'IN_TRANSIT').length} awaiting {grnWords ? 'GRN' : 'receipt'}</>}
                      {pivot === 'po' && (
                        <>
                          {' '}<span aria-hidden="true">·</span>{' '}
                          {[...new Set(g.rows.map((r) => r.vendor.name))].join(', ')}
                        </>
                      )}
                      <span className="group-status"> <span aria-hidden="true">·</span> last sent {formatDate(g.latest)}</span>
                    </p>
                  </div>
                )}
                {open && (
                  <div className="card table-wrap">
                    <table className="cards nowrap">
                      <thead>
                        <tr>
                          <SortTh label="Dispatch" k="number" sorting={sorting} />
                          {pivot === 'vendor' ? <th>Purchase order</th> : <th>Vendor</th>}
                          <SortTh label="Sent" k="sent" sorting={sorting} />
                          <th>Challan / invoice</th>
                          <th>Invoice</th>
                          <SortTh label="Units sent" k="units" sorting={sorting} />
                          <SortTh label={grnWords ? 'GRN qty' : 'Received'} k="received" sorting={sorting} />
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {g.rows.map((r) => (
                          <tr key={r.id}>
                            <td><Link className="record-link" to={`/dispatches/${r.id}`}>{r.number}</Link></td>
                            <td>
                              {pivot === 'vendor'
                                ? (canOpenPo ? <Link to={`/purchase-orders/${r.purchaseOrder.id}`}>{r.purchaseOrder.number}</Link> : r.purchaseOrder.number)
                                : r.vendor.name}
                            </td>
                            <td className="muted">{formatDate(r.dispatchedAt)}</td>
                            <td className="muted">{r.challanNo ?? '—'}</td>
                            <td>
                              <button
                                type="button"
                                className="table-action"
                                onClick={() => void downloadFile(`/dispatches/${r.id}/invoice`, r.invoiceFileName || `INV-${r.number}.pdf`).catch((e) => setError(e instanceof Error ? e.message : 'Could not download invoice'))}
                              >
                                Download invoice
                              </button>
                            </td>
                            <td>{r.units}</td>
                            <td>{r.grn ? <ReceiptProgress received={r.grn.units} total={r.units} /> : '—'}</td>
                            <td><DispatchStatus status={r.status} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
      </>
      )}
    </>
  );
}
