const TOKEN_KEY = 'erp_token';

export const tokenStore = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (token: string) => localStorage.setItem(TOKEN_KEY, token),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

export class ApiError extends Error {
  status: number;
  payload?: unknown;
  constructor(status: number, message: string, payload?: unknown) {
    super(message);
    this.status = status;
    this.payload = payload;
  }
}

/** Where the reason for being signed out is kept for the sign-in page to show (it is read once, then removed). */
export const NOTICE_KEY = 'erp_notice';

/**
 * A signed-in person whose account was disabled (or whose session ended) gets a 401 on their next request.
 * Sign them out and go to the sign-in page, which tells them why. The sign-in request itself is left alone.
 */
function signOutOn401(status: number, path: string, message?: string) {
  if (status !== 401 || path.startsWith('/auth/login') || !tokenStore.get()) return;
  tokenStore.clear();
  try {
    sessionStorage.setItem(NOTICE_KEY, message?.includes('disabled') ? message : 'Your session has ended. Please sign in again.');
  } catch {
    // storage blocked: they still land on the sign-in page, just without the reason
  }
  window.location.assign('/login');
}

type Json = Record<string, unknown>;

export async function api<T>(path: string, options: { method?: string; body?: Json } = {}): Promise<T> {
  const token = tokenStore.get();
  const res = await fetch(`/api${path}`, {
    method: options.method ?? (options.body ? 'POST' : 'GET'),
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  signOutOn401(res.status, path, data.error);
  if (!res.ok) {
    const details = Array.isArray(data.details) ? data.details[0]?.message : undefined;
    throw new ApiError(res.status, details ?? data.error ?? 'Something went wrong');
  }
  return data as T;
}

/** Fetches a file with the auth header and saves it through the browser. */
export async function downloadFile(path: string, fileName: string): Promise<void> {
  const token = tokenStore.get();
  const res = await fetch(`/api${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  signOutOn401(res.status, path);
  if (!res.ok) throw new ApiError(res.status, 'Download failed');
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}

/** Sends a file as the raw request body (the server parses the spreadsheet). */
export async function uploadFile<T>(path: string, file: File, params: Record<string, string> = {}): Promise<T> {
  const token = tokenStore.get();
  const qs = new URLSearchParams({ filename: file.name, ...params });
  const res = await fetch(`/api${path}?${qs}`, {
    method: 'POST',
    headers: { 'Content-Type': file.type || 'application/octet-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  signOutOn401(res.status, path, data.error);
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'Upload failed', data);
  return data as T;
}
