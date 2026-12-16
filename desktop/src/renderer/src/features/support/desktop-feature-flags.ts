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
const clientChanges = new EventTarget();
type Subscription = { start(): void; stop(): void };
const subscriptions = new Set<Subscription>();

export const desktopFeatureFlagClientRevision = () => clientRevision;

export function onDesktopFeatureFlagClientChange(listener: () => void): () => void {
  clientChanges.addEventListener("change", listener);
  return () => clientChanges.removeEventListener("change", listener);
}

/**
 * Support owns the live client. Gates wait for initialization and rebind when account or relay
 * changes replace that client. Passing null detaches callbacks while Support is signed out.
 */
export function markDesktopFeatureFlagsReady(client: PostHogFlagClient | null = posthog): void {
  if (activeClient === client) return;
  activeClient = client;
  clientRevision += 1;
  clientChanges.dispatchEvent(new Event("change"));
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
