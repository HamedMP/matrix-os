import type { ThemeActive } from '@matrix-os/contracts/theme-file';
import type { ApiClient } from '../lib/api';
import { matrixClientFor } from '../lib/matrix-client';
import { onEvent } from '../lib/operator';
import { useConnection } from './connection';

/** Each window follows the selected computer, even while Settings is closed. */
export function watchAccountAppearance(paint: (theme: ThemeActive) => void, clear: () => void) {
  let current: { api: ApiClient; read: () => Promise<void> } | null = null;
  let closeStream: (() => void) | undefined;
  let unsubscribeFlags: (() => void) | undefined;
  const refresh = async () => {
    try { await current?.read(); }
    catch (error) { console.warn('[appearance] theme read failed:', error instanceof Error ? error.name : typeof error); }
  };
  function disconnect() {
    if (!current) return;
    current = null;
    closeStream?.();
    closeStream = undefined;
    clear();
  }
  function select(selected: ApiClient | null) {
    unsubscribeFlags?.();
    unsubscribeFlags = undefined;
    disconnect();
    if (!selected) return;
    const api = selected;
    const client = matrixClientFor(api);
    function updateFlag() {
      if (!client.flags.get('studio_v2') || !client.flags.get('studio_v2_api')) { disconnect(); return; }
      if (current) return;
      let generation = 0;
      const read = async () => {
        if (current?.read !== read) return;
        const request = ++generation;
        const theme = await client.themes.active();
        if (current?.read === read && request === generation) paint(theme);
      };
      const reload = () => { if (current?.read === read) void refresh(); };
      current = { api, read };
      reload();
      const stream = client.subscribe('themes.events', {
        onEvent: event => { if (event.kind === 'active') reload(); },
        onLive: reload,
        resync: async () => { await read(); return undefined; },
      });
      closeStream = () => stream.close();
    }
    unsubscribeFlags = client.flags.subscribe(updateFlag);
    updateFlag();
    if (!client.flags.loaded) void client.flags.refresh();
  }
  const unsubscribe = useConnection.subscribe((next, prev) => { if (next.api !== prev.api) select(next.api); });
  // A standalone Terminal window can retain its previous ApiClient until another cloud tab opens.
  const unsubscribeAuth = onEvent('auth:changed', () => select(null));
  select(useConnection.getState().api);
  return {
    current: () => current,
    refresh,
    close() { unsubscribe(); unsubscribeAuth(); unsubscribeFlags?.(); disconnect(); },
  };
}
