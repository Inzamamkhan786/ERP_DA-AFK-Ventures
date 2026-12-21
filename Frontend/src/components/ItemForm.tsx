import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useAuth } from '../auth/AuthContext';
import { VendorModal } from './VendorModal';
import { masterSkuOf, profitOf, rupees } from '../lib/items';
import type { LookupItem, Product, Vendor } from '../lib/types';
import { itemLists, marketplaceList } from '../lib/masterData';

const MAX_VENDORS = 5;
const STEPS = ['Item details', 'Vendors'];
/** Special dropdown value that opens the Add vendor dialog instead of picking a vendor. */
const NEW_VENDOR = '__new__';
const isAmazon = (name?: string) => /^amazon(?:$|[.\s])/i.test(name?.trim() ?? '');

interface VendorRow {
  vendorId: string;
  whRate: string;
}

const EMPTY = { sku: '', name: '', marketplace: 'Amazon', asin: '', mrp: '', afkRate: '', warehouseQty: '0', styleId: '', category: '', brand: '', fabric: '', colour: '', size: '' };

interface Props {
  /** Item being edited; omit to add a new one. */
  item?: Product;
  onDone: () => void;
  /** Used by the edit form to close itself. */
  onCancel?: () => void;
}

export function ItemForm({ item, onDone, onCancel }: Props) {
  const isAdmin = useAuth().user?.role === 'ADMIN';
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [options, setOptions] = useState<Record<string, LookupItem[]>>({});
  const [lookupError, setLookupError] = useState('');
  /** Row index that is adding a new vendor through the dialog, or null. */
  const [addingFor, setAddingFor] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [step, setStep] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  const firstRender = useRef(true);

  // moving between steps changes the form's height: bring the top of the form back into view instead of leaving the page mid-scroll
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [step]);
  const [form, setForm] = useState(
    item
      ? {
          sku: item.sku,
          styleId: item.styleId ?? '',
          category: item.category ?? '',
          brand: item.brand ?? '',
          fabric: item.fabric ?? '',
          colour: item.colour ?? '',
          size: item.size ?? '',
          name: item.name ?? '',
          marketplace: item.marketplace ?? '',
          asin: item.asin ?? '',
          mrp: item.mrp ?? '',
          afkRate: item.afkRate ?? '',
          warehouseQty: String(item.warehouseQty ?? 0),
        }
      : EMPTY,
  );
  const [rows, setRows] = useState<VendorRow[]>(
    item?.vendors.length ? item.vendors.map((v) => ({ vendorId: v.vendor.id, whRate: v.whRate ?? '' })) : [{ vendorId: '', whRate: '' }],
  );

  useEffect(() => {
    api<{ vendors: Vendor[] }>('/vendors').then((r) => setVendors(r.vendors)).catch((e) => setError(e.message));
    function refreshOptions() {
      Promise.all(itemLists.map(async (list) => {
        const { items } = await api<{ items: LookupItem[] }>(list.path);
        return [list.field, items] as const;
      })).then((entries) => {
        setOptions(Object.fromEntries(entries));
        setLookupError('');
      }).catch((e) => setLookupError(e.message));
    }
    refreshOptions();
    window.addEventListener('focus', refreshOptions);
    return () => window.removeEventListener('focus', refreshOptions);
  }, []);

  const suggestedSku = [form.styleId || form.name, form.colour, form.size]
    .map((part) => part.trim().toUpperCase().replace(/[^\p{L}\p{N}]+/gu, ''))
    .filter(Boolean).join('-');

  const set = (k: keyof typeof EMPTY) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const setRow = (i: number, patch: Partial<VendorRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const amazonItem = isAmazon(form.marketplace);
  const amazonVendor = !form.marketplace && rows.some((row) => {
    const vendor = vendors.find((v) => v.id === row.vendorId);
    // Newly added vendors may only have a marketplace ID until the list is refreshed.
    return isAmazon(vendor?.marketplace?.name ?? options.marketplace?.find((m) => m.id === vendor?.marketplaceId)?.name);
  });

  function optionField({ field, label }: (typeof itemLists)[number]) {
    const choices = options[field] ?? [];
    const value = form[field];
    return (
      <div key={field} className="field">
        <label htmlFor={'item-' + field}>{label}</label>
        <select id={'item-' + field} className="input" value={value} onChange={set(field)}>
          <option value="">{field === 'marketplace' ? 'Amazon (default)' : 'Select ' + label.toLowerCase()}</option>
          {value && !choices.some((o) => o.name === value) && <option value={value}>{value}</option>}
          {choices.filter((o) => o.isActive || o.name === value).map((o) => (
            <option key={o.id} value={o.name}>{o.name}{o.isActive ? '' : ' (disabled)'}</option>
          ))}
        </select>
      </div>
    );
  }

  const asinField = (required: boolean) => (
    <div className="field">
      <label htmlFor="iasin">ASIN <small className="muted">({required ? 'required' : form.marketplace ? 'optional' : 'for Amazon'})</small></label>
      <input id="iasin" className="input" value={form.asin} onChange={set('asin')} required={required}
        pattern={required ? '.*\\S.*' : undefined} title="Enter the Amazon ASIN" />
    </div>
  );

  function next(formEl: HTMLFormElement) {
    if (formEl.reportValidity()) setStep(1);
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // Enter on the first step moves on instead of saving
    if (step === 0) return next(e.currentTarget);
    setError('');
    const body = {
      ...form,
      mrp: form.mrp === '' ? null : Number(form.mrp),
      afkRate: form.afkRate === '' ? null : Number(form.afkRate),
      warehouseQty: form.warehouseQty === '' ? 0 : Number(form.warehouseQty),
      vendors: rows.map((r) => ({ vendorId: r.vendorId, whRate: Number(r.whRate) })),
    };
    try {
      if (item) await api(`/products/${item.id}`, { method: 'PATCH', body });
      else await api('/products', { body });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    }
  }

  return (
    <form ref={formRef} className="card stack step-form" style={{ padding: 24, marginBottom: 24 }} onSubmit={submit}>
      <ol className="steps">
        {STEPS.map((label, i) => (
          <li key={label} className={i === step ? 'step active' : i < step ? 'step done' : 'step'}>
            <span className="step-num">{i < step ? '✓' : i + 1}</span>
            {label}
          </li>
        ))}
      </ol>

      {error && <div className="alert">{error}</div>}

      {step === 0 && (
        <>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 16 }}>
          <div className="field">
            <label htmlFor="isku">Item SKU <small className="muted">(required)</small></label>
            <input id="isku" className="input" value={form.sku} onChange={set('sku')} required pattern=".*\S.*" title="Enter the item SKU" />
          </div>
          <div className="field">
            <label htmlFor="iname">Item name</label>
            <input id="iname" className="input" value={form.name} onChange={set('name')} required />
          </div>
          {optionField(marketplaceList)}
          {asinField(amazonItem)}
          <div className="field">
            <label htmlFor="imaster">Master SKU</label>
            <input id="imaster" className="input" value={masterSkuOf(form.sku)} readOnly disabled placeholder="Auto" />
          </div>
          <div className="field">
            <label htmlFor="imrp">MRP</label>
            <input id="imrp" className="input" type="number" min={0} step="0.01" value={form.mrp} onChange={set('mrp')} />
          </div>
          <div className="field">
            <label htmlFor="iafk">AFK TP (without GST)</label>
            <input id="iafk" className="input" type="number" min={0} step="0.01" value={form.afkRate} onChange={set('afkRate')} />
          </div>
          <div className="field">
            <label htmlFor="iwhqty">AFK warehouse stock</label>
            <input id="iwhqty" className="input" type="number" min={0} step={1} value={form.warehouseQty} onChange={set('warehouseQty')} />
            <small className="muted">Free units at DA AFK. Increases on GRN; used first when segregating a Cocoblue sales order.</small>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <strong>Item attributes <small className="muted">(optional)</small></strong>
          {isAdmin && <a href="/master-data" target="_blank" rel="noreferrer">Manage options ↗</a>}
        </div>
        {lookupError && <div className="alert" role="alert">{lookupError}</div>}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: 16 }}>
          <div className="field">
            <label htmlFor="istyle">Style / design ID</label>
            <input id="istyle" className="input" placeholder="e.g. CK101" value={form.styleId} onChange={set('styleId')} />
          </div>
          {itemLists.filter((list) => list !== marketplaceList).map(optionField)}
        </div>
        {!item && !form.sku && (form.styleId.trim() || form.name.trim()) && form.size && suggestedSku && (
          <div>
            <button type="button" className="btn btn-quiet" style={{ maxWidth: '100%', whiteSpace: 'normal', overflowWrap: 'anywhere' }}
              onClick={() => setForm({ ...form, sku: suggestedSku })}>Use suggested SKU · {suggestedSku}</button>
          </div>
        )}
        {!item && <small className="muted">Use the SKU from your order sheet, or enter an item name or style ID and choose a size for a suggested SKU. On the next step, add up to five vendors for this item before saving.</small>}
        </>
      )}

      {step === 1 && (
        <div className="stack">
          <div>
            <strong>Vendors for this item ({rows.length}/{MAX_VENDORS})</strong>
            <p className="muted">Add each vendor and their wholesale rate. All selected vendors are saved together with this Item SKU.</p>
          </div>
          {rows.map((row, i) => {
            const profit = profitOf(row.whRate, form.afkRate);
            const taken = new Set(rows.filter((_, j) => j !== i).map((r) => r.vendorId));
            return (
              <div key={i} className="vendor-row">
                <div className="field">
                  <label htmlFor={`vr${i}`}>Vendor {i + 1}</label>
                  <select
                    id={`vr${i}`}
                    className="input"
                    value={row.vendorId}
                    onChange={(e) => (e.target.value === NEW_VENDOR ? setAddingFor(i) : setRow(i, { vendorId: e.target.value }))}
                    required
                  >
                    <option value="">Select vendor</option>
                    {vendors
                      .filter((v) => !taken.has(v.id) && (v.isActive || v.id === row.vendorId))
                      .map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name}
                        </option>
                      ))}
                    {isAdmin && <option value={NEW_VENDOR}>+ Add new vendor</option>}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor={`vw${i}`}>Wh TP (without GST)</label>
                  <input id={`vw${i}`} className="input" type="number" min={0} step="0.01" value={row.whRate} onChange={(e) => setRow(i, { whRate: e.target.value })} required />
                </div>
                <div className="field">
                  <label>Profit</label>
                  <input className="input" value={profit ? rupees(profit.amount) : ''} readOnly disabled placeholder="Auto" />
                </div>
                <div className="field">
                  <label>Profit %</label>
                  <input className="input" value={profit?.percent != null ? `${profit.percent.toFixed(2)}%` : ''} readOnly disabled placeholder="Auto" />
                </div>
                <div className="vendor-row-actions">
                  {rows.length > 1 && (
                    <button
                      type="button"
                      className="btn btn-danger btn-icon"
                      aria-label={`Remove vendor ${i + 1}`}
                      title="Remove vendor"
                      onClick={() => setRows(rows.filter((_, j) => j !== i))}
                    >
                      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
                        <path d="M4 12h16" />
                      </svg>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          {rows.length < MAX_VENDORS && (
            <button type="button" className="btn btn-quiet" style={{ justifySelf: 'start' }} onClick={() => setRows([...rows, { vendorId: '', whRate: '' }])}>
              + Add another vendor
            </button>
          )}
          {amazonVendor && (
            <div className="stack">
              <small className="muted">A selected vendor sells on Amazon. Enter an ASIN or choose a different marketplace in Item details.</small>
              {asinField(true)}
            </div>
          )}
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', gap: 8 }}>
          {step === 1 && (
            <button type="button" className="btn btn-quiet" onClick={() => setStep(0)}>
              Back
            </button>
          )}
          {/* only when editing an existing item, so the edit form can be closed */}
          {item && onCancel && (
            <button type="button" className="btn btn-danger" onClick={onCancel}>
              Cancel
            </button>
          )}
        </div>
        {step === 0 ? (
          // distinct keys: otherwise React reuses this element as the submit button mid-click and the click saves the form
          <button key="next" type="button" className="btn" onClick={(e) => next(e.currentTarget.form!)}>
            Next
          </button>
        ) : (
          <button key="save" className="btn">{item ? 'Save changes' : 'Save SKU'}</button>
        )}
      </div>

      {addingFor !== null && (
        <VendorModal
          onClose={() => setAddingFor(null)}
          onSaved={(v) => {
            // the new vendor joins the dropdowns and is picked for the row that asked for it
            setVendors((list) => [...list, v].sort((a, b) => a.name.localeCompare(b.name)));
            setRow(addingFor, { vendorId: v.id });
            setAddingFor(null);
          }}
        />
      )}
    </form>
  );
}
