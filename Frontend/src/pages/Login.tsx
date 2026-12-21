import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { api, NOTICE_KEY } from '../lib/api';
import { Logo } from '../components/Logo';
import { ParticleText } from '../components/ParticleText';
import { PasswordInput } from '../components/PasswordInput';
import { useTheme } from '../theme/Theme';

const YEAR = new Date().getFullYear();

export function Login() {
  const { login } = useAuth();
  const { theme } = useTheme();
  const navigate = useNavigate();
  const [firstRun, setFirstRun] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  // the reason a signed-in person was sent back here (for example their account was disabled); it stays until they try to sign in
  const [error, setError] = useState(() => {
    try {
      return sessionStorage.getItem(NOTICE_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ hasUsers: boolean }>('/auth/status')
      .then((r) => setFirstRun(!r.hasUsers))
      .catch(() => {});
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    try {
      sessionStorage.removeItem(NOTICE_KEY);
    } catch {
      // storage blocked: nothing to clear
    }
    setBusy(true);
    try {
      if (firstRun) await api('/auth/register', { body: { name, phone, password } });
      await login(phone, password);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <section className="auth-brand">
        <Logo size="lg" />
        <div>
          <h2>
            Orders, purchasing and payments, <span>in one place.</span>
          </h2>
          <ul className="auth-points">
            <li>From buyer order to factory PO</li>
            <li>Track every delivery and challan</li>
            <li>Know what is owed, and what is due</li>
          </ul>
        </div>
        <p className="auth-foot">© {YEAR} DA AFK. All rights reserved.</p>
      </section>
      <section className="auth-panel">
        <div className="auth-box">
          <div className="auth-mobile-logo">
            <Logo tone="auto" />
          </div>
          <div className="auth-head">
            <ParticleText
              text={firstRun ? 'Set up your account' : 'Welcome back'}
              className="auth-particle-text"
              primaryColor={theme === 'dark' ? '#f5f5f5' : '#000000'}
              accentColor={theme === 'dark' ? '#f5f5f5' : '#000000'}
            />
            <p className="muted">
              {firstRun ? 'Create the administrator to get started.' : 'Sign in with your phone number.'}
            </p>
          </div>
        <form className="card auth-form" onSubmit={submit}>
          {firstRun && (
            <div className="field">
              <label htmlFor="name">Name</label>
              <input id="name" className="input" value={name} onChange={(e) => setName(e.target.value)} required />
            </div>
          )}
          <div className="field">
            <label htmlFor="phone">Phone number</label>
            <input
              id="phone"
              className="input"
              type="tel"
              inputMode="tel"
              placeholder="98765 43210"
              autoComplete="username"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <PasswordInput
              id="password"
              autoComplete={firstRun ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>
          {error && <div className="alert">{error}</div>}
          <button className="btn btn-block" disabled={busy}>
            {busy ? 'Please wait…' : firstRun ? 'Create account' : 'Continue'}
          </button>
        </form>
        </div>
      </section>
    </div>
  );
}
