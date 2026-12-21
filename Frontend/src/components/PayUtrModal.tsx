import { useState } from 'react';
import { api } from '../lib/api';
import { Modal } from './Modal';

const money = (n: number | null) => (n === null ? '—' : n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

const todayIst = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/** Accounts / Admin enter the bank UTR after paying a vendor for one GRN. */
export function PayUtrModal({
  grnId,
  grnNumber,
  vendorName,
  due,
  onClose,
  onDone,
}: {
  grnId: string;
  grnNumber: string;
  vendorName: string;
  due: number;
  onClose: () => void;
  onDone: () => void | Promise<void>;
}) {
  const [amount, setAmount] = useState(due.toFixed(2));
  const [utr, setUtr] = useState('');
  const [paidOn, setPaidOn] = useState(todayIst());
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function save() {
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) {
      setError('Enter the amount that was paid');
      return;
    }
    if (utr.trim().length < 4) {
      setError('Enter the bank UTR');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api('/payments', {
        method: 'POST',
        body: {
          grnId,
          amount: Math.round(value * 100) / 100,
          utr: utr.trim(),
          paidAt: new Date(`${paidOn}T12:00:00+05:30`).toISOString(),
          note: note.trim() || null,
        },
      });
      await onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the payment');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Pay ${grnNumber}`} onClose={onClose}>
      <p className="muted" style={{ marginBottom: 16 }}>
        {vendorName} · ₹{money(due)} still due after GRN. Payment is recorded only with a UTR.
      </p>
      <div className="field" style={{ marginBottom: 12, textAlign: 'left' }}>
        <label htmlFor="pay-amount">Amount paid (₹)</label>
        <input id="pay-amount" className="input" type="number" min={0.01} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </div>
      <div className="field" style={{ marginBottom: 12, textAlign: 'left' }}>
        <label htmlFor="pay-utr">UTR</label>
        <input id="pay-utr" className="input" placeholder="Bank reference" value={utr} onChange={(e) => setUtr(e.target.value)} autoComplete="off" />
      </div>
      <div className="field" style={{ marginBottom: 12, textAlign: 'left' }}>
        <label htmlFor="pay-date">Paid on</label>
        <input id="pay-date" className="input" type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
      </div>
      <div className="field" style={{ marginBottom: 16, textAlign: 'left' }}>
        <label htmlFor="pay-note">Note</label>
        <input id="pay-note" className="input" placeholder="Optional" value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      {error && <div className="alert" style={{ marginBottom: 14 }}>{error}</div>}
      <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}>
        <button className="btn" disabled={busy} onClick={() => void save()}>
          {busy ? 'Saving…' : 'Record UTR'}
        </button>
        <button type="button" className="btn btn-danger" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

export function PayStatus({ status }: { status: 'WAITING_GRN' | 'DUE' | 'PART_PAID' | 'PAID' }) {
  const label = { WAITING_GRN: 'Waiting for GRN', DUE: 'To pay', PART_PAID: 'Partial paid', PAID: 'Paid' }[status];
  return <span className={`pay-pill ${status.toLowerCase()}`}>{label}</span>;
}
