import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { ROLES, type Role, type User } from '../lib/types';
import { useAuth } from '../auth/AuthContext';
import { Modal } from './Modal';
import { PasswordInput } from './PasswordInput';

const label = (r: string) => r.charAt(0) + r.slice(1).toLowerCase();
const EMPTY = { name: '', phone: '', password: '', role: 'SALES' as Role };

/** Staff accounts for admins: list, role, enable/disable, and the Add user dialog. Vendor logins live on the Vendors page. */
export function UsersPanel() {
  const { user: me } = useAuth();
  const [users, setUsers] = useState<User[]>([]);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);

  const load = () =>
    api<{ users: User[] }>('/users')
      .then((r) => setUsers(r.users))
      .catch((e) => setError(e.message));

  useEffect(() => {
    load();
  }, []);

  function close() {
    setAdding(false);
    setForm(EMPTY);
    setFormError('');
  }

  async function patch(id: string, body: Partial<Pick<User, 'role' | 'isActive'>>) {
    setError('');
    try {
      await api(`/users/${id}`, { method: 'PATCH', body });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong');
    }
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    setFormError('');
    setBusy(true);
    try {
      await api('/auth/register', { body: form });
      close();
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section style={{ marginTop: 40 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, marginBottom: 16 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 22 }}>Users</h2>
          <p className="muted" style={{ margin: '4px 0 0' }}>Manage who can sign in and what they can do.</p>
        </div>
        <button className="btn" onClick={() => setAdding(true)}>
          Add user
        </button>
      </div>

      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}

      {adding && (
        <Modal title="Add user" onClose={close}>
          <form className="stack" onSubmit={create}>
            {formError && <div className="alert">{formError}</div>}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 16 }}>
              <div className="field">
                <label htmlFor="un">Name</label>
                <input id="un" className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
              </div>
              <div className="field">
                <label htmlFor="up">Phone number</label>
                <input id="up" className="input" type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} required />
              </div>
              <div className="field">
                <label htmlFor="upw">Password</label>
                <PasswordInput id="upw" minLength={8} autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required />
              </div>
              <div className="field">
                <label htmlFor="ur">Role</label>
                <select id="ur" className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
                  {ROLES.filter((r) => r !== 'VENDOR').map((r) => (
                    <option key={r} value={r}>
                      {label(r)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}>
              <button className="btn" disabled={busy}>
                Create user
              </button>
              <button type="button" className="btn btn-danger" onClick={close}>
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}

      <div className="card table-wrap">
        <table className="cards">
          <thead>
            <tr>
              <th>Name</th>
              <th>Phone</th>
              <th>Role</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {users.map((u) => {
              const self = u.id === me?.id;
              return (
                <tr key={u.id}>
                  <td>
                    <strong style={{ fontWeight: 500 }}>{u.name}</strong>
                    {self && <span className="badge badge-accent" style={{ marginLeft: 8 }}>You</span>}
                  </td>
                  <td className="muted">{u.phone}</td>
                  <td>
                    <select className="input input-sm" value={u.role} disabled={self} onChange={(e) => patch(u.id, { role: e.target.value as Role })}>
                      {ROLES.filter((r) => r !== 'VENDOR').map((r) => (
                        <option key={r} value={r}>
                          {label(r)}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <span className={u.isActive ? 'status status-on' : 'status status-off'}>{u.isActive ? 'Active' : 'Disabled'}</span>
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    {!self && (
                      <button className="btn btn-quiet btn-sm" onClick={() => patch(u.id, { isActive: !u.isActive })}>
                        {u.isActive ? 'Disable' : 'Enable'}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
