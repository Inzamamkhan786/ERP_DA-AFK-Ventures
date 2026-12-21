import { useRef, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { api, ApiError } from '../lib/api';
import type { Product } from '../lib/types';
import { Modal } from './Modal';

export function DeleteItemAction({ item, onDeleted }: { item: Product; onDeleted: () => void }) {
  const { user } = useAuth();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [linkedSinceLoad, setLinkedSinceLoad] = useState(false);

  if (user?.role !== 'ADMIN') return null;
  const linked = linkedSinceLoad || item._count.orderLines > 0 || item._count.allocations > 0;
  const confirmed = typed !== '' && typed === item.sku;
  const count = item.vendors.length;

  function close() {
    if (busy) return;
    setOpen(false);
    setTyped('');
    setError('');
    trigger.current?.focus();
  }

  async function remove() {
    if (!open || busy || linked || !confirmed) return;
    setBusy(true);
    setError('');
    try {
      await api(`/products/${item.id}`, { method: 'DELETE', body: { confirmSku: typed } });
      onDeleted();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setLinkedSinceLoad(true);
      setError(err instanceof Error ? err.message : 'Could not delete this item.');
      setBusy(false);
    }
  }

  return (
    <div className="catalog-delete-action">
      {linked && <span id={'order-link-' + item.id}>This item is linked to an order and cannot be deleted.</span>}
      <button
        type="button" ref={trigger} className="catalog-delete-trigger" disabled={linked}
        aria-label={`Delete item ${item.sku}`} aria-haspopup="dialog"
        aria-describedby={linked ? 'order-link-' + item.id : undefined}
        onClick={() => setOpen(true)}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" />
        </svg>
        Delete item
      </button>
      {open && (
        <Modal title="Delete item?" className="catalog-delete-modal" onClose={close}>
          <p className="catalog-delete-name">{item.name || item.sku}</p>
          <p className="catalog-delete-warning" id="delete-item-warning">
            {count
              ? `This will remove the item and its ${count} vendor ${count === 1 ? 'link' : 'links'}, including prices. Vendor accounts will stay intact.`
              : 'This will permanently remove the item from the catalog.'}
            {' '}<strong>This cannot be undone.</strong>
          </p>
          <div className="field">
            <label htmlFor="confirm-item-sku">Type <strong>{item.sku}</strong> exactly to confirm.</label>
            <input id="confirm-item-sku" className="input" value={typed} onChange={(event) => setTyped(event.target.value)}
              autoFocus autoComplete="off" autoCapitalize="none" spellCheck={false} autoCorrect="off"
              aria-describedby="delete-item-warning" disabled={busy || linked} />
          </div>
          {error && <div className="alert" role="alert">{error}</div>}
          <div className="catalog-delete-buttons">
            <button type="button" className="btn btn-quiet" disabled={busy} onClick={close}>Keep item</button>
            <button type="button" className="btn btn-danger-solid" disabled={busy || linked || !confirmed} onClick={remove}>
              {busy ? 'Deleting…' : 'Delete item'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
