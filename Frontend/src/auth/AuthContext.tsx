import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, tokenStore } from '../lib/api';
import type { User } from '../lib/types';

interface AuthState {
  user: User | null;
  loading: boolean;
  login: (phone: string, password: string) => Promise<void>;
  logout: () => void;
  /** Replace the signed-in user after the server saved a change to it (e.g. sidebar preferences). */
  updateUser: (user: User) => void;
}

const AuthContext = createContext<AuthState | null>(null);

// Dev-only preview: VITE_SKIP_AUTH=true in client/.env.local skips sign-in. Never active in production builds.
const SKIP_AUTH = import.meta.env.DEV && import.meta.env.VITE_SKIP_AUTH === 'true';

const PREVIEW_USER: User = {
  id: 'preview',
  name: 'Preview Admin',
  phone: '0000000000',
  email: null,
  role: 'ADMIN',
  vendorId: null,
  isActive: true,
  createdAt: new Date(0).toISOString(),
};

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(SKIP_AUTH ? PREVIEW_USER : null);
  const [loading, setLoading] = useState(!SKIP_AUTH && Boolean(tokenStore.get()));

  const logout = useCallback(() => {
    tokenStore.clear();
    setUser(null);
  }, []);

  useEffect(() => {
    if (SKIP_AUTH || !tokenStore.get()) return;
    api<{ user: User }>('/auth/me')
      .then((r) => setUser(r.user))
      .catch(() => tokenStore.clear())
      .finally(() => setLoading(false));
  }, []);

  const login = useCallback(async (phone: string, password: string) => {
    const r = await api<{ token: string; user: User }>('/auth/login', { body: { phone, password } });
    tokenStore.set(r.token);
    setUser(r.user);
  }, []);

  const value = useMemo(() => ({ user, loading, login, logout, updateUser: setUser }), [user, loading, login, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
