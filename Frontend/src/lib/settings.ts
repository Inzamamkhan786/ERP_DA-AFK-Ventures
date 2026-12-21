import { useEffect, useState } from 'react';
import { api } from './api';
import { useLive } from './live';

/** Company setting: whether Pre Purchase Orders are in use. Defaults to on until the server answers. */
export function usePpoEnabled() {
  const [ppoEnabled, setPpoEnabled] = useState(true);

  const load = () =>
    api<{ ppoEnabled: boolean }>('/settings')
      .then((r) => setPpoEnabled(r.ppoEnabled))
      .catch(() => {});

  useEffect(() => {
    load();
  }, []);
  useLive(load);

  return ppoEnabled;
}
