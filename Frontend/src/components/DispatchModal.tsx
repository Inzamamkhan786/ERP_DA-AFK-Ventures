import { useState } from 'react';
import { api } from '../lib/api';
import { Modal } from './Modal';

export interface DispatchableLine {
  id: string;
  sku: string;
  asin: string | null;
  title: string | null;
  /** Units not yet received and not already on the way: what can go in a new shipment. */
  dispatchable: number;
}

/**
 * The vendor picks how many units of each SKU go in this shipment; the rest stays outstanding for a later one.
 * Every PO can have as many dispatches as it needs, each with its own dispatch ID.
 */
export function DispatchModal({ po, onClose, onDone }: { po: { id: string; number: string; lines: DispatchableLine[] }; onClose: () => void; onDone: (dispatch: { id: string; number: string }) => Promise<void> | void }) {
  const open = po.lines.filter((l) => l.dispatchable > 0);
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(open.map((l) => [l.id, String(l.dispatchable)])));
  const [challanNo, setChallanNo] = useState('');
  const [vehicleNo, setVehicleNo] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const units = open.reduce((n, l) => n + (Number(qty[l.id]) || 0), 0);
  const tooMany = open.find((l) => (Number(qty[l.id]) || 0) > l.dispatchable);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const made = await api<{ id: string; number: string }>(`/vendor-pos/${po.id}/dispatches`, {
        body: { challanNo, vehicleNo, note, lines: open.map((l) => ({ allocationId: l.id, qty: Number(qty[l.id]) || 0 })) },
      });
      await onDone(made);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the dispatch');
      setBusy(false);
    }
  }

  return (
    <Modal title={`New dispatch for ${po.number}`} onClose={onClose}>
      <form onSubmit={submit}>
        <p className="muted" style={{ marginBottom: 14 }}>
          Enter how many units of each SKU are in this shipment to the DA AFK main warehouse. Anything you leave out stays outstanding and can go in a later dispatch.
        </p>
        {error && <div className="alert" style={{ marginBottom: 14 }}>{error}</div>}
        <div className="table-wrap" style={{ maxHeight: 320, overflow: 'auto', marginBottom: 14 }}>
          <table className="dense">
            <thead>
              <tr>
                <th>SKU</th>
                <th>ASIN</th>
                <th>Left to send</th>
                <th style={{ width: 110 }}>Sending now</th>
              </tr>
            </thead>
            <tbody>
              {open.map((l) => (
                <tr key={l.id}>
                  <td style={{ fontWeight: 500 }}>
                    {l.sku}
                    {l.title && <span className="cell-subtext" title={l.title} style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l.title}</span>}
                  </td>
                  <td className="muted">{l.asin ?? '—'}</td>
                  <td>{l.dispatchable}</td>
                  <td>
                    <input
                      className="input"
                      type="number"
                      min={0}
                      max={l.dispatchable}
                      aria-label={`Units of ${l.sku} sending now`}
                      style={{ width: 90, textAlign: 'right' }}
                      value={qty[l.id]}
                      onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginBottom: 12 }}>
          <div className="field">
            <label htmlFor="dch">Challan / invoice no.</label>
            <input id="dch" className="input" value={challanNo} onChange={(e) => setChallanNo(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="dvh">Vehicle / LR no.</label>
            <input id="dvh" className="input" value={vehicleNo} onChange={(e) => setVehicleNo(e.target.value)} />
          </div>
        </div>
        <div className="field" style={{ marginBottom: 12 }}>
          <label htmlFor="dnote">Note</label>
          <input id="dnote" className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <p className="muted" style={{ marginBottom: 18 }}>The invoice for this dispatch is generated automatically and saved with the dispatch record.</p>
        {tooMany && <div className="alert" style={{ marginBottom: 14 }}>{tooMany.sku}: only {tooMany.dispatchable} left to send.</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn btn-quiet" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={busy || !units || !!tooMany}>{busy ? 'Saving…' : `Dispatch ${units} ${units === 1 ? 'unit' : 'units'}`}</button>
        </div>
      </form>
    </Modal>
  );
}
