import { ViewKillListSchema, type ViewKillList } from "@matrix-os/contracts/view-registry";

export const KILL_LIST_TTL_MS = 60 * 60 * 1000;
const KILL_LIST_RETRY_MS = 60 * 1000;
const KILL_LIST_TIMEOUT_MS = 10_000;
const MAX_KILL_LIST_BYTES = 256 * 1024;
const SAFE_HANDLE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export type KillReason = ViewKillList["views"][number]["reason"];
export interface ViewKillListClient { killed(): Promise<ReadonlyMap<string, KillReason>> }

/**
 * The platform's view kill list (spec 2773 B6), cached for an hour. A failed
 * refresh keeps the last list; before the first success the list is empty, so
 * built-in and first-party views always launch.
 */
export function createViewKillListClient(options: {
  platformInternalUrl?: string; handle?: string; upgradeToken?: string; fetch?: typeof fetch; now?: () => number;
}): ViewKillListClient {
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  let url: URL | null = null;
  if (options.platformInternalUrl && options.handle && options.upgradeToken && SAFE_HANDLE.test(options.handle)) {
    const base = URL.parse(options.platformInternalUrl);
    if (base && (base.protocol === "https:" || base.protocol === "http:")) {
      url = new URL(`/internal/containers/${encodeURIComponent(options.handle)}/view-kill-list`, base);
    }
  }
  let current: ReadonlyMap<string, KillReason> = new Map();
  let lastAttempt = Number.NEGATIVE_INFINITY;
  let lastOk = false;
  let inFlight: Promise<void> | null = null;

  async function refresh(): Promise<void> {
    lastAttempt = now();
    lastOk = false;
    try {
      const response = await fetcher(url!, {
        headers: { authorization: `Bearer ${options.upgradeToken}`, accept: "application/json" },
        signal: AbortSignal.timeout(KILL_LIST_TIMEOUT_MS),
        redirect: "error",
      });
      if (!response.ok) { console.warn("[views] kill list refused", { status: response.status }); return; }
      const text = await response.text();
      if (text.length > MAX_KILL_LIST_BYTES) { console.warn("[views] kill list too large"); return; }
      const parsed = ViewKillListSchema.safeParse(JSON.parse(text));
      if (!parsed.success) { console.warn("[views] kill list malformed"); return; }
      current = new Map(parsed.data.views.map((view) => [view.id, view.reason]));
      lastOk = true;
    } catch (error: unknown) {
      console.warn("[views] kill list unavailable", error instanceof Error ? error.name : "UnknownError");
    }
  }

  return {
    async killed() {
      if (!url) return current;
      const age = now() - lastAttempt;
      if (age >= (lastOk ? KILL_LIST_TTL_MS : KILL_LIST_RETRY_MS)) {
        inFlight ??= refresh().finally(() => { inFlight = null; });
        await inFlight;
      }
      return current;
    },
  };
}
