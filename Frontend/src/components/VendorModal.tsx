import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import type { LookupItem, Vendor } from '../lib/types';
import { Modal } from './Modal';
import { PasswordInput } from './PasswordInput';

const EMPTY = { name: '', warehouseName: '', address: '', phone: '', password: '', gstin: '', gstPercent: '', tatDays: '', categoryId: '', marketplaceId: '', poChannelId: '' };

interface Props {
  /** Vendor being edited; omit to add a new one. */
  vendor?: Vendor;
  onSaved: (vendor: Vendor) => void;
  onClose: () => void;
}

/** Add / edit vendor dialog, shared by the Vendors page and the Add SKU form. */
export function VendorModal({ vendor, onSaved, onClose }: Props) {
  const [categories, setCategories] = useState<LookupItem[]>([]);
  const [marketplaces, setMarketplaces] = useState<LookupItem[]>([]);
  const [poChannels, setPoChannels] = useState<LookupItem[]>([]);
  const [error, setError] = useState('');
  /** Password as saved, so only a changed one is sent back. Null when it isn't known. */
  const [savedPassword, setSavedPassword] = useState<string | null>(null);
  const [form, setForm] = useState(
    vendor
      ? {
          name: vendor.name,
          warehouseName: vendor.warehouseName ?? '',
          address: vendor.address ?? '',
          phone: vendor.phone ?? '',
          password: '',
          gstin: vendor.gstin ?? '',
          gstPercent: vendor.gstPercent ?? '',
          tatDays: vendor.tatDays === null ? '' : String(vendor.tatDays),
          categoryId: vendor.categoryId ?? '',
          marketplaceId: vendor.marketplaceId ?? '',
          poChannelId: vendor.poChannelId ?? '',
        }
      : EMPTY,
  );

  // editing: show the vendor login's current password (admins only)
  useEffect(() => {
    if (!vendor) return;
    api<{ password: string | null }>(`/vendors/${vendor.id}/password`)
      .then((r) => {
        setSavedPassword(r.password);
        if (r.password) setForm((f) => (f.password === '' ? { ...f, password: r.password! } : f));
      })
      .catch(() => {});
  }, [vendor]);

  useEffect(() => {
    function refresh() {
      Promise.all(['/categories', '/marketplaces', '/po-channels'].map((path) => api<{ items: LookupItem[] }>(path)))
        .then(([categories, marketplaces, channels]) => {
          setCategories(categories.items);
          setMarketplaces(marketplaces.items);
          setPoChannels(channels.items);
        }).catch((e) => setError(e.message));
    }
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    // this dialog can open from inside another form (Add SKU); keep the submit from reaching it
    e.stopPropagation();
    setError('');
    // an unchanged or blank password on an existing vendor keeps the current one
    const { password, ...rest } = form;
    const body = { ...rest, gstPercent: form.gstPercent === '' ? null : Number(form.gstPercent), tatDays: form.tatDays === '' ? null : Number(form.tatDays), ...(password && password !== savedPassword ? { password } : {}) };
    try {
      const r = vendor
        ? await api<{ vendor: Vendor }>(`/vendors/${vendor.id}`, { method: 'PATCH', body })
        : await api<{ vendor: Vendor }>('/vendors', { body });
      onSaved(r.vendor);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    }
  }

  const set = (k: keyof typeof EMPTY) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  const pick = (id: string, label: string, key: 'categoryId' | 'marketplaceId' | 'poChannelId', options: LookupItem[]) => (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} className="input" value={form[key]} onChange={set(key)}>
        <option value="">Select</option>
        {options
          .filter((o) => o.isActive || o.id === form[key])
          .map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}{o.isActive ? '' : ' (disabled)'}
            </option>
          ))}
      </select>
    </div>
  );

  return (
    <Modal title={vendor ? 'Edit vendor' : 'Add vendor'} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        {error && <div className="alert">{error}</div>}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 16 }}>
          <div className="field">
            <label htmlFor="vn">Name</label>
            <input id="vn" className="input" value={form.name} onChange={set('name')} required />
          </div>
          <div className="field">
            <label htmlFor="vw">Warehouse name</label>
            <input id="vw" className="input" value={form.warehouseName} onChange={set('warehouseName')} />
          </div>
          <div className="field">
            <label htmlFor="vp">Mobile number (login)</label>
            <input id="vp" className="input" type="tel" value={form.phone} onChange={set('phone')} required />
          </div>
          <div className="field">
            <label htmlFor="vpw">Password</label>
            <PasswordInput
              id="vpw"
              minLength={8}
              autoComplete="new-password"
              placeholder={vendor && savedPassword === null ? 'Not viewable. Type a new one to change it' : undefined}
              value={form.password}
              onChange={set('password')}
              required={!vendor}
            />
          </div>
          <div className="field">
            <label htmlFor="vg">GSTIN</label>
            <input id="vg" className="input" value={form.gstin} onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })} />
          </div>
          <div className="field">
            <label htmlFor="vgp">GST %</label>
            <input id="vgp" className="input" type="number" step="any" value={form.gstPercent} onChange={set('gstPercent')} />
          </div>
          <div className="field">
            <label htmlFor="vtat">TAT (days)</label>
            <input id="vtat" className="input" type="number" min={0} max={365} step={1} placeholder="Days to make and send an order" value={form.tatDays} onChange={set('tatDays')} />
          </div>
          {pick('vc', 'Category', 'categoryId', categories)}
          {pick('vm', 'Marketplace', 'marketplaceId', marketplaces)}
          {pick('vpc', 'PO channel', 'poChannelId', poChannels)}
        </div>
        <div className="field">
          <label htmlFor="vad">Address (printed on challans)</label>
          <textarea id="vad" className="input" rows={2} maxLength={300} value={form.address} onChange={set('address')} />
        </div>
        <a href="/master-data" target="_blank" rel="noreferrer">Manage categories, marketplaces and PO channels ↗</a>
        <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}>
          <button className="btn">{vendor ? 'Save changes' : 'Save vendor'}</button>
          <button type="button" className="btn btn-danger" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Modal>
  );
}
