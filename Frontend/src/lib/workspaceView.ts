import { useEffect, useState } from 'react';

export type WorkspaceView = 'PO' | 'DF';

const KEY = 'erp_vendor_view';
const EVENT = 'erp-vendor-view';

export function readWorkspaceView(): WorkspaceView {
  try {
    return localStorage.getItem(KEY) === 'DF' ? 'DF' : 'PO';
  } catch {
    return 'PO';
  }
}

export function setWorkspaceView(view: WorkspaceView) {
  try {
    localStorage.setItem(KEY, view);
  } catch {
    // the choice still applies for this page through the event
  }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: view }));
}

export function isDfPath(pathname: string) {
  return pathname === '/df' || pathname.startsWith('/df/');
}

/** The PO or DF view chosen in this browser, kept across reloads. */
export function useWorkspaceView() {
  const [view, setView] = useState<WorkspaceView>(readWorkspaceView);
  useEffect(() => {
    const update = () => setView(readWorkspaceView());
    window.addEventListener(EVENT, update);
    window.addEventListener('storage', update);
    return () => {
      window.removeEventListener(EVENT, update);
      window.removeEventListener('storage', update);
    };
  }, []);
  return view;
}
