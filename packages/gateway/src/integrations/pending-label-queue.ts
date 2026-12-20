import { isOutlookService } from "./outlook/oauth.js";

export function createPendingLabelQueue() {
  // Pending labels from /connect that need to survive the OAuth round-trip.
  // Queued per "externalUserId:appSlug", TTL 10 minutes, capped at 1000 entries.
  const pendingLabels = new Map<string, Array<{ label: string; ts: number }>>();
  const LABEL_TTL_MS = 10 * 60 * 1000;
  const PENDING_MAX = 1000;
  let pendingLabelCount = 0;

  function cleanupPendingQueue(key: string, now = Date.now()): Array<{ label: string; ts: number }> {
    const queue = pendingLabels.get(key) ?? [];
    while (queue.length > 0 && now - queue[0]!.ts > LABEL_TTL_MS) {
      queue.shift();
      pendingLabelCount--;
    }
    if (queue.length === 0) {
      pendingLabels.delete(key);
      return [];
    }
    pendingLabels.set(key, queue);
    return queue;
  }

  function evictOldestPendingLabel(): void {
    let oldestKey: string | null = null;
    let oldestTs = Number.POSITIVE_INFINITY;
    for (const [key, queue] of pendingLabels) {
      const head = queue[0];
      if (head && head.ts < oldestTs) {
        oldestTs = head.ts;
        oldestKey = key;
      }
    }
    if (!oldestKey) return;
    const queue = pendingLabels.get(oldestKey);
    if (!queue || queue.length === 0) {
      pendingLabels.delete(oldestKey);
      return;
    }
    queue.shift();
    pendingLabelCount--;
    if (queue.length === 0) pendingLabels.delete(oldestKey);
  }

  function enqueuePendingLabel(key: string, label: string): void {
    while (pendingLabelCount >= PENDING_MAX) {
      evictOldestPendingLabel();
    }
    const queue = cleanupPendingQueue(key);
    queue.push({ label, ts: Date.now() });
    pendingLabels.set(key, queue);
    pendingLabelCount++;
  }

  function consumePendingLabel(key: string): string | undefined {
    const queue = cleanupPendingQueue(key);
    const entry = queue.shift();
    if (!entry) return undefined;
    pendingLabelCount--;
    if (queue.length === 0) {
      pendingLabels.delete(key);
    } else {
      pendingLabels.set(key, queue);
    }
    return entry.label;
  }

  const pendingLabelCleanup = setInterval(() => {
    const now = Date.now();
    for (const key of pendingLabels.keys()) {
      cleanupPendingQueue(key, now);
    }
  }, 5 * 60 * 1000);
  pendingLabelCleanup.unref();

  // A migrated Outlook account can arrive again during rollback. Its retirement
  // check must finish before it can take the label for a new authorization.
  // Other providers keep their ordering before asynchronous profile lookups.
  function reservePendingLabel(service: string, key: string): () => string | undefined {
    if (isOutlookService(service)) return () => consumePendingLabel(key);
    const label = consumePendingLabel(key);
    return () => label;
  }

  return { enqueuePendingLabel, reservePendingLabel };
}
