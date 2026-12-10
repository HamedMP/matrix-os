import type { ThemeActive } from '@matrix-os/contracts/theme-file';
import type { ApiClient } from '../lib/api';
import { matrixClientFor } from '../lib/matrix-client';
import { onEvent } from '../lib/operator';
import { themeEventRefresh } from '@matrix-os/ui/theme-gallery';
import { useConnection } from './connection';

/** Bind the mutation and its conflict recovery to the same trusted credential generation. */
export function accountThemeWriter(api: ApiClient) {
  const { runtimeSlot, authGeneration } = useConnection.getState();
  return matrixClientFor(api.forSession({ runtimeSlot, authGeneration })).themes;
}

/** Each window follows the selected computer, even while Settings is closed. */
export function watchAccountAppearance(paint: (theme: ThemeActive) => void, clear: () => void) {
  let current: { api: ApiClient; read: () => Promise<void> } | null = null;
  let closeStream: (() => void) | undefined;
  let unsubscribeFlags: (() => void) | undefined;
  let discover: (() => Promise<void>) | undefined;
  const refresh = async () => {
    if (!current) { await discover?.(); return; }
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
    discover = undefined;
    disconnect();
    if (!selected) return;
    const api = selected;
    const client = matrixClientFor(api);
    function updateFlag() {
      if (!client.flags.get('studio_v2') || !client.flags.get('studio_v2_api')) { disconnect(); return; }
      if (current) return;
      let generation = 0;
      let followsCatalog = true;
      const read = async () => {
        if (current?.read !== read) return;
        const request = ++generation;
        const theme = await client.themes.active();
        if (current?.read !== read || request !== generation) return;
        followsCatalog = theme.fellBack || /^(file|app):/.test(theme.themeId);
        paint(theme);
      };
      const { reload, cancel } = themeEventRefresh(read);
      current = { api, read };
      reload();
      const stream = client.subscribe('themes.events', {
        onEvent: event => { if (event.kind === 'active' || followsCatalog) reload(); },
        onLive: reload,
        resync: async () => { await read(); return undefined; },
      });
      closeStream = () => { cancel(); stream.close(); };
    }
    discover = async () => { if (!client.flags.loaded) await client.flags.refresh(); };
    unsubscribeFlags = client.flags.subscribe(updateFlag);
    updateFlag();
    void discover();
  }
  const unsubscribe = useConnection.subscribe((next, prev) => { if (next.api !== prev.api) select(next.api); });
  // A standalone Terminal window can retain its previous ApiClient until another cloud tab opens.
  const unsubscribeAuth = onEvent('auth:changed', () => select(null));
  const onOnline = () => { void refresh(); };
  window.addEventListener('online', onOnline);
  select(useConnection.getState().api);
  return {
    current: () => current,
    refresh,
    close() {
      window.removeEventListener('online', onOnline);
      unsubscribe(); unsubscribeAuth(); select(null);
    },
  };
}
