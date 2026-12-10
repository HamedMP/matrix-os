/** Most subscribers one store keeps; a renderer has a handful of readers, so this is a leak guard. */
export const MAX_STORE_LISTENERS = 512;

/**
 * Subscriber set for the agent, flag and talk stores, bounded: past the cap the oldest
 * subscriber is evicted with a warning (a component that leaked its subscription).
 */
export function createListenerSet() {
  const listeners = new Set<() => void>();
  return {
    add(listener: () => void): () => void {
      listeners.delete(listener);
      listeners.add(listener);
      if (listeners.size > MAX_STORE_LISTENERS) {
        const oldest = listeners.values().next().value;
        if (oldest) listeners.delete(oldest);
        console.warn("[matrix-agent] store listener cap reached; evicted the oldest subscriber");
      }
      return () => { listeners.delete(listener); };
    },
    notify(): void { for (const listener of [...listeners]) listener(); },
    size: (): number => listeners.size,
  };
}
