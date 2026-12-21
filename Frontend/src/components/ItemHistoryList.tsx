import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import type { ItemUpload } from '../lib/types';
import { formatDateTime } from '../lib/dates';
import { SortBar, SortTh, useSort } from './sorting';

/** Every bulk upload and manual SKU, newest first, each with a View button for its items. */
export function ItemHistoryList() {
  const [uploads, setUploads] = useState<ItemUpload[]>([]);
  const [error, setError] = useState('');
  const { sorted, sorting } = useSort(
    uploads,
    {
      when: (u) => new Date(u.createdAt).getTime(),
      source: (u) => (u.isManual ? 'Manual' : u.fileName),
      by: (u) => u.createdBy?.name ?? null,
      created: (u) => u.created,
      updated: (u) => u.updated,
      skipped: (u) => u.skipped,
      items: (u) => u._count?.items ?? 0,
    },
    { key: 'when', dir: 'desc' },
    'erp:sort:item-history',
  );

  useEffect(() => {
    api<{ uploads: ItemUpload[] }>('/products/uploads')
      .then((r) => setUploads(r.uploads))
      .catch((e) => setError(e.message));
  }, []);

  return (
    <>
      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}
      <SortBar
        sorting={sorting}
        options={[
          { key: 'when', label: 'When' },
          { key: 'source', label: 'Source' },
          { key: 'by', label: 'By' },
          { key: 'created', label: 'New' },
          { key: 'updated', label: 'Updated' },
          { key: 'skipped', label: 'Skipped' },
          { key: 'items', label: 'Items now' },
        ]}
      />
      <div className="card table-wrap">
        <table className="cards dense">
          <thead>
            <tr>
              <SortTh label="When" k="when" sorting={sorting} />
              <SortTh label="Source" k="source" sorting={sorting} />
              <SortTh label="By" k="by" sorting={sorting} />
              <SortTh label="New" k="created" sorting={sorting} />
              <SortTh label="Updated" k="updated" sorting={sorting} />
              <SortTh label="Skipped" k="skipped" sorting={sorting} />
              <SortTh label="Items now" k="items" sorting={sorting} />
              <th />
            </tr>
          </thead>
          <tbody>
            {sorted.map((u) => (
              <tr key={u.id}>
                <td className="muted">{formatDateTime(u.createdAt)}</td>
                <td>{u.isManual ? <span className="badge">Manual</span> : u.fileName}</td>
                <td className="muted">{u.createdBy?.name ?? '—'}</td>
                <td>{u.created}</td>
                <td>{u.updated}</td>
                <td>{u.skipped}</td>
                <td>{u._count?.items ?? 0}</td>
                <td>
                  <Link to={`/items/history/${u.id}`} className="btn btn-quiet btn-sm">
                    View
                  </Link>
                </td>
              </tr>
            ))}
            {!uploads.length && (
              <tr>
                <td colSpan={8} className="muted">
                  Nothing yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
