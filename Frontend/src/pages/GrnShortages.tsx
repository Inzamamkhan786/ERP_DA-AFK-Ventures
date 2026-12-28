import { Fragment, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useLive } from '../lib/live';
import { formatDate } from '../lib/dates';
import { useAuth } from '../auth/AuthContext';
import { TableLoading } from '../components/TableFeedback';
import '../styles/grn-shortages.css';

/** Where the missing units are now: not sent yet, sent and waiting for GRN, or all received. */
type State = 'send' | 'way' | 'done';
type View = 'all' | State;

interface Shortage {
  id: string;
  short: number;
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

interface PoGroup {
  id: string;
  rows: Shortage[];
  missing: number;
  sentAgain: number;
  left: number;
  state: State;
}

const ORDER: Record<State, number> = { send: 0, way: 1, done: 2 };
const ICON: Record<State, string> = {
  send: 'M12 3 2.5 20h19L12 3ZM12 10v4M12 17v.1',
  way: 'M3 6h11v10H3zM14 9h4l3 3v4h-7M5.4 18a1.6 1.6 0 1 0 3.2 0 1.6 1.6 0 1 0-3.2 0M15.400 18a1.6 1.6 0 1 0 3.2 0 1.6 1.6 0 1 0-3.2 0',
  done: 'm5 12.5 4.5 4.5L19 7.5',
};

const leftOf = (row: Shortage) => row.short - row.replacementSent;
const stateOf = (rows: Shortage[]): State => {
  if (rows.some((row) => leftOf(row) > 0)) return 'send';
  return rows.some((row) => row.replacementReceived < row.short) ? 'way' : 'done';
};
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const SIZES = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '2XL', 'XXXL', '3XL', 'XXXXL', '4XL', '5XL', '6XL'];

/** "YellowFloralHandworkSet-L" is the style and its size. A SKU that ends in anything else stays whole. */
function splitSku(sku: string) {
  const cut = sku.lastIndexOf('-');
  const size = sku.slice(cut + 1).toUpperCase();
  return cut > 0 && SIZES.includes(size) ? { style: sku.slice(0, cut), size } : { style: sku, size: '' };
}

/** The missing items of an order under the GRN that counted them, small sizes first. */
function groupByGrn(rows: Shortage[]) {
  const byGrn = new Map<string, Shortage[]>();
  for (const row of rows) byGrn.set(row.grn.id, [...(byGrn.get(row.grn.id) ?? []), row]);
  return [...byGrn.values()].map((list) => list
    .map((row) => ({ row, ...splitSku(row.sku) }))
    .sort((a, b) => a.style.localeCompare(b.style) || SIZES.indexOf(a.size) - SIZES.indexOf(b.size)));
}

/** One entry per purchase order, the ones that still need units first. */
function groupByPo(rows: Shortage[]): PoGroup[] {
  const byPo = new Map<string, Shortage[]>();
  for (const row of rows) byPo.set(row.purchaseOrder.id, [...(byPo.get(row.purchaseOrder.id) ?? []), row]);
  return [...byPo].map(([id, list]) => ({
    id,
    rows: list,
    missing: list.reduce((n, row) => n + row.short, 0),
    sentAgain: list.reduce((n, row) => n + row.replacementSent, 0),
    left: list.reduce((n, row) => n + leftOf(row), 0),
    state: stateOf(list),
  })).sort((a, b) => ORDER[a.state] - ORDER[b.state]);
}

function Tag({ state, left, isVendor }: { state: State; left: number; isVendor: boolean }) {
  return (
    <span className={`gs-tag ${state}`}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICON[state]} /></svg>
      {state === 'done' ? 'Completed' : state === 'way' ? 'On the way' : isVendor ? `Send ${plural(left, 'unit')}` : `Vendor to send ${left}`}
    </span>
  );
}

function Numbers({ missing, sentAgain, left }: { missing: number; sentAgain: number; left: number }) {
  return (
    <>
      <td className="gs-num" data-label="Missing">{missing}</td>
      <td className={sentAgain ? 'gs-num' : 'gs-num zero'} data-label="Sent again">{sentAgain}</td>
      <td className={left ? 'gs-num left' : 'gs-num zero'} data-label="Left to send">{left}</td>
    </>
  );
}

/** Units the warehouse counted short at GRN, and how many of them the vendor still has to send. */
export function GrnShortages() {
  const role = useAuth().user?.role;
  const isVendor = role === 'VENDOR';
  const canOpenPo = role !== 'WAREHOUSE' && !isVendor;
  const [rows, setRows] = useState<Shortage[] | null>(null);
  const [view, setView] = useState<View>('all');
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const [open, setOpen] = useState<Set<string>>(new Set());

  const toggle = (id: string) => setOpen((current) => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  const load = () =>
    api<{ shortages: Shortage[] }>('/grn-shortages')
      .then((r) => { setRows(r.shortages); setError(''); })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load GRN shortages'));

  useEffect(() => { load(); }, []);
  useLive(load);

  const groups = useMemo(() => groupByPo(rows ?? []), [rows]);
  const needle = q.trim().toLowerCase();
  const matches = (row: Shortage) => [row.sku, row.asin, row.title, row.grn.number, row.dispatch.number, row.purchaseOrder.number, row.vendor.name, row.vendor.warehouseName, row.salesOrder.poNo]
    .some((value) => value?.toLowerCase().includes(needle));
  const shown = groups.filter((group) => (view === 'all' || group.state === view) && (!needle || group.rows.some(matches)));
  const tabs: [View, string][] = [['all', 'All'], ['send', isVendor ? 'Need to send' : 'Vendor to send'], ['way', 'On the way'], ['done', 'Completed']];

  return (
    <>
      <header className="gs-head">
        <div>
          <h1>GRN shortages</h1>
          <p>
            {isVendor
              ? <>Units that did not reach our warehouse. Send what is left from the <Link to="/dispatches">Dispatches</Link> page.</>
              : 'Units that did not reach our warehouse, and what each vendor still has to send.'}
          </p>
        </div>
        <input className="input" type="search" aria-label="Search GRN shortages" placeholder={isVendor ? 'Search SKU or purchase order' : 'Search SKU, vendor or purchase order'} value={q} onChange={(e) => setQ(e.target.value)} />
      </header>

      <div className="tabs" role="tablist" aria-label="Shortages by status">
        {tabs.map(([v, label]) => (
          <button key={v} type="button" role="tab" aria-selected={view === v} className={view === v ? 'tab active' : 'tab'} onClick={() => setView(v)}>
            {label}{rows ? ` (${v === 'all' ? groups.length : groups.filter((group) => group.state === v).length})` : ''}
          </button>
        ))}
      </div>

      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}
      {rows === null && !error && <TableLoading label="Loading GRN shortages…" />}
      {rows && !shown.length && (
        <div className="card empty-list">
          {needle ? 'No purchase orders match your search.' : view === 'send' ? 'Nothing is left to send.' : view === 'way' ? 'Nothing is on the way right now.' : view === 'done' ? 'Nothing is completed yet.' : 'No units are missing.'}
        </div>
      )}

      {!!shown.length && (
        <div className="card table-wrap">
          <table className="cards gs-table">
            <thead>
              <tr>
                <th>Purchase order</th>
                {!isVendor && <th>Vendor</th>}
                <th className="gs-num">Missing</th>
                <th className="gs-num">Sent again</th>
                <th className="gs-num">Left to send</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((group) => {
                const { purchaseOrder, vendor } = group.rows[0];
                const expanded = open.has(group.id);
                const grns = new Set(group.rows.map((row) => row.grn.id)).size;
                return (
                  <Fragment key={group.id}>
                    {/* the + button has no handler of its own: its click reaches the row */}
                    <tr className="gs-order" onClick={() => toggle(group.id)}>
                      <td data-label="Purchase order">
                        <div className="gs-po">
                          <button type="button" className="group-toggle" aria-expanded={expanded} aria-label={`${expanded ? 'Hide' : 'Show'} the missing items of ${purchaseOrder.number}`}>
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><path d={expanded ? 'M5 12h14' : 'M12 5v14M5 12h14'} /></svg>
                          </button>
                          <div>
                            {canOpenPo
                              ? <Link className="gs-po-number" to={`/purchase-orders/${purchaseOrder.id}`} onClick={(e) => e.stopPropagation()}>{purchaseOrder.number}</Link>
                              : <strong className="gs-po-number">{purchaseOrder.number}</strong>}
                            <span className="gs-sub">{grns > 1 ? `Counted in ${grns} GRNs` : `Counted on ${formatDate(group.rows[0].grn.receivedAt)}`} · {plural(group.rows.length, 'SKU')}</span>
                          </div>
                        </div>
                      </td>
                      {!isVendor && <td data-label="Vendor">{vendor.warehouseName || vendor.name}</td>}
                      <Numbers missing={group.missing} sentAgain={group.sentAgain} left={group.left} />
                      <td data-label="Status"><Tag state={group.state} left={group.left} isVendor={isVendor} /></td>
                    </tr>
                    {expanded && groupByGrn(group.rows).map((items) => {
                      const { grn, dispatch } = items[0].row;
                      return (
                        <Fragment key={grn.id}>
                          <tr className="gs-items-head">
                            <td data-label="" colSpan={isVendor ? 5 : 6}>
                              Items missing in GRN <Link to={`/dispatches/${dispatch.id}`}>{grn.number}</Link>
                            </td>
                          </tr>
                          {items.map(({ row, style, size }) => {
                            const state = stateOf([row]);
                            return (
                              <tr key={row.id} className="gs-item">
                                <td data-label="Item" colSpan={isVendor ? 1 : 2} title={row.title ?? undefined}>
                                  <span className="gs-item-name">{size && <span className="gs-size" aria-label={`Size ${size}`}>{size}</span>}{style}</span>
                                </td>
                                <Numbers missing={row.short} sentAgain={row.replacementSent} left={leftOf(row)} />
                                <td data-label="Status"><span className={`gs-item-state ${state}`}>{state === 'done' ? 'Received' : state === 'way' ? 'On the way' : row.replacementSent ? 'Partly sent' : 'Not sent yet'}</span></td>
                              </tr>
                            );
                          })}
                        </Fragment>
                      );
                    })}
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
