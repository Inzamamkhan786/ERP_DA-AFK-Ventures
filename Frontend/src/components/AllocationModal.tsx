import { useState } from 'react';
import { api } from '../lib/api';
import { afkProfitPercent, profitOf } from '../lib/items';
import { Modal } from './Modal';
import { warehouseLabel, type PoLine } from '../lib/types';

const money = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });

interface Row {
  vendorId: string;
  qty: number;
}

/** Review all active vendor rates, but only save a split if every share is profitable. */
export function AllocationModal({ salesOrderId, line, onClose, onSaved }: { salesOrderId: string; line: PoLine; onClose: () => void; onSaved: () => void }) {
  const options = line.options ?? [];
  const [rows, setRows] = useState<Row[]>(line.allocations.map((a) => ({ vendorId: a.vendor.id, qty: a.qty })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const total = rows.reduce((n, r) => n + (Number.isFinite(r.qty) ? r.qty : 0), 0);
  const left = line.qty - total;
  const byId = new Map(options.map((o) => [o.vendorId, o]));
  const hasIneligible = rows.some((r) => !byId.get(r.vendorId)?.eligible);
  const used = new Set(rows.map((r) => r.vendorId));
  const suggestions = options.filter((o) => !used.has(o.vendorId));

  const setQty = (vendorId: string, qty: number) => setRows((cur) => cur.map((r) => (r.vendorId === vendorId ? { ...r, qty } : r)));
  const setVendor = (from: string, to: string) => setRows((cur) => cur.map((r) => (r.vendorId === from ? { ...r, vendorId: to } : r)));
  const remove = (vendorId: string) => setRows((cur) => cur.filter((r) => r.vendorId !== vendorId));
  /** Adds a vendor and gives it whatever is still unassigned. */
  const add = (vendorId: string) => setRows((cur) => [...cur, { vendorId, qty: Math.max(left, 0) || 1 }]);

  async function save() {
    setBusy(true);
    setError('');
    try {
      await api(`/purchase-orders/${salesOrderId}/lines/${line.id}/allocations`, { method: 'PUT', body: { allocations: rows } });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  const profit = (rate: number | null) => {
    const result = profitOf(rate, line.afkRate);
    return !result || rate == null || rate <= 0 ? '—' : <>₹{money(result.amount)} <small>({afkProfitPercent(rate, line.afkRate)})</small></>;
  };

  return (
    <Modal title="Assign vendors" onClose={onClose} className="allocation-modal">
      <div className="allocation-editor">
        <div className="allocation-item">
          <span className="allocation-eyebrow">Sales order line · {line.sku}{line.asin ? ` · ${line.asin}` : ''}</span>
          <p title={line.title ?? undefined}>{line.title ?? line.sku}</p>
        </div>
        <div className="allocation-summary">
          <div><span>Requested</span><strong>{line.qty} units</strong></div>
          <div><span>AFK TP</span><strong>{line.afkRate == null ? 'Missing' : `₹${money(line.afkRate)}`}</strong></div>
          <div><span>Assigned</span><strong>{total} units</strong></div>
        </div>
        <p className="muted">This choice is saved on the sales order. If two vendors match on price, delivery time, and stock, you will be asked to choose.</p>
        {error && <div className="alert">{error}</div>}
        {(hasIneligible || options.some((o) => !o.eligible)) && (
          <div className="confirmation-warning">
            A vendor can be used only when their price is above zero and below the AFK selling price.{' '}
            {hasIneligible ? 'Replace vendors that cannot be used before saving.' :
              !options.some((o) => o.eligible) && 'Update the rates in Items, then open this order again to assign a vendor.'}
          </div>
        )}

        <section className="allocation-section">
          <div className="allocation-section-head"><h3>Vendor allocation</h3><span>{rows.length} {rows.length === 1 ? 'vendor' : 'vendors'}</span></div>
          <div className="allocation-column-head" aria-hidden="true"><span>Vendor warehouse</span><span>Quantity</span><span>Wholesale / unit</span><span>Profit / unit</span><span /></div>
          <div className="allocation-rows">
            {rows.map((r) => {
              const o = byId.get(r.vendorId);
              return (
                <div key={r.vendorId} className="allocation-row">
                  <label className="allocation-field"><span>Vendor warehouse</span><select className="input" value={r.vendorId} onChange={(e) => setVendor(r.vendorId, e.target.value)}>
                    {!o && <option value={r.vendorId} disabled>Vendor unavailable</option>}
                    {options.filter((x) => x.vendorId === r.vendorId || !used.has(x.vendorId)).map((x) => (
                      <option key={x.vendorId} value={x.vendorId} disabled={!x.eligible}>
                        {warehouseLabel(x)}{x.eligible ? '' : ' (not eligible)'}
                      </option>
                    ))}
                  </select></label>
                  <label className="allocation-field"><span>Quantity</span><input className="input" type="number" min={1} value={Number.isFinite(r.qty) ? r.qty : ''} onChange={(e) => setQty(r.vendorId, e.target.valueAsNumber)} /></label>
                  <div className="allocation-value"><span>Wholesale / unit</span><strong>{o?.whRate == null ? '—' : `₹${money(o.whRate)}`}</strong></div>
                  <div className="allocation-value"><span>Profit / unit</span><strong>{profit(o?.whRate ?? null)}</strong></div>
                  <div className="allocation-remove">{rows.length > 1 && <button type="button" onClick={() => remove(r.vendorId)} aria-label={`Remove ${o ? warehouseLabel(o) : 'vendor'}`} title="Remove vendor">×</button>}</div>
                </div>
              );
            })}
            {!rows.length && <p className="allocation-empty">No vendor assigned. {options.some((o) => o.eligible) ? 'Add a vendor below.' : 'No vendor price gives a profit.'}</p>}
          </div>
          <div className={left === 0 ? 'allocation-balance is-complete' : 'allocation-balance is-incomplete'}>
            <span>{left === 0 ? 'All units assigned' : left > 0 ? 'Units still to assign' : 'Too many units'}</span>
            <strong>{left === 0 ? `${total} / ${line.qty} units` : `${Math.abs(left)} units`}</strong>
          </div>
        </section>

        {suggestions.length > 0 && <section className="allocation-section allocation-suggestions">
          <div className="allocation-section-head"><h3>Vendor offers</h3></div>
          <div className="allocation-suggestion-list">
            {suggestions.map((o) => <div key={o.vendorId} className="allocation-suggestion">
              <div className="allocation-suggestion-name"><strong>{warehouseLabel(o)}</strong></div>
              <span>{o.whRate == null ? 'No vendor price' : `₹${money(o.whRate)} / unit`}</span>
              <span>Profit {profit(o.whRate)}</span>
              <button type="button" className="btn btn-quiet btn-sm" disabled={!o.eligible} onClick={() => add(o.vendorId)}>{o.eligible ? 'Add vendor' : 'Not eligible'}</button>
            </div>)}
          </div>
        </section>}

        <div className="allocation-footer">
          <button type="button" className="btn btn-quiet" onClick={onClose}>Cancel</button>
          <button type="button" className="btn" disabled={busy || !rows.length || hasIneligible || left !== 0 || rows.some((r) => !(r.qty > 0))} onClick={save}>{busy ? 'Saving…' : 'Save allocation'}</button>
        </div>
      </div>
    </Modal>
  );
}
