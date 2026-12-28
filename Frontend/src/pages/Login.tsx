import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { api, NOTICE_KEY } from '../lib/api';
import { LoginScene } from '../components/LoginScene';
import { PasswordInput } from '../components/PasswordInput';
import { useTheme } from '../theme/Theme';
import '../styles/login.css';

const YEAR = new Date().getFullYear();

const ICONS = {
  name: <><circle cx="12" cy="8" r="4" /><path d="M4.5 20a7.5 7.5 0 0 1 15 0" /></>,
  phone: <path d="M6 3h4l1.5 5-2.3 1.6a12 12 0 0 0 5.2 5.2L16 12.5l5 1.5v4a2 2 0 0 1-2.2 2A17 17 0 0 1 4 5.2 2 2 0 0 1 6 3Z" />,
  password: <><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>,
};

function LoginField({ id, label, children }: { id: keyof typeof ICONS; label: string; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="login-input">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[id]}</svg>
        {children}
      </div>
    </div>
  );
}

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
    <div className="login">
      <section className="login-panel">
        {/* the logo file has empty space around the mark; this shows only the mark */}
        <svg className="login-logo" viewBox="84 197 646 373" role="img" aria-label="DA AFK">
          <image href={theme === 'dark' ? '/da-afk-logo.png' : '/da-afk-logo-dark.png'} width="768" height="768" />
        </svg>
        <div className="login-main">
          <h1>{firstRun ? 'Set up your account' : 'Welcome back'}</h1>
          <p>{firstRun ? 'Create the administrator to get started.' : 'Sign in with your phone number.'}</p>
          <form className="login-form" onSubmit={submit}>
            {firstRun && (
              <LoginField id="name" label="Name">
                <input id="name" className="input" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} required />
              </LoginField>
            )}
            <LoginField id="phone" label="Phone number">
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
            </LoginField>
            <LoginField id="password" label="Password">
              <PasswordInput
                id="password"
                autoComplete={firstRun ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </LoginField>
            {error && <div className="alert" role="alert">{error}</div>}
            <button className="btn btn-block" disabled={busy}>
              {busy ? 'Please wait…' : firstRun ? 'Create account' : 'Continue'}
              {!busy && (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
              )}
            </button>
          </form>
        </div>
        <p className="login-foot">© {YEAR} DA AFK. All rights reserved.</p>
      </section>
      <section className="login-art">
        <h2>Orders, purchasing and payments, in one place.</h2>
        <LoginScene />
      </section>
    </div>
  );
}
