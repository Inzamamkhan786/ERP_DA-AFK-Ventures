import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { Vendor } from '../lib/types';
import { Modal } from './Modal';

/** Asks an admin to type the vendor's name before the vendor and its login are switched off. */
export function DisableVendorModal({ vendor, onClose, onDisabled }: { vendor: Vendor; onClose: () => void; onDisabled: () => void }) {
  const [unfinished, setUnfinished] = useState<number | 'loading' | 'failed'>('loading');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const confirmed = typed.trim() === vendor.name.trim();

  useEffect(() => {
    let active = true;
    api<{ count: number }>(`/vendors/${vendor.id}/unfinished-orders`)
      .then((r) => { if (active) setUnfinished(r.count); })
      .catch(() => { if (active) setUnfinished('failed'); });
    return () => { active = false; };
  }, [vendor.id]);

  function close() {
    if (!busy) onClose();
  }

  async function disable() {
    if (busy || !confirmed || unfinished === 'loading') return;
    setBusy(true);
    setError('');
    try {
      await api(`/vendors/${vendor.id}`, { method: 'PATCH', body: { isActive: false } });
      onDisabled();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not disable this vendor.');
      setBusy(false);
    }
  }

  return (
    <Modal title={`Disable ${vendor.name}?`} onClose={close}>
      <ul className="delete-list" id="disable-vendor-effects">
        <li>This vendor cannot sign in.</li>
        <li>New orders cannot be assigned to this vendor.</li>
        <li>Old orders, products and payments stay saved. You can enable the vendor again later.</li>
        {unfinished === 'loading' && <li className="muted">Checking for unfinished purchase orders…</li>}
        {unfinished === 'failed' && <li className="delete-warn">Could not check for unfinished purchase orders. Look at the Purchase Orders page first.</li>}
        {typeof unfinished === 'number' && unfinished > 0 && (
          <li className="delete-warn">
            {unfinished} purchase {unfinished === 1 ? 'order is' : 'orders are'} not fully received yet. The vendor will not be able to update {unfinished === 1 ? 'it' : 'them'}.
          </li>
        )}
      </ul>
      <div className="field" style={{ marginTop: 18 }}>
        <label htmlFor="confirm-disable-vendor">Type <strong>{vendor.name}</strong> to confirm</label>
        <input id="confirm-disable-vendor" className="input" value={typed} onChange={(e) => setTyped(e.target.value)}
          autoFocus autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
          aria-describedby="disable-vendor-effects" disabled={busy} />
      </div>
      {error && <div className="alert" role="alert" style={{ marginTop: 14 }}>{error}</div>}
      <div className="sales-order-delete-actions">
        <button type="button" className="btn btn-quiet" disabled={busy} onClick={close}>Keep active</button>
        <button type="button" className="btn btn-danger-solid" disabled={busy || !confirmed || unfinished === 'loading'} onClick={disable}>
          {busy ? 'Disabling…' : 'Disable vendor'}
        </button>
      </div>
    </Modal>
  );
}
