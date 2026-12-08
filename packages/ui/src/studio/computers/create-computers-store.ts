import {
  STUDIO_MAX_COMPUTERS, STUDIO_MAX_SESSIONS_PER_COMPUTER, StudioComputerSummarySchema, StudioInventoryEntrySchema,
  StudioSessionLiteSchema, studioComputerIdForSlot,
  type StudioComputerSummary, type StudioConnection, type StudioInventoryEntry, type StudioSessionLite,
} from "@matrix-os/contracts/studio";

// swarm-stub: StudioComputersSource / StudioComputerClient from WS-2 (`client.computers.list()`,
// `client.computer(slot)` with `.studio.computerSummary()` and `.terminal.tabs.list()`). Hosts adapt
// today's APIs to this shape; the integrator swaps in `@matrix-os/client` when it lands.
export interface StudioComputerClient {
  summary(signal: AbortSignal): Promise<unknown>;
  sessions?(signal: AbortSignal): Promise<unknown>;
}

export interface StudioComputersSource {
  list(signal: AbortSignal): Promise<unknown>;
  clientFor(slot: string): StudioComputerClient;
}

export type SummaryState = "idle" | "loading" | "ready" | "failed";
export type StudioComputerFailure = "timeout" | "unavailable" | "invalid";

export interface ComputerEntry {
  id: string;
  slot: string;
  label: string;
  matrixKind: StudioInventoryEntry["kind"];
  version?: string;
  connection: StudioConnection;
  summary: StudioComputerSummary | null;
  sessions: readonly StudioSessionLite[];
  summaryState: SummaryState;
  /** Last successful summary; older than 60 s renders stale (liveness rule). */
  observedAt: number | null;
  failure: StudioComputerFailure | null;
  failedAt: number | null;
}

export interface ComputersState {
  inventory: "idle" | "loading" | "ready" | "failed";
  order: readonly string[];
  computers: Readonly<Record<string, ComputerEntry>>;
  /** Entries dropped because the inventory was invalid or past the cap (for `studio_prefs_dropped`-style counts). */
  dropped: number;
}

export interface ComputersStoreOptions {
  source: StudioComputersSource;
  now?: () => number;
  maxInFlight?: number;
  summaryTimeoutMs?: number;
  inventoryTimeoutMs?: number;
}

export interface StudioComputersStore {
  getState(): ComputersState;
  subscribe(listener: () => void): () => void;
  /** Inventory, then every summary (≤ maxInFlight at once). Never flashes loading over shown data. */
  refresh(): Promise<void>;
  refreshComputer(id: string): Promise<void>;
  /** Sign-out: drops every Matrix computer and cancels its loads (R24). */
  signOut(): void;
  /** One eviction function clears every per-computer entry, timer and generation. */
  evict(id: string): void;
  dispose(): void;
  /** Sizes of every per-computer Map (tests assert they never outgrow the inventory). */
  debugSizes(): { entries: number; generations: number; controllers: number; queued: number };
}

const EMPTY: ComputersState = { inventory: "idle", order: [], computers: {}, dropped: 0 };

function failureOf(error: unknown): StudioComputerFailure {
  if (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError")) return "timeout";
  if (error instanceof Error && error.name === "ZodError") return "invalid";
  return "unavailable";
}

/**
 * One computers store per renderer (R15, R16). Each Matrix computer loads independently: a slow or failing
 * computer never delays another, every response is tagged with `(authGeneration, loaderGeneration)` and
 * dropped when stale, and an older `revision` never overwrites a newer summary (linearizability, §4).
 */
export function createStudioComputersStore(options: ComputersStoreOptions): StudioComputersStore {
  const now = options.now ?? Date.now;
  const maxInFlight = options.maxInFlight ?? 6;
  const summaryTimeoutMs = options.summaryTimeoutMs ?? 5_000;
  const inventoryTimeoutMs = options.inventoryTimeoutMs ?? 10_000;
  let state: ComputersState = EMPTY;
  const listeners = new Set<() => void>();
  let authGeneration = 0;
  let inventoryGeneration = 0;
  // Per-computer Maps, all keyed by StudioComputerId, capped by the inventory cap and cleared together.
  const loaderGeneration = new Map<string, number>();
  const controllers = new Map<string, AbortController>();
  const queue: string[] = [];
  let inFlight = 0;
  let inventoryController: AbortController | null = null;

  const set = (next: ComputersState) => {
    state = next;
    for (const listener of [...listeners]) listener();
  };
  const patch = (id: string, update: (entry: ComputerEntry) => ComputerEntry) => {
    const entry = state.computers[id];
    if (!entry) return;
    set({ ...state, computers: { ...state.computers, [id]: update(entry) } });
  };

  const evict = (id: string) => {
    controllers.get(id)?.abort();
    controllers.delete(id);
    loaderGeneration.delete(id);
    const index = queue.indexOf(id);
    if (index >= 0) queue.splice(index, 1);
    if (!state.computers[id]) return;
    const { [id]: _removed, ...rest } = state.computers;
    set({ ...state, order: state.order.filter((x) => x !== id), computers: rest });
  };

  const pump = () => {
    while (inFlight < maxInFlight && queue.length > 0) {
      const id = queue.shift()!;
      inFlight += 1;
      void loadSummary(id).finally(() => {
        inFlight -= 1;
        pump();
      });
    }
  };

  const loadSummary = async (id: string) => {
    const entry = state.computers[id];
    if (!entry) return;
    const generation = (loaderGeneration.get(id) ?? 0) + 1;
    loaderGeneration.set(id, generation);
    const auth = authGeneration;
    controllers.get(id)?.abort();
    const controller = new AbortController();
    controllers.set(id, controller);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(summaryTimeoutMs)]);
    const fresh = () => auth === authGeneration && loaderGeneration.get(id) === generation && Boolean(state.computers[id]);
    if (!entry.summary) patch(id, (e) => ({ ...e, summaryState: "loading" }));
    try {
      const client = options.source.clientFor(entry.slot);
      const [rawSummary, rawSessions] = await Promise.all([client.summary(signal), client.sessions ? client.sessions(signal) : Promise.resolve([])]);
      const summary = StudioComputerSummarySchema.parse(rawSummary);
      const sessions = Array.isArray(rawSessions)
        ? rawSessions.slice(0, STUDIO_MAX_SESSIONS_PER_COMPUTER).flatMap((item) => {
            const parsed = StudioSessionLiteSchema.safeParse(item);
            return parsed.success ? [parsed.data] : [];
          })
        : [];
      if (!fresh()) return;
      patch(id, (e) => {
        if (e.summary && summary.revision < e.summary.revision) return { ...e, summaryState: "ready", connection: "connected" };
        return { ...e, summary, sessions, summaryState: "ready", connection: "connected", observedAt: now(), failure: null, failedAt: null };
      });
    } catch (error: unknown) {
      if (!fresh()) return;
      const failure = failureOf(error);
      console.warn("[studio] computer summary failed:", failure);
      patch(id, (e) => ({ ...e, summaryState: "failed", failure, failedAt: now(), connection: e.summary ? e.connection : "unavailable" }));
    } finally {
      if (controllers.get(id) === controller) controllers.delete(id);
    }
  };

  const enqueue = (id: string) => {
    if (!queue.includes(id)) queue.push(id);
    pump();
  };

  const refresh = async () => {
    const generation = ++inventoryGeneration;
    const auth = authGeneration;
    inventoryController?.abort();
    const controller = new AbortController();
    inventoryController = controller;
    if (state.inventory !== "ready") set({ ...state, inventory: "loading" });
    let raw: unknown;
    try {
      raw = await options.source.list(AbortSignal.any([controller.signal, AbortSignal.timeout(inventoryTimeoutMs)]));
    } catch (error: unknown) {
      if (generation !== inventoryGeneration || auth !== authGeneration) return;
      console.warn("[studio] computer list failed:", failureOf(error));
      set({ ...state, inventory: state.order.length > 0 ? "ready" : "failed" });
      return;
    }
    if (generation !== inventoryGeneration || auth !== authGeneration) return;
    const list = Array.isArray(raw) ? raw : [];
    let dropped = Array.isArray(raw) ? 0 : 1;
    const entries: StudioInventoryEntry[] = [];
    for (const item of list) {
      const parsed = StudioInventoryEntrySchema.safeParse(item);
      if (parsed.success && entries.length < STUDIO_MAX_COMPUTERS && !entries.some((e) => e.runtimeSlot === parsed.data.runtimeSlot)) entries.push(parsed.data);
      else dropped += 1;
    }
    const nextIds = entries.map((e) => studioComputerIdForSlot(e.runtimeSlot));
    for (const id of state.order) if (!nextIds.includes(id)) evict(id);
    const computers: Record<string, ComputerEntry> = {};
    entries.forEach((entry, index) => {
      const id = nextIds[index]!;
      const previous = state.computers[id];
      computers[id] = previous
        ? { ...previous, label: entry.label, matrixKind: entry.kind, version: entry.versionLabel }
        : {
            id, slot: entry.runtimeSlot, label: entry.label, matrixKind: entry.kind, version: entry.versionLabel,
            connection: entry.availability === "offline" ? "offline" : "connected",
            summary: null, sessions: [], summaryState: "idle", observedAt: null, failure: null, failedAt: null,
          };
    });
    set({ inventory: "ready", order: nextIds, computers, dropped: state.dropped + dropped });
    for (const id of nextIds) enqueue(id);
  };

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh,
    refreshComputer: async (id) => {
      if (state.computers[id]) enqueue(id);
    },
    signOut() {
      authGeneration += 1;
      inventoryController?.abort();
      for (const id of [...state.order]) evict(id);
      queue.length = 0;
      set({ ...EMPTY, dropped: state.dropped });
    },
    evict,
    debugSizes: () => ({ entries: state.order.length, generations: loaderGeneration.size, controllers: controllers.size, queued: queue.length }),
    dispose() {
      authGeneration += 1;
      inventoryController?.abort();
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
      loaderGeneration.clear();
      queue.length = 0;
      listeners.clear();
    },
  };
}

