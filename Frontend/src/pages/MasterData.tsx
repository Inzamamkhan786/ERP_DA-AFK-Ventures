import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../auth/AuthContext';
import { itemDetails, itemLists, sharedLists, vendorDetails, type MasterList } from '../lib/masterData';
import type { LookupItem } from '../lib/types';
import '../styles/master-data.css';

const groups = [
  { title: 'Items & vendors', lists: sharedLists },
  { title: 'Item details', lists: itemDetails },
  { title: 'Vendor details', lists: vendorDetails },
];
const lists = [...itemLists, ...vendorDetails];

function usage(item: LookupItem) {
  const { products, vendors } = item._count ?? {};
  return [
    products != null && products + (products === 1 ? ' SKU' : ' SKUs'),
    vendors != null && vendors + (vendors === 1 ? ' vendor' : ' vendors'),
  ].filter(Boolean).join(' · ');
}

function ListEditor({ list }: { list: MasterList }) {
  const isAdmin = useAuth().user?.role === 'ADMIN';
  const [items, setItems] = useState<LookupItem[]>([]);
  const [editing, setEditing] = useState<LookupItem | null>(null);
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    api<{ items: LookupItem[] }>(list.path)
      .then((r) => { if (active) setItems(r.items); })
      .catch((e) => { if (active) setError(e.message); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [list.path]);

  async function save(item: LookupItem | null, body: { name: string } | { isActive: boolean }) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api<{ item: LookupItem }>(item ? list.path + '/' + item.id : list.path, {
        method: item ? 'PATCH' : 'POST', body,
      });
      const saved = { ...result.item, _count: item?._count ?? {
        products: itemLists.some((l) => l.path === list.path) ? 0 : undefined,
        vendors: itemDetails.some((l) => l.path === list.path) ? undefined : 0,
      } };
      setItems((old) => [...old.filter((i) => i.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name)));
      if ('name' in body) {
        setName('');
        setEditing(null);
        setQuery('');
      }
      setNotice(saved.name + (!item ? ' added.' : 'name' in body ? ' updated.' : saved.isActive ? ' enabled.' : ' disabled.'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save this option.');
    } finally {
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (name.trim() && !busy) void save(editing, { name: name.trim() });
  }

  function edit(item: LookupItem | null) {
    setEditing(item);
    setName(item?.name ?? '');
    setError('');
    setNotice('');
    if (item) document.getElementById('option-name')?.focus();
  }

  const visible = items.filter((i) => i.name.toLowerCase().includes(query.trim().toLowerCase()));
  const active = items.filter((i) => i.isActive).length;
  return (
    <section className="card master-editor" aria-label={list.title}>
      <div className="master-heading">
        <div><h2>{list.title}</h2><p className="muted">{list.hint}</p></div>
        <span className="muted">{active} active · {items.length} total</span>
      </div>
      {isAdmin && (
        <form onSubmit={submit} className="master-add">
          <input id="option-name" className="input" aria-label={list.label + ' name'} placeholder={'New ' + list.label.toLowerCase() + ' name'} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} required />
          <button className="btn" disabled={busy || !name.trim()}>{editing ? 'Save changes' : '+ Add ' + (list.field === 'poChannel' ? list.label : list.label.toLowerCase())}</button>
          {editing && <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => edit(null)}>Cancel</button>}
        </form>
      )}
      {editing && <p className="muted">Renaming <strong>{editing.name}</strong> updates all linked records. SKU codes stay the same.</p>}
      {error && <div className="alert" role="alert">{error}</div>}
      {notice && <div role="status" className="master-notice">{notice}</div>}
      <div className="master-tools">
        <input type="search" className="input" aria-label={'Search ' + list.title} placeholder={'Search ' + list.title.toLowerCase()} value={query} onChange={(e) => setQuery(e.target.value)} />
        <span className="muted">Disabled options stay on existing records.</span>
      </div>
      <ul className="master-rows" aria-busy={busy}>
        {visible.map((i) => (
          <li key={i.id}>
            <div><strong>{i.name}</strong><small className="muted">{usage(i)}</small></div>
            <span className={i.isActive ? 'master-status active-option' : 'master-status'}>{i.isActive ? 'Active' : 'Disabled'}</span>
            {isAdmin && <div className="master-actions">
              <button className="btn btn-quiet btn-sm" disabled={busy} onClick={() => edit(i)} aria-label={'Rename ' + i.name}>Rename</button>
              <button className="btn btn-quiet btn-sm" disabled={busy || !!editing} onClick={() => save(i, { isActive: !i.isActive })} aria-label={(i.isActive ? 'Disable ' : 'Enable ') + i.name}>
                {i.isActive ? 'Disable' : 'Enable'}
              </button>
            </div>}
          </li>
        ))}
      </ul>
      {!visible.length && !error && <p className="muted master-empty">{busy ? 'Loading…' : query ? 'No matching options.' : 'No options added yet.'}</p>}
    </section>
  );
}

export function MasterData() {
  const [params, setParams] = useSearchParams();
  const selected = lists.find((l) => l.field === params.get('list')) ?? itemLists[0];
  return (
    <>
      <header className="page-head">
        <h1>Master data</h1>
        <p>Manage the options used in item and vendor forms.</p>
      </header>
      <div className="master-layout">
        <nav className="card master-nav" aria-label="Master data lists">
          {groups.map((group) => <div key={group.title}>
            <h2>{group.title}</h2>
            {group.lists.map((l) => <button key={l.field} aria-current={selected === l ? 'page' : undefined} onClick={() => setParams({ list: l.field })}>{l.title}</button>)}
          </div>)}
        </nav>
        <ListEditor key={selected.path} list={selected} />
      </div>
    </>
  );
}
