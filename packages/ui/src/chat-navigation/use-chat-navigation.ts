import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { CanonicalChatNavigationResponse } from "@matrix-os/contracts";
import type { CanonicalChatEventConsumer } from "../canonical-chat-event-source.js";
import { createChatNavigationStore, EMPTY_CHAT_NAVIGATION, type ChatNavigationPersistence, type ChatNavigationStore } from "./store.js";
type Source = CanonicalChatEventConsumer;
type Entry = {
  store: ChatNavigationStore;
  generation: string;
  consumers: number;
  sources: Map<Source, number>;
  subscription?: {
    dispose(): void;
  };
  source?: Source;
  /** A trailing read cancelled with its subscription; the next one reads at once. */
  refreshPending?: boolean;
};
/**
 * One send emits a burst of Chat events (accepted, claimed, updated, completed).
 * Each burst costs one trailing navigation read at most this long after its
 * first event, so a steady stream still refreshes on a bounded cadence.
 */
export const CHAT_NAVIGATION_EVENT_COALESCE_MS = 200;
function connect(entry: Entry) {
  const source = entry.sources.keys().next().value as Source | undefined;
  if (source === entry.source) {
    return;
  }
  const previous = entry.source;
  entry.subscription?.dispose();
  entry.source = source;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  const subscription = source?.subscribe(event => {
    if (event.type === "chat.changed" && event.eventType === "run.message") {
      return;
    }
    // The event source deduplicates actual events. Cursors are allocated before
    // commit, so lower live cursors and unchanged reconnect cursors are valid.
    // A full refresh represents replayed changes or a gap, not an empty
    // attachment. An in-flight snapshot may predate recovery: keep its dirty
    // follow-up rather than dropping the only durable correction signal, so a
    // full refresh reads at once instead of waiting for the burst to close.
    if (event.type === "chat.full_refresh") {
      cancel();
      void entry.store.refresh();
      return;
    }
    if (timer !== undefined) {
      return;
    }
    timer = setTimeout(() => {
      timer = undefined;
      void entry.store.refresh();
    }, CHAT_NAVIGATION_EVENT_COALESCE_MS);
  });
  const synchronizeConnection = () => {
    const connection = source?.connectionState?.();
    if (connection === undefined) return;
    const connected = connection === "open";
    if (entry.store.setCurrentActionConnected(connected) && connected) void entry.store.refresh();
  };
  const connectionSubscription = source?.subscribeConnectionState?.(synchronizeConnection);
  synchronizeConnection();
  if (!source && previous?.connectionState) entry.store.setCurrentActionConnected(false);
  entry.subscription = subscription ? {
    dispose() {
      // Keep the burst's read owed: the replacement subscription does not
      // replay the event and ensure() may reuse the older snapshot.
      if (timer !== undefined) entry.refreshPending = true;
      cancel();
      subscription.dispose();
      connectionSubscription?.dispose();
    },
  } : undefined;
  if (subscription && entry.refreshPending) {
    entry.refreshPending = false;
    void entry.store.refresh();
  }
}
const stores = new Map<string, Entry>(); // max three scopes; unmounted least-recent entry evicted
// Render-time candidates share identity without replacing/disconnecting the
// committed authority. Abandoned renders do no I/O; evict their unused entries
// at this bounded cap. Committed entries move into the three-scope LRU below.
const candidates = new Map<string, { scope: string; entry: Entry }>();
const candidateKey = (scope: string, generation: string) => JSON.stringify([scope, generation]);
export function clearChatNavigationScopes(prefix?: string) {
  for (const [key, entry] of stores) {
    if (!prefix || key.startsWith(prefix)) {
      entry.subscription?.dispose();
      entry.store.dispose(true);
      stores.delete(key);
    }
  }
  for (const [key, candidate] of candidates) {
    if (!prefix || candidate.scope.startsWith(prefix)) {
      candidate.entry.subscription?.dispose();
      candidate.entry.store.dispose(true);
      candidates.delete(key);
    }
  }
}
function scopedStore(scope: string, generation: string, load: () => Promise<CanonicalChatNavigationResponse>, persistence?: ChatNavigationPersistence) {
  let entry = stores.get(scope);
  if (entry && entry.generation !== generation) {
    entry = undefined;
  }
  if (!entry) {
    const key = candidateKey(scope, generation);
    const candidate = candidates.get(key);
    if (candidate) {
      return candidate.entry;
    }
    if (candidates.size >= 16) {
      const unused = [...candidates].find(([, value]) => value.entry.consumers === 0);
      if (!unused) {
        throw new Error("NavigationScopeLimit");
      }
      candidates.delete(unused[0]);
    }
    entry = { store: createChatNavigationStore({ load, persistence }), generation, consumers: 0, sources: new Map() };
    candidates.set(key, { scope, entry });
  }
  return entry;
}
export function useChatNavigation({ scope, generation = "0", load, persistence, eventSource, active = true }: {
  scope: string | null;
  generation?: string;
  load: () => Promise<CanonicalChatNavigationResponse>;
  persistence?: ChatNavigationPersistence;
  eventSource?: Source | null;
  active?: boolean;
}) {
  const entry = useMemo(() => scope ? scopedStore(scope, generation, load, persistence) : null, [scope, generation]);
  // Lifetime includes hidden mounted consumers: they still hold this store.
  // Activity only controls refresh/event work, never whether eviction is safe.
  useEffect(() => {
    if (!entry) {
      return;
    }
    entry.consumers++;
    return () => {
      entry.consumers--;
    };
  }, [entry]);
  useEffect(() => {
    if (!entry || !scope) {
      return;
    }
    const previous = stores.get(scope);
    if (previous && previous !== entry) {
      previous.subscription?.dispose();
      previous.store.dispose();
      stores.delete(scope);
    }
    if (!stores.has(scope)) {
      if (stores.size >= 3) {
        const candidate = [...stores].find(([, value]) => value.consumers === 0);
        if (candidate) {
          candidate[1].store.dispose();
          stores.delete(candidate[0]);
        }
      }
      if (stores.size < 3) {
        stores.set(scope, entry);
        candidates.delete(candidateKey(scope, entry.generation));
      }
    }
    entry.store.configure({ load, persistence });
  }, [entry, scope, load, persistence]);
  const state = useSyncExternalStore(entry?.store.subscribe ?? (() => () => {
  }), entry?.store.getSnapshot ?? (() => EMPTY_CHAT_NAVIGATION), () => EMPTY_CHAT_NAVIGATION);
  useEffect(() => {
    if (!entry || !active) {
      return;
    }
    // Touch only after commit: speculative renders must not change eviction
    // order or replace the authority that mounted consumers still use.
    if (scope && stores.get(scope) === entry) {
      stores.delete(scope);
      stores.set(scope, entry);
    }
    void entry.store.ensure();
    const registeredSource = eventSource && (entry.sources.has(eventSource) || entry.sources.size < 16);
    if (registeredSource && eventSource) {
      entry.sources.set(eventSource, (entry.sources.get(eventSource) ?? 0) + 1);
      connect(entry);
    }
    const focus = () => {
      void entry.store.ensure();
    };
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void entry.store.ensure();
      }
    }, 60000);
    window.addEventListener("focus", focus);
    return () => {
      if (registeredSource && eventSource) {
        const count = (entry.sources.get(eventSource) ?? 1) - 1;
        if (count) {
          entry.sources.set(eventSource, count);
        }
        else {
          entry.sources.delete(eventSource);
        }
        connect(entry);
      }
      window.clearInterval(timer);
      window.removeEventListener("focus", focus);
    };
  }, [entry, scope, active, eventSource]);
  return { ...state, store: entry?.store ?? null };
}
