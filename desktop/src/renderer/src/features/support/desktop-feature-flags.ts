import posthog from "posthog-js/dist/module.no-external";
import { subscribePostHogFlag, type FeatureFlagListener, type FeatureFlagSource, type PostHogFlagClient } from "@matrix-os/ui/feature-flags";

/**
 * Bound mounted gates across client replacement; evict the oldest subscription first. Sized for every
 * renderer consumer at once: Studio's shared gate (3 flags) plus its registry flag lookup (up to 64 flags),
 * Get started and other single gates, with headroom. Eviction stops a gate without telling it, so the
 * cap must stay above the documented capacity rather than below it.
 */
export const MAX_PENDING_FLAG_LISTENERS = 96;

let activeClient: PostHogFlagClient | null = null;
let clientRevision = 0;
export const desktopFeatureFlagClientRevision = () => clientRevision;
const clientChangeListeners = new Set<() => void>();
const MAX_CLIENT_CHANGE_LISTENERS = 16;

/**
 * Called when Support replaces or clears the PostHog client (account or relay
 * change, sign-out), before gates rebind. A gate that caches a value drops it
 * here, so the next account never sees the previous account's flag.
 */
export function onDesktopFeatureFlagClientChange(listener: () => void): () => void {
  if (clientChangeListeners.size >= MAX_CLIENT_CHANGE_LISTENERS) throw new Error("[feature-flags] too many client change listeners");
  clientChangeListeners.add(listener);
  return () => { clientChangeListeners.delete(listener); };
}
type Subscription = { start(): void; stop(): void };
const subscriptions = new Set<Subscription>();

/**
 * Support owns the live client. Gates wait for initialization and rebind when account or relay
 * changes replace that client. Passing null detaches callbacks while Support is signed out.
 */
export function markDesktopFeatureFlagsReady(client: PostHogFlagClient | null = posthog): void {
  if (activeClient === client) return;
  activeClient = client;
  clientRevision += 1;
  for (const listener of [...clientChangeListeners]) listener();
  for (const subscription of subscriptions) {
    subscription.stop();
    subscription.start();
  }
}

function subscribe(key: string, listener: FeatureFlagListener): () => void {
  let closed = false;
  let stop: (() => void) | null = null;
  let generation = 0;
  const subscription: Subscription = {
    start() {
      const client = activeClient;
      if (closed || !client) return;
      const current = generation;
      stop = subscribePostHogFlag(client, key, enabled => {
        if (!closed && current === generation && client === activeClient) listener(enabled);
      });
    },
    stop() {
      generation += 1;
      stop?.();
      stop = null;
    },
  };
  if (subscriptions.size >= MAX_PENDING_FLAG_LISTENERS) {
    const oldest = subscriptions.values().next().value;
    if (oldest) {
      oldest.stop();
      subscriptions.delete(oldest);
    }
  }
  subscriptions.add(subscription);
  subscription.start();
  return () => {
    closed = true;
    subscriptions.delete(subscription);
    subscription.stop();
  };
}

/** Electron Desktop's PostHog flags; undefined in builds without a PostHog project, where the gateway decides. */
export function createDesktopFeatureFlagSource(): FeatureFlagSource | undefined {
  if (!import.meta.env.VITE_POSTHOG_PROJECT_TOKEN?.trim()) return undefined;
  return { subscribe };
}
