import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../lib/api';

interface LineInput { sku: string; qty: string; unitCost: string }
interface ItemSuggestion { sku: string; name: string | null; afkRate: string | null }
const emptyLine = (): LineInput => ({ sku: '', qty: '1', unitCost: '' });

export function ManualSalesOrder({ onCreated }: { onCreated: (id: string) => void }) {
  const [poNo, setPoNo] = useState('');
  const [expectedDate, setExpectedDate] = useState('');
  const [lines, setLines] = useState<LineInput[]>([emptyLine()]);
  const [search, setSearch] = useState('');
  const [suggestions, setSuggestions] = useState<ItemSuggestion[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!search.trim()) { setSuggestions([]); return; }
    let active = true;
    const timer = window.setTimeout(() => {
      void api<{ products: ItemSuggestion[] }>(`/products?q=${encodeURIComponent(search.trim())}`)
        .then((result) => { if (active) setSuggestions(result.products); })
        .catch(() => { if (active) setSuggestions([]); });
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [search]);

  const edit = (index: number, key: keyof LineInput, value: string) => {
    setLines((current) => current.map((line, i) => i === index ? { ...line, [key]: value } : line));
    if (key === 'sku') setSearch(value);
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    const cleaned = lines.map((line) => ({ sku: line.sku.trim(), qty: Number(line.qty), unitCost: Number(line.unitCost) }));
    if (!poNo.trim()) { setError('Enter the sales order number'); return; }
    if (cleaned.some((line, i) => !line.sku || !Number.isInteger(line.qty) || line.qty <= 0 || !lines[i].unitCost.trim() || !Number.isFinite(line.unitCost) || line.unitCost < 0)) {
      setError('Enter an item SKU, whole quantity, and unit cost for every line'); return;
    }
    if (new Set(cleaned.map((line) => line.sku.toLowerCase())).size !== cleaned.length) { setError('List each SKU only once'); return; }
    setBusy(true);
    try {
      const result = await api<{ id: string }>('/purchase-orders/manual', { method: 'POST', body: { poNo: poNo.trim(), expectedDate: expectedDate || null, lines: cleaned } });
      onCreated(result.id);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not create sales order'); }
    finally { setBusy(false); }
  }

  return <form className="card" onSubmit={(event) => void submit(event)} style={{ padding: 22 }}>
    <h2>Add Sales Order</h2>
    <p className="muted">Enter the sales order number and SKUs. After saving, review the vendors.</p>
    {error && <div className="alert" style={{ marginBottom: 16 }}>{error}</div>}
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, marginBottom: 20 }}>
      <label style={{ flex: '1 1 240px' }}>Sales order number<input className="input" required maxLength={100} value={poNo} onChange={(e) => setPoNo(e.target.value)} placeholder="e.g. AMZ-001" /></label>
      <label style={{ flex: '1 1 200px' }}>Expected date<input className="input" type="date" value={expectedDate} onChange={(e) => setExpectedDate(e.target.value)} /></label>
    </div>
    <h3>Items</h3>
    <datalist id="manual-sales-order-skus">{suggestions.map((item) => <option key={item.sku} value={item.sku} label={item.name || item.sku} />)}</datalist>
    <div style={{ display: 'grid', gap: 12 }}>
      {lines.map((line, index) => <div key={index} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'end', gap: 10 }}>
        <label style={{ flex: '2 1 220px' }}>Item SKU<input className="input" list="manual-sales-order-skus" required value={line.sku} onFocus={() => setSearch(line.sku)} onChange={(e) => edit(index, 'sku', e.target.value)} placeholder="Search or enter SKU from Items" /></label>
        <label style={{ flex: '1 1 110px' }}>Quantity<input className="input" type="number" min={1} step={1} required value={line.qty} onChange={(e) => edit(index, 'qty', e.target.value)} /></label>
        <label style={{ flex: '1 1 130px' }}>Unit cost (₹)<input className="input" type="number" min={0} step="0.01" required value={line.unitCost} onChange={(e) => edit(index, 'unitCost', e.target.value)} /></label>
        <button className="btn btn-quiet btn-sm" type="button" disabled={lines.length === 1} onClick={() => setLines((current) => current.filter((_, i) => i !== index))}>Remove</button>
      </div>)}
    </div>
    <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginTop: 20 }}>
      <button className="btn btn-quiet" type="button" onClick={() => setLines((current) => [...current, emptyLine()])}>Add item</button>
      <button className="btn" disabled={busy} type="submit">{busy ? 'Creating…' : 'Create Sales Order'}</button>
    </div>
  </form>;
}
