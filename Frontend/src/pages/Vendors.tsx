import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useLive } from '../lib/live';
import { useAuth } from '../auth/AuthContext';
import { VendorBulkUpload } from '../components/VendorBulkUpload';
import { VendorModal } from '../components/VendorModal';
import { DisableVendorModal } from '../components/DisableVendorModal';
import type { Vendor } from '../lib/types';
import { SortBar, SortTh, useSort } from '../components/sorting';

type Tab = 'list' | 'bulk';

export function Vendors() {
  const isAdmin = useAuth().user?.role === 'ADMIN';
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Vendor | null>(null);
  const [disabling, setDisabling] = useState<Vendor | null>(null);
  const [tab, setTab] = useState<Tab>('list');
  const load = () =>
    api<{ vendors: Vendor[] }>('/vendors')
      .then((r) => setVendors(r.vendors))
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));

  useEffect(() => {
    load();
  }, []);
  useLive(load);

  function closeForm() {
    setAdding(false);
    setEditing(null);
  }

  async function enable(v: Vendor) {
    try {
      await api(`/vendors/${v.id}`, { method: 'PATCH', body: { isActive: true } });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    }
  }

  const filtered = vendors.filter((v) => [v.name, v.phone, v.gstin, v.warehouseName, v.category?.name].some((value) => value?.toLowerCase().includes(query.trim().toLowerCase())));
  const { sorted, sorting } = useSort(filtered, {
    name: (v) => v.name,
    status: (v) => Number(v.isActive),
    products: (v) => v._count?.productLinks ?? 0,
    tat: (v) => v.tatDays,
    warehouse: (v) => v.warehouseName ?? '',
    category: (v) => v.category?.name ?? '',
  }, { key: isAdmin ? 'warehouse' : 'name', dir: 'asc' }, 'erp:sort:vendors');

  return (
    <>
      <header className="page-head tone-amber" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 16 }}>
        <div>
          <h1>Vendors</h1>
          <p>Suppliers that fulfil your purchase orders.</p>
        </div>
        {isAdmin && tab === 'list' && (
          <button
            className="btn"
            onClick={() => {
              setAdding(true);
            }}
          >
            Add vendor
          </button>
        )}
      </header>

      {isAdmin && (
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'list'} className={tab === 'list' ? 'tab active' : 'tab'} onClick={() => setTab('list')}>
            All vendors
          </button>
          <button role="tab" aria-selected={tab === 'bulk'} className={tab === 'bulk' ? 'tab active' : 'tab'} onClick={() => setTab('bulk')}>
            Bulk upload
          </button>
        </div>
      )}

      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}

      {isAdmin && (adding || editing) && (
        <VendorModal
          vendor={editing ?? undefined}
          onClose={closeForm}
          onSaved={() => {
            closeForm();
            load();
          }}
        />
      )}

      {isAdmin && disabling && (
        <DisableVendorModal
          vendor={disabling}
          onClose={() => setDisabling(null)}
          onDisabled={() => {
            setDisabling(null);
            load();
          }}
        />
      )}

      {tab === 'bulk' && isAdmin ? (
        <VendorBulkUpload onImported={() => { void load(); }} />
      ) : (
        <>
          <div className="list-toolbar">
            <span className="muted">{query ? `${filtered.length} of ${vendors.length}` : vendors.length} vendors</span>
            <input className="input search-box" type="search" aria-label="Search vendors" placeholder={isAdmin ? 'Search warehouse, vendor contact, phone or GSTIN' : 'Search name, phone, GSTIN or warehouse'} value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <div className="mobile-sort"><SortBar sorting={sorting} options={isAdmin
            ? [{ key: 'warehouse', label: 'Warehouse' }, { key: 'name', label: 'Vendor contact' }, { key: 'category', label: 'Category' }, { key: 'tat', label: 'TAT' }, { key: 'products', label: 'Products' }, { key: 'status', label: 'Status' }]
            : [{ key: 'name', label: 'Vendor' }, { key: 'category', label: 'Category' }, { key: 'warehouse', label: 'Warehouse' }, { key: 'tat', label: 'TAT' }, { key: 'products', label: 'Products' }, { key: 'status', label: 'Status' }]} /></div>
          <div className="card table-wrap">
            <table className="cards nowrap">
              <thead><tr>
                {isAdmin ? (
                  <>
                    <SortTh label="Warehouse" k="warehouse" sorting={sorting} />
                    <SortTh label="Vendor contact" k="name" sorting={sorting} />
                    <th>Phone</th>
                    <SortTh label="Category" k="category" sorting={sorting} />
                  </>
                ) : (
                  <>
                    <SortTh label="Vendor" k="name" sorting={sorting} />
                    <th>Phone</th>
                    <SortTh label="Category" k="category" sorting={sorting} />
                    <SortTh label="Warehouse" k="warehouse" sorting={sorting} />
                  </>
                )}
                <SortTh label="TAT" k="tat" sorting={sorting} />
                <SortTh label="Products" k="products" sorting={sorting} />
                <SortTh label="Status" k="status" sorting={sorting} />
                {isAdmin && <th>Actions</th>}
              </tr></thead>
              <tbody>
                {sorted.map((v) => <tr key={v.id}>
                  {isAdmin ? (
                    <>
                      <td>{v.warehouseName || '—'}</td>
                      <td><Link className="record-link" to={`/vendors/${v.id}`}>{v.name}</Link><span className="cell-subtext">{v.gstin || 'No GSTIN'}</span></td>
                      <td>{v.phone || '—'}</td>
                      <td>{v.category?.name || '—'}</td>
                    </>
                  ) : (
                    <>
                      <td><Link className="record-link" to={`/vendors/${v.id}`}>{v.name}</Link><span className="cell-subtext">{v.gstin || 'No GSTIN'}</span></td>
                      <td>{v.phone || '—'}</td>
                      <td>{v.category?.name || '—'}</td>
                      <td>{v.warehouseName || '—'}</td>
                    </>
                  )}
                  <td>{v.tatDays === null ? '—' : `${v.tatDays} ${v.tatDays === 1 ? 'day' : 'days'}`}</td>
                  <td>{v._count?.productLinks ?? 0}</td>
                  <td><span className={v.isActive ? 'status status-on' : 'status status-off'}>{v.isActive ? 'Active' : 'Disabled'}</span></td>
                  {isAdmin && <td><div className="row-actions"><button className="btn btn-quiet btn-sm" onClick={() => setEditing(v)}>Edit</button><button className="btn btn-quiet btn-sm" onClick={() => (v.isActive ? setDisabling(v) : void enable(v))}>{v.isActive ? 'Disable' : 'Enable'}</button></div></td>}
                </tr>)}
                {!sorted.length && <tr><td colSpan={isAdmin ? 8 : 7} className="muted">{loading ? 'Loading vendors…' : query ? 'No vendors match your search.' : 'No vendors yet. An admin can add them here.'}</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
