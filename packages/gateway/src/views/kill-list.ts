import { ViewKillListSchema, type ViewKillList } from "@matrix-os/contracts/view-registry";

export const KILL_LIST_TTL_MS = 60 * 60 * 1000;
const KILL_LIST_RETRY_MS = 60 * 1000;
const KILL_LIST_TIMEOUT_MS = 10_000;
const MAX_KILL_LIST_BYTES = 256 * 1024;
const SAFE_HANDLE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export type KillReason = ViewKillList["views"][number]["reason"];
export interface ViewKillListClient {
  /** The current list, at once; a due refresh runs in the background, so a slow platform never delays views.list. */
  killed(): Promise<ReadonlyMap<string, KillReason>>;
  /** Resolves when the refresh in flight (if any) settles. */
  settled(): Promise<void>;
  /** Follow changes to IDs and reasons, including entries removed at refresh. */
  watch(onChanged: (views: readonly string[]) => void): () => void;
}

/**
 * The platform's view kill list (spec 2773 B6), cached for an hour. The first
 * fetch starts at once; a failed refresh keeps the last list. Built-ins are
 * never on it, so they always list and launch.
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
  let listener: ((views: readonly string[]) => void) | null = null;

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
      const next = new Map(parsed.data.views.map((view) => [view.id, view.reason]));
      const changed = [...current.keys()].filter((id) => current.get(id) !== next.get(id));
      for (const id of next.keys()) if (!current.has(id)) changed.push(id);
      current = next;
      lastOk = true;
      if (changed.length) listener?.(changed);
    } catch (error: unknown) {
      console.warn("[views] kill list unavailable", error instanceof Error ? error.name : "UnknownError");
    }
  }

  function refreshIfDue(): void {
    if (!url || inFlight) return;
    if (now() - lastAttempt < (lastOk ? KILL_LIST_TTL_MS : KILL_LIST_RETRY_MS)) return;
    inFlight = refresh().finally(() => { inFlight = null; });
  }
  refreshIfDue();

  return {
    async killed() {
      refreshIfDue();
      return current;
    },
    async settled() {
      await inFlight;
    },
    watch(onChanged) {
      if (listener) throw new Error("View kill-list watcher already registered");
      listener = onChanged;
      const timer = url ? setInterval(refreshIfDue, KILL_LIST_RETRY_MS) : null;
      timer?.unref();
      return () => {
        if (timer) clearInterval(timer);
        if (listener === onChanged) listener = null;
      };
    },
  };
}
