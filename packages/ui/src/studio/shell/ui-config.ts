import { useEffect, useMemo, useSyncExternalStore } from "react";
import { defaultUiConfig, UiConfigSchemas, type UiConfig, type UiConfigSurface } from "@matrix-os/contracts/studio";

/**
 * Composable UI (Hamed 14:0x): a host reads one surface's owner-global config through the root
 * SDK (`client.studio.ui.*`), follows changes from other devices, agents and the CLI, and writes
 * declarative patches. A failed read keeps the last good config; a patch that loses a race is
 * reapplied once on the fresh config.
 */
export type UiConfigWriteResult = { ok: true } | { ok: false; reason: "invalid" | "conflict" | "failed" };

export interface UiConfigSdkClient {
  studio: {
    ui: {
      get(input: { surface: UiConfigSurface }): Promise<unknown>;
      patch(input: { surface: UiConfigSurface; baseRevision: number; patch: Record<string, unknown> }): Promise<unknown>;
      undo(input: { surface: UiConfigSurface; baseRevision: number }): Promise<unknown>;
      reset(input: { surface: UiConfigSurface; baseRevision: number }): Promise<unknown>;
    };
  };
}

export interface UiConfigSource {
  get<S extends UiConfigSurface>(surface: S): Promise<UiConfig<S>>;
  write<S extends UiConfigSurface>(surface: S, action: "patch" | "undo" | "reset", input: { baseRevision: number; patch?: Record<string, unknown> }):
    Promise<{ ok: true; config: UiConfig<S> } | { ok: false; reason: "invalid" | "conflict" | "failed" }>;
  /** Calls `onInvalidate` when live, on each committed change and when the window regains focus. */
  subscribe(onInvalidate: () => void): () => void;
}

function errorCode(err: unknown): string | undefined {
  return typeof err === "object" && err !== null && "code" in err && typeof err.code === "string" ? err.code : undefined;
}

export function createSdkUiConfigSource(client: UiConfigSdkClient, options: {
  /** `ui.config.changed` from the account stream, once it carries it. */
  events?: (onEvent: () => void) => () => void;
  target?: Pick<Window, "addEventListener" | "removeEventListener">;
} = {}): UiConfigSource {
  return {
    async get(surface) {
      return UiConfigSchemas[surface].parse(await client.studio.ui.get({ surface })) as never;
    },
    async write(surface, action, input) {
      try {
        const raw = action === "patch"
          ? await client.studio.ui.patch({ surface, baseRevision: input.baseRevision, patch: input.patch ?? {} })
          : await client.studio.ui[action]({ surface, baseRevision: input.baseRevision });
        return { ok: true, config: UiConfigSchemas[surface].parse(raw) as never };
      } catch (err: unknown) {
        const code = errorCode(err);
        if (code === "conflict") return { ok: false, reason: "conflict" };
        if (code === "invalid_request") return { ok: false, reason: "invalid" };
        console.warn("[studio] ui config write failed", code ?? "unknown");
        return { ok: false, reason: "failed" };
      }
    },
    subscribe(onInvalidate) {
      let active = true;
      const fire = () => { if (active) onInvalidate(); };
      queueMicrotask(fire);
      const stopEvents = options.events?.(fire);
      const target = options.target ?? (typeof window === "undefined" ? undefined : window);
      target?.addEventListener("focus", fire);
      return () => {
        active = false;
        stopEvents?.();
        target?.removeEventListener("focus", fire);
      };
    },
  };
}

/**
 * A patch, or a function computing one from the latest config. A function is recomputed on the
 * fresh config when a write loses a race, so list edits (add or remove a pin) never drop another
 * device's change. Returning null writes nothing.
 */
export type UiConfigPatch<S extends UiConfigSurface> = Record<string, unknown> | ((current: UiConfig<S>) => Record<string, unknown> | null);

export interface UiConfigSnapshot<S extends UiConfigSurface> {
  config: UiConfig<S>;
  ready: boolean;
}

export function createUiConfigStore<S extends UiConfigSurface>(source: UiConfigSource, surface: S) {
  let snapshot: UiConfigSnapshot<S> = { config: defaultUiConfig(surface), ready: false };
  const listeners = new Set<() => void>();
  const emit = (next: UiConfigSnapshot<S>) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const refresh = async () => {
    try {
      const config = await source.get(surface);
      if (config.revision !== snapshot.config.revision || !snapshot.ready) emit({ config, ready: true });
    } catch (err: unknown) {
      // Keep the last good config; the next change or focus reads again.
      console.warn("[studio] ui config read failed", errorCode(err) ?? "unknown");
    }
  };
  const write = async (action: "patch" | "undo" | "reset", input?: UiConfigPatch<S>): Promise<UiConfigWriteResult> => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const patch = typeof input === "function" ? input(snapshot.config) : input;
      if (action === "patch" && patch === null) return { ok: true };
      const result = await source.write(surface, action, { baseRevision: snapshot.config.revision, ...(patch ? { patch } : {}) });
      if (result.ok) {
        emit({ config: result.config, ready: true });
        return { ok: true };
      }
      if (result.reason !== "conflict" || attempt > 0) return { ok: false, reason: result.reason };
      await refresh();
    }
    return { ok: false, reason: "conflict" };
  };
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start: () => source.subscribe(() => { void refresh(); }),
    patch: (patch: UiConfigPatch<S>) => write("patch", patch),
    undo: () => write("undo"),
    reset: () => write("reset"),
  };
}

/** One surface's config for a host component; null source renders the defaults. */
export function useUiConfig<S extends UiConfigSurface>(source: UiConfigSource | null, surface: S) {
  const store = useMemo(() => (source ? createUiConfigStore(source, surface) : null), [source, surface]);
  useEffect(() => store?.start(), [store]);
  const fallback = useMemo(() => ({ config: defaultUiConfig(surface), ready: false }), [surface]);
  const snapshot = useSyncExternalStore(store?.subscribe ?? noopSubscribe, store?.getSnapshot ?? (() => fallback), store?.getSnapshot ?? (() => fallback));
  return useMemo(() => ({
    ...snapshot,
    patch: store?.patch ?? notWired,
    undo: store?.undo ?? notWiredAction,
    reset: store?.reset ?? notWiredAction,
  }), [store, snapshot]);
}

class UiConfigClientUnavailable extends Error {
  readonly code = "unavailable";
  constructor() { super("UI config client unavailable"); this.name = "UiConfigClientUnavailable"; }
}

/**
 * A config kept in memory for one session, seeded with the defaults: never read from or written to the account.
 * Revision-checked like the platform writer, so the store behaves the same.
 */
export function createSessionUiConfigSource(): UiConfigSource {
  const rows = new Map<UiConfigSurface, UiConfig>();
  const current = <S extends UiConfigSurface>(surface: S) => (rows.get(surface) ?? defaultUiConfig(surface)) as UiConfig<S>;
  return {
    async get(surface) { return current(surface); },
    async write(surface, action, input) {
      const config = current(surface);
      if (input.baseRevision !== config.revision) return { ok: false, reason: "conflict" };
      const base = action === "patch" ? { ...config, ...input.patch } : action === "reset" ? defaultUiConfig(surface) : config;
      const parsed = UiConfigSchemas[surface].safeParse({ ...base, version: 1, revision: config.revision + 1 });
      if (!parsed.success) return { ok: false, reason: "invalid" };
      rows.set(surface, parsed.data as UiConfig);
      return { ok: true, config: parsed.data as never };
    },
    subscribe(onInvalidate) {
      let active = true;
      queueMicrotask(() => { if (active) onInvalidate(); });
      return () => { active = false; };
    },
  };
}

/**
 * Both hosts' ui-config source, built once per signed-in account (the rail source's pattern): a computer switch keeps
 * it, an account switch builds a new one. `getClient` is read on every call. With no account (signed-out Electron, dev
 * doors) the defaults render and changes last for this session only, so the switcher still works and nothing is saved.
 */
export function useAccountUiConfigSource(
  accountId: string | null,
  getClient: () => UiConfigSdkClient | null,
  options: { events?: (onEvent: () => void) => () => void } = {},
): UiConfigSource {
  const { events } = options;
  return useMemo(() => {
    if (!accountId) return createSessionUiConfigSource();
    const ui = () => {
      const client = getClient();
      if (!client) throw new UiConfigClientUnavailable();
      return client.studio.ui;
    };
    return createSdkUiConfigSource({
      studio: { ui: { get: (input) => ui().get(input), patch: (input) => ui().patch(input), undo: (input) => ui().undo(input), reset: (input) => ui().reset(input) } },
    }, { events });
    // getClient is read lazily on purpose; only the account (and its event stream) defines the source.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, events]);
}

const noopSubscribe = () => () => undefined;
const notWired = async (_patch: UiConfigPatch<UiConfigSurface>): Promise<UiConfigWriteResult> => ({ ok: false, reason: "failed" });
const notWiredAction = async (): Promise<UiConfigWriteResult> => ({ ok: false, reason: "failed" });
