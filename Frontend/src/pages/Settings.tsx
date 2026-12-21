import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useAuth } from '../auth/AuthContext';
import { PasswordInput } from '../components/PasswordInput';
import { UsersPanel } from '../components/UsersPanel';
import { STAFF_NAV, type NavKey } from '../lib/nav';
import type { User } from '../lib/types';

export function Settings() {
  const isAdmin = useAuth().user?.role === 'ADMIN';
  const [currentPassword, setCurrent] = useState('');
  const [newPassword, setNew] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setDone(false);
    setBusy(true);
    try {
      await api('/auth/change-password', { body: { currentPassword, newPassword } });
      setDone(true);
      setCurrent('');
      setNew('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <header className="page-head tone-rose">
        <h1>Settings</h1>
        <p>{isAdmin ? 'Your password, your sidebar, and who can sign in.' : 'Change your password.'}</p>
      </header>
      <form className="card form-card stack" style={{ maxWidth: 760 }} onSubmit={submit}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 16 }}>
          <div className="field">
            <label htmlFor="cur">Current password</label>
            <PasswordInput id="cur" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrent(e.target.value)} required />
          </div>
          <div className="field">
            <label htmlFor="new">New password</label>
            <PasswordInput id="new" autoComplete="new-password" minLength={8} value={newPassword} onChange={(e) => setNew(e.target.value)} required />
          </div>
        </div>
        {error && <div className="alert">{error}</div>}
        {done && <div className="alert alert-ok">Password updated.</div>}
        <button className="btn" style={{ alignSelf: 'flex-start' }} disabled={busy}>
          Update password
        </button>
      </form>

      {isAdmin && <PpoPanel />}
      {isAdmin && <SidebarPanel />}
      {isAdmin && <UsersPanel />}
    </>
  );
}

/** Company switch for Pre Purchase Orders. Off hides the PPO step for everyone. */
function PpoPanel() {
  const [ppoEnabled, setPpoEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api<{ ppoEnabled: boolean }>('/settings')
      .then((r) => setPpoEnabled(r.ppoEnabled))
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load this setting'));
  }, []);

  async function save(next: boolean) {
    setSaving(true);
    setSaved(false);
    setError('');
    try {
      const r = await api<{ ppoEnabled: boolean }>('/settings', { method: 'PUT', body: { ppoEnabled: next } });
      setPpoEnabled(r.ppoEnabled);
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card form-card stack" style={{ maxWidth: 760, marginTop: 24 }}>
      <div>
        <h2 style={{ fontSize: 18, margin: 0 }}>Pre Purchase Orders</h2>
        <p className="muted" style={{ marginTop: 4 }}>
          On: vendors confirm quantities on a Pre Purchase Order before purchase orders are created.
          Off: after segregation, draft purchase orders are created automatically. If a vendor accepts only part of a PO, the rest goes to another vendor. Only an admin can raise a PO.
        </p>
      </div>
      <label className="nav-pref">
        <input
          type="checkbox"
          checked={ppoEnabled === true}
          disabled={ppoEnabled === null || saving}
          onChange={(e) => save(e.target.checked)}
        />
        <span>Use Pre Purchase Orders</span>
      </label>
      {error && <div className="alert">{error}</div>}
      {saved && !error && <div className="alert alert-ok">{ppoEnabled ? 'Pre Purchase Orders are on.' : 'Pre Purchase Orders are off. Purchase orders are created after segregation.'}</div>}
    </section>
  );
}

/** Lets an admin hide sidebar pages they do not use. Saved to their account, so it follows them to any device. */
function SidebarPanel() {
  const { user, updateUser } = useAuth();
  const hidden = new Set(user?.hiddenNav ?? []);
  const [saving, setSaving] = useState<NavKey | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');

  async function toggle(key: NavKey) {
    const next = new Set(hidden);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setSaving(key);
    setSaved(false);
    setError('');
    try {
      const r = await api<{ user: User }>('/auth/me/hidden-nav', { method: 'PUT', body: { hidden: [...next] } });
      updateUser(r.user);
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setSaving(null);
    }
  }

  return (
    <section className="card form-card stack" style={{ maxWidth: 760, marginTop: 24 }}>
      <div>
        <h2 style={{ fontSize: 18, margin: 0 }}>Sidebar</h2>
        <p className="muted" style={{ marginTop: 4 }}>Untick a page to hide it from your sidebar. Only your sidebar changes; the page still opens from links, and Settings always stays.</p>
      </div>
      <div className="nav-prefs">
        {STAFF_NAV.map((item) => (
          <label key={item.key} className="nav-pref">
            <input type="checkbox" checked={!hidden.has(item.key)} disabled={saving !== null} onChange={() => toggle(item.key)} />
            <span>{item.label}</span>
          </label>
        ))}
      </div>
      {error && <div className="alert">{error}</div>}
      {saved && !error && <div className="alert alert-ok">Saved. Your sidebar is updated.</div>}
    </section>
  );
}
