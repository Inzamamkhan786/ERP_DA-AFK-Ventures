import { useEffect, useRef } from 'react';
import { tokenStore } from './api';

/**
 * Live updates. One stream to the server is shared by the whole app. When anyone saves a change the server pings it, and
 * every page that asked to be kept fresh reloads its data. The page also reloads when you come back to the tab, after the
 * connection drops and returns, and every 30 seconds as a safety net.
 */
type Listener = () => void;

const listeners = new Set<Listener>();
let stop: (() => void) | null = null;
let debounce: number | undefined;

/** Several changes in a burst cause a single reload. */
function notify() {
  window.clearTimeout(debounce);
  debounce = window.setTimeout(() => listeners.forEach((fn) => fn()), 250);
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = window.setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { window.clearTimeout(t); resolve(); }, { once: true });
  });

async function listen(signal: AbortSignal) {
  let connectedBefore = false;
  while (!signal.aborted) {
    try {
      const token = tokenStore.get();
      if (token) {
        const res = await fetch('/api/events', { headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' }, signal });
        if (res.ok && res.body) {
          // anything that changed while the connection was down is picked up now
          if (connectedBefore) notify();
          connectedBefore = true;
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const messages = buffer.split('\n\n');
            buffer = messages.pop() ?? '';
            if (messages.some((m) => m.includes('event: changed'))) notify();
          }
        }
      }
    } catch {
      if (signal.aborted) return;
    }
    await sleep(3000, signal);
  }
}

function start() {
  const controller = new AbortController();
  void listen(controller.signal);
  const onVisible = () => { if (document.visibilityState === 'visible') notify(); };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('focus', notify);
  const poll = window.setInterval(() => { if (document.visibilityState === 'visible') notify(); }, 30_000);
  return () => {
    controller.abort();
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('focus', notify);
    window.clearInterval(poll);
    window.clearTimeout(debounce);
  };
}

/** Calls `refresh` whenever data may have changed. Returns a function that stops listening. */
export function subscribeLive(refresh: Listener): () => void {
  listeners.add(refresh);
  if (listeners.size === 1) stop = start();
  return () => {
    listeners.delete(refresh);
    if (!listeners.size) {
      stop?.();
      stop = null;
    }
  };
}

/** Keeps a page's data fresh: `refresh` runs whenever something changes anywhere. It should reload quietly, without a loading state. */
export function useLive(refresh: () => unknown) {
  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  });
  useEffect(() => subscribeLive(() => { void Promise.resolve(latest.current()).catch(() => {}); }), []);
}
