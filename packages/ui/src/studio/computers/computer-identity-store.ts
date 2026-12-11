import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import {
  ComputerIdentityKeySchema, ComputerIdentityListOutputSchema, ComputerIdentityNamedListOutputSchema, ComputerIdentityNamedRecordSchema,
  ComputerIdentityNamedSetOutputSchema, ComputerIdentityNameSchema, ComputerIdentitySetOutputSchema, ComputerNameThemeStateSchema,
  computerDisplayName, DEFAULT_COMPUTER_NAME_THEME, MAX_COMPUTER_IDENTITIES, resolveComputerDisplayNames, STUDIO_LOCAL_COMPUTER_ID,
  type ComputerIdentityChoice, type ComputerIdentityNamedRecord, type ComputerIdentityNamedSetInput, type ComputerIdentitySetInput,
  type ComputerNameTheme, type ComputerNameThemeSetInput, type ComputerNameThemeState,
} from "@matrix-os/contracts/studio";
import { assignComputerIdentities, COMPUTER_EMOJI, type ComputerIdentity } from "./computer-identity.js";

/** The root SDK's `client.computers.identity` (Figma section 89), on the authenticated platform transport. */
export interface ComputerIdentityClient {
  computers: { identity: {
    list(input: Record<string, never>): Promise<unknown>;
    set(input: ComputerIdentitySetInput): Promise<unknown>;
    /** The named operations; a platform from before computer names lacks them, and the store falls back. */
    named?: { list(input: Record<string, never>): Promise<unknown>; set(input: ComputerIdentityNamedSetInput): Promise<unknown> };
    /** The owner's theme for default names; absent on a platform from before it (the default theme applies). */
    theme?: { get(input: Record<string, never>): Promise<unknown>; set(input: ComputerNameThemeSetInput): Promise<unknown> };
  } };
}

type IdentityOperations = ComputerIdentityClient["computers"]["identity"];

/** `stale`: the store moved to another account while the save was in flight; nothing changed on screen. */
export type ComputerIdentitySaveResult = { ok: true } | { ok: false; reason: "conflict" | "failed" | "invalid" | "unsupported" | "stale" };

/** Answers that mean the platform has no named operations (it predates computer names), not a passing failure. */
const MISSING_OPERATION = new Set(["not_found", "update_required"]);
/** What a save changes: the icon and color (null = Auto), the name (null = the default label), or both. */
export interface ComputerIdentityChange { identity?: ComputerIdentityChoice | null; name?: string | null }

/** A name as the store accepts it (trimmed, 1-64 characters, no control characters), or why not. */
export function validateComputerName(input: string): { ok: true; value: string } | { ok: false; error: string } {
  const parsed = ComputerIdentityNameSchema.safeParse(input);
  if (parsed.success) return { ok: true, value: parsed.data };
  return { ok: false, error: input.trim().length === 0 ? "Enter a name." : "Use up to 64 characters, without line breaks." };
}

interface StoredEntry { identity: ComputerIdentity | null; name: string | null; revision: number }

const LOCAL_STORAGE_KEY = "matrix.studio.computerIdentities.v1";
const LOCAL_THEME_KEY = "matrix.studio.computerNameTheme.v1";

/**
 * Identities kept on this device when there is no account (Hamed: names stored locally without one). Same contract and
 * revision rule as the platform operations, so the store treats both alike.
 */
function localIdentityClient(storage: Pick<Storage, "getItem" | "setItem">): ComputerIdentityClient {
  const read = (): Map<string, ComputerIdentityNamedRecord> => {
    try {
      const parsed = JSON.parse(storage.getItem(LOCAL_STORAGE_KEY) ?? "[]") as unknown;
      const rows = Array.isArray(parsed) ? parsed.slice(0, MAX_COMPUTER_IDENTITIES) : [];
      return new Map(rows.flatMap((row) => { const record = ComputerIdentityNamedRecordSchema.safeParse(row); return record.success ? [[record.data.computerId, record.data] as const] : []; }));
    } catch (err: unknown) {
      console.warn("[studio] local computer identities unreadable", err instanceof Error ? err.name : "unknown");
      return new Map();
    }
  };
  const conflict = () => Object.assign(new Error("conflict"), { code: "conflict" });
  const named = {
    async list() { return { items: [...read().values()] }; },
    async set(input: ComputerIdentityNamedSetInput) {
      const rows = read();
      const current = rows.get(input.computerId);
      if (input.baseRevision !== (current?.revision ?? 0)) throw conflict();
      const identity = input.identity !== undefined ? input.identity : (current?.identity ?? null);
      const name = input.name !== undefined ? input.name : (current?.name ?? null);
      if (!current && !identity && !name) return { computerId: input.computerId, identity: null, name: null, revision: 0 };
      if (!current && rows.size >= MAX_COMPUTER_IDENTITIES) throw Object.assign(new Error("too_large"), { code: "too_large" });
      const record = { computerId: input.computerId, identity, name, revision: (current?.revision ?? 0) + 1 };
      rows.set(input.computerId, record);
      storage.setItem(LOCAL_STORAGE_KEY, JSON.stringify([...rows.values()]));
      return record;
    },
  };
  const readThemeRow = (): unknown => {
    try {
      return JSON.parse(storage.getItem(LOCAL_THEME_KEY) ?? "null");
    } catch (err: unknown) {
      console.warn("[studio] local computer name theme unreadable", err instanceof Error ? err.name : "unknown");
      return null;
    }
  };
  const theme = {
    async get(): Promise<ComputerNameThemeState> {
      const parsed = ComputerNameThemeStateSchema.safeParse(readThemeRow());
      return parsed.success ? parsed.data : { theme: DEFAULT_COMPUTER_NAME_THEME, revision: 0 };
    },
    async set(input: ComputerNameThemeSetInput): Promise<ComputerNameThemeState> {
      const current = await theme.get();
      if (input.baseRevision !== current.revision) throw conflict();
      const next = { theme: input.theme, revision: current.revision + 1 };
      storage.setItem(LOCAL_THEME_KEY, JSON.stringify(next));
      return next;
    },
  };
  return { computers: { identity: { list: named.list, set: named.set, named, theme } } };
}
interface State {
  /** Keyed by identity key (`computer:<slot>`, `node:<uuid>`, `device:<id>`). */
  entries: ReadonlyMap<string, StoredEntry>;
  /** The computer whose picker is open (a Studio sidebar id). */
  editing: { computerId: string } | null;
  /**
   * The computers in use (Studio id -> name), published by the sidebar, so every surface resolves identities against
   * the same set and shows the same defaults; a mark button adds its own computer when it opens the picker.
   */
  known: ReadonlyMap<string, string>;
  /**
   * Whether the bound platform stores computer names: false against one from before them (rename is unavailable),
   * null until the first read (then the client's having the named operations decides).
   */
  namesSupported: boolean | null;
  /** The owner's theme for default names (null until read: the default theme applies). */
  theme: ComputerNameThemeState | null;
}

/** Computers Studio can list (STUDIO_MAX_COMPUTERS 85) plus paired nodes. */
const MAX_KNOWN = 128;
const EMPTY: State = { entries: new Map(), editing: null, known: new Map(), namesSupported: null, theme: null };

/**
 * Every known computer's display name for one snapshot (Hamed 16:2x): the owner's name, else the label when it means
 * something and is free, else a free word of the owner's theme stable per computer (resolveComputerDisplayNames, the
 * rule the CLI shares); cached per snapshot.
 */
const resolvedNameCache = new WeakMap<State, Map<string, string>>();

function errorCode(err: unknown): string | undefined {
  return typeof err === "object" && err !== null && "code" in err && typeof err.code === "string" ? err.code : undefined;
}

/** A stored choice as a mark identity; an icon choice keeps a placeholder emoji the mark never shows. */
function toIdentity(choice: ComputerIdentityChoice | null): ComputerIdentity | null {
  if (!choice) return null;
  return "icon" in choice ? { color: choice.color, emoji: COMPUTER_EMOJI[0], icon: choice.icon } : { color: choice.color, emoji: choice.emoji };
}

/**
 * One store per window: the owner's stored computer identities (section 89) and the open picker. Hosts bind it to
 * the signed-in account's client; every mark (sidebar, tabs, status bar, Chat's run-on control, Settings) reads it.
 * Writes name the revision they read, so a stale picker gets `conflict` and the store reloads.
 */
function createComputerIdentityStore() {
  let state = EMPTY;
  let getClient: (() => ComputerIdentityClient | null) | null = null;
  let deviceKey: string | null = null;
  let generation = 0;
  const listeners = new Set<() => void>();
  const publish = (next: State) => {
    state = next;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error: unknown) {
        console.warn("[studio] computer identity subscriber failed", error instanceof Error ? error.name : "UnknownError");
      }
    }
  };

  /** An older SDK can lack this namespace. Defaults stay available without an identity transport. */
  function identityOperations(): IdentityOperations | null {
    try {
      const identity = getClient?.()?.computers?.identity;
      return typeof identity?.list === "function" && typeof identity.set === "function" ? identity : null;
    } catch (error: unknown) {
      console.warn("[studio] computer identity client unavailable", error instanceof Error ? error.name : "UnknownError");
      return null;
    }
  }

  /** A Studio computer id as its identity key; This Mac (`local`) is keyed per device, or not at all without one. */
  function keyFor(computerId: string): string | null {
    const key = computerId === STUDIO_LOCAL_COMPUTER_ID ? deviceKey : computerId;
    return key && ComputerIdentityKeySchema.safeParse(key).success ? key : null;
  }

  const themeOf = (snapshot: State): ComputerNameTheme => snapshot.theme?.theme ?? DEFAULT_COMPUTER_NAME_THEME;

  function resolvedNames(snapshot: State): Map<string, string> {
    const cached = resolvedNameCache.get(snapshot);
    if (cached) return cached;
    const result = resolveComputerDisplayNames([...snapshot.known].map(([id, deviceName]) => {
      const key = keyFor(id);
      return { id, deviceName, machineId: key ?? id, name: key ? snapshot.entries.get(key)?.name : null };
    }), themeOf(snapshot));
    resolvedNameCache.set(snapshot, result);
    return result;
  }

  function storedFor(ids: readonly string[], entries: ReadonlyMap<string, StoredEntry>): Map<string, ComputerIdentity> {
    const result = new Map<string, ComputerIdentity>();
    for (const id of ids) {
      const key = keyFor(id);
      const identity = key ? entries.get(key)?.identity : null;
      if (identity) result.set(id, identity);
    }
    return result;
  }

  function bind(next: () => ComputerIdentityClient | null, options: { deviceKey?: string }) {
    generation++;
    getClient = next;
    deviceKey = options.deviceKey ?? null;
    publish({ ...EMPTY, known: state.known });
  }

  function reset() { generation++; getClient = null; deviceKey = null; publish({ ...EMPTY, known: state.known }); }

  /**
   * The owner's identities with names when the platform has the named operations; otherwise (a platform from before
   * computer names) the released list, so icons and revisions still show and renaming reports unsupported.
   */
  async function readItems(identity: IdentityOperations): Promise<{ items: Array<{ computerId: string; identity: ComputerIdentityChoice | null; name: string | null; revision: number }>; named: boolean }> {
    if (identity.named) {
      try {
        return { items: ComputerIdentityNamedListOutputSchema.parse(await identity.named.list({})).items, named: true };
      } catch (err: unknown) {
        // A passing failure (timeout, unavailable) keeps what is shown; only a missing operation turns names off.
        if (!MISSING_OPERATION.has(errorCode(err) ?? "")) throw err;
        console.warn("[studio] named computer identities missing; reading icons only", errorCode(err));
      }
    }
    const legacy = ComputerIdentityListOutputSchema.parse(await identity.list({}));
    return { items: legacy.items.map((item) => ({ ...item, name: null })), named: false };
  }

  async function readTheme(identity: IdentityOperations): Promise<ComputerNameThemeState | null> {
    if (!identity.theme) return null;
    try {
      return ComputerNameThemeStateSchema.parse(await identity.theme.get({}));
    } catch (err: unknown) {
      if (MISSING_OPERATION.has(errorCode(err) ?? "")) return null;
      throw err;
    }
  }

  async function refresh(): Promise<void> {
    const identity = identityOperations();
    if (!identity) return;
    const at = generation;
    try {
      const [{ items, named }, theme] = await Promise.all([readItems(identity), readTheme(identity)]);
      if (at !== generation) return;
      publish({ ...state, namesSupported: named, theme, entries: new Map(items.map((item) => [item.computerId, { identity: toIdentity(item.identity), name: item.name, revision: item.revision }])) });
    } catch (err: unknown) {
      console.warn("[studio] computer identities read failed", errorCode(err) ?? (err instanceof Error ? err.name : "unknown"));
    }
  }

  async function save(computerId: string, change: ComputerIdentityChange): Promise<ComputerIdentitySaveResult> {
    const identity = identityOperations();
    const key = keyFor(computerId);
    if (!identity || !key) return { ok: false, reason: "failed" };
    if (change.identity === undefined && change.name === undefined) return { ok: true };
    const current = state.entries.get(key);
    const baseRevision = current?.revision ?? 0;
    const namedOps = state.namesSupported === false ? undefined : identity.named;
    if (!namedOps && change.name !== undefined) return { ok: false, reason: "unsupported" };
    const at = generation;
    try {
      const committed = namedOps
        ? ComputerIdentityNamedSetOutputSchema.parse(await namedOps.set({ computerId: key, ...change, baseRevision }))
        : { ...ComputerIdentitySetOutputSchema.parse(await identity.set({ computerId: key, identity: change.identity ?? null, baseRevision })), name: current?.name ?? null };
      // Rebound to another account while this was in flight: its result belongs to the previous owner.
      if (at !== generation) return { ok: false, reason: "stale" };
      const entries = new Map(state.entries);
      if (committed.revision === 0) entries.delete(key);
      else entries.set(key, { identity: toIdentity(committed.identity), name: committed.name, revision: committed.revision });
      publish({ ...state, entries });
      return { ok: true };
    } catch (err: unknown) {
      if (at !== generation) return { ok: false, reason: "stale" };
      if (errorCode(err) === "conflict") {
        await refresh();
        // Another account may have bound during that reload: the conflict was the previous owner's.
        return at !== generation ? { ok: false, reason: "stale" } : { ok: false, reason: "conflict" };
      }
      console.warn("[studio] computer identity write failed", errorCode(err) ?? (err instanceof Error ? err.name : "unknown"));
      return { ok: false, reason: "failed" };
    }
  }

  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getSnapshot: () => state,
    /** Bind to the signed-in account's client. `deviceKey` (`device:<id>`) keys This Mac on this device. */
    bind,
    /** No account: keep identities and names in this device's storage (falls back to unbound without storage). */
    bindLocal(options: { deviceKey?: string; storage?: Pick<Storage, "getItem" | "setItem"> }) {
      const storage = options.storage ?? (typeof window === "undefined" ? undefined : window.localStorage);
      if (!storage) { reset(); return; }
      const client = localIdentityClient(storage);
      bind(() => client, options);
    },
    refresh,
    save,
    /** Rename a computer (null restores its default label). Validated as `validateComputerName`. */
    async setName(computerId: string, name: string | null): Promise<ComputerIdentitySaveResult> {
      if (name === null) return save(computerId, { name: null });
      const valid = validateComputerName(name);
      return valid.ok ? save(computerId, { name: valid.value }) : { ok: false, reason: "invalid" };
    },
    /**
     * A computer's display name: the owner's name for it, else its label (`fallback`) when that means something and
     * no other computer has it, else a friendly name from the owner's theme (stable per computer).
     */
    nameOf(computerId: string, fallback: string, snapshot: State = state): string {
      const key = keyFor(computerId);
      const own = key ? snapshot.entries.get(key)?.name : null;
      if (own) return own;
      const names = resolvedNames(snapshot);
      return names.get(computerId) ?? computerDisplayName({ name: null, deviceName: fallback, machineId: key ?? computerId, theme: themeOf(snapshot), taken: [...names.values()] });
    },
    /**
     * The name a computer shows when the owner hasn't named it: the same rule as `nameOf`, ignoring its own stored name
     * (other computers' names still count as taken). Equal to `nameOf` while it isn't renamed; Rename uses it so typing
     * the default back clears the name.
     */
    defaultNameOf(computerId: string, fallback: string, snapshot: State = state): string {
      const key = keyFor(computerId);
      const names = resolvedNames(snapshot);
      if (names.has(computerId) && !(key && snapshot.entries.get(key)?.name)) return names.get(computerId)!;
      const taken = [...names].filter(([id]) => id !== computerId).map(([, name]) => name);
      return computerDisplayName({ name: null, deviceName: snapshot.known.get(computerId) ?? fallback, machineId: key ?? computerId, theme: themeOf(snapshot), taken });
    },
    /** The owner's theme for default computer names, changed against the revision read. */
    async setTheme(theme: ComputerNameTheme): Promise<ComputerIdentitySaveResult> {
      const identity = identityOperations();
      if (!identity?.theme) return { ok: false, reason: identity ? "unsupported" : "failed" };
      const at = generation;
      try {
        const committed = ComputerNameThemeStateSchema.parse(await identity.theme.set({ theme, baseRevision: state.theme?.revision ?? 0 }));
        if (at !== generation) return { ok: false, reason: "stale" };
        publish({ ...state, theme: committed });
        return { ok: true };
      } catch (err: unknown) {
        if (at !== generation) return { ok: false, reason: "stale" };
        if (errorCode(err) === "conflict") {
          await refresh();
          return at !== generation ? { ok: false, reason: "stale" } : { ok: false, reason: "conflict" };
        }
        console.warn("[studio] computer name theme write failed", errorCode(err) ?? (err instanceof Error ? err.name : "unknown"));
        return { ok: false, reason: "failed" };
      }
    },
    /** The owner's own name for a computer, or null while it shows its default. */
    customName(computerId: string, snapshot: State = state): string | null {
      const key = keyFor(computerId);
      return (key ? snapshot.entries.get(key)?.name : null) ?? null;
    },
    /** Stored identities for these Studio computer ids (only the ones the owner changed), from `entries` (a snapshot). */
    stored: (ids: readonly string[], entries: ReadonlyMap<string, StoredEntry> = state.entries) => storedFor(ids, entries),
    /** Whether this computer can be given an identity here (This Mac needs a device key). */
    editable: (computerId: string) => keyFor(computerId) !== null && identityOperations() !== null,
    /** The sidebar's computers (id -> name), replacing the previous list; unchanged lists publish nothing. */
    setKnown(computers: ReadonlyArray<{ id: string; name: string }>) {
      const next = new Map(computers.slice(0, MAX_KNOWN).map((computer) => [computer.id, computer.name]));
      if (next.size === state.known.size && [...next].every(([id, name]) => state.known.get(id) === name)) return;
      publish({ ...state, known: next });
    },
    /** Identities as every surface shows them: the owner's choice, else the default among the known computers. */
    resolve: (ids: readonly string[], snapshot: State = state): Map<string, ComputerIdentity> => {
      const all = [...new Set([...snapshot.known.keys(), ...ids])];
      return assignComputerIdentities(all, storedFor(all, snapshot.entries));
    },
    /** Open the picker; `name` names a computer the sidebar doesn't list (a Settings row, a paired node). */
    open(computerId: string, name?: string) {
      const known = name && !state.known.has(computerId) && state.known.size < MAX_KNOWN ? new Map(state.known).set(computerId, name) : state.known;
      publish({ ...state, known, editing: { computerId } });
    },
    close() { publish({ ...state, editing: null }); },
    /** Tests and sign-out. */
    reset,
  };
}

export const computerIdentityStore = createComputerIdentityStore();

/** Rename a computer (null restores its default label); `{ ok: false, reason }` when it isn't saved. */
export const setComputerName = (computerId: string, name: string | null) => computerIdentityStore.setName(computerId, name);
/** Pick the theme for default computer names (Settings › Computers). */
export const setComputerNameTheme = (theme: ComputerNameTheme) => computerIdentityStore.setTheme(theme);

/** The owner's theme for default computer names and its revision (plants until read or picked). */
export function useComputerNameTheme(): ComputerNameThemeState {
  return useComputerIdentityState().theme ?? { theme: DEFAULT_COMPUTER_NAME_THEME, revision: 0 };
}

/** Re-renders when stored identities or the open picker change. */
export function useComputerIdentityState(): State {
  return useSyncExternalStore(computerIdentityStore.subscribe, computerIdentityStore.getSnapshot, computerIdentityStore.getSnapshot);
}

/**
 * Both hosts: bind the store to the signed-in account (null = signed out) and reread on focus and visibility, so a
 * change made on another device shows up. `getClient` is read on every call.
 */
export function useComputerIdentitySync(accountId: string | null, getClient: () => ComputerIdentityClient | null, deviceKey?: string): void {
  const latestClient = useRef(getClient);
  useEffect(() => { latestClient.current = getClient; });
  useEffect(() => {
    // No account: identities and names are kept on this device (This Mac keyed by its device key).
    if (!accountId) { computerIdentityStore.bindLocal(deviceKey ? { deviceKey } : {}); void computerIdentityStore.refresh(); return; }
    computerIdentityStore.bind(() => latestClient.current(), deviceKey ? { deviceKey } : {});
    void computerIdentityStore.refresh();
    const onFocus = () => { void computerIdentityStore.refresh(); };
    const onVisible = () => { if (document.visibilityState !== "hidden") onFocus(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.removeEventListener("focus", onFocus); document.removeEventListener("visibilitychange", onVisible); };
  }, [accountId, deviceKey]);
}

/** One computer's identity as shown everywhere (stored, else the default among the known computers). */
export function useComputerIdentity(computerId: string): ComputerIdentity {
  const snapshot = useComputerIdentityState();
  return useMemo(() => computerIdentityStore.resolve([computerId], snapshot).get(computerId)!, [computerId, snapshot]);
}

/**
 * Everything a surface needs to show and edit one computer (Settings › Computers rows and detail, the sidebar's inline
 * rename): its mark, its display name (the owner's, else `defaultLabel`), the owner's own name or null, and whether
 * this computer's name and icon can be changed here.
 */
export function useComputerIdentityDetails(computerId: string, defaultLabel: string) {
  const snapshot = useComputerIdentityState();
  return useMemo(() => ({
    identity: computerIdentityStore.resolve([computerId], snapshot).get(computerId)!,
    name: computerIdentityStore.nameOf(computerId, defaultLabel, snapshot),
    customName: computerIdentityStore.customName(computerId, snapshot),
    editable: computerIdentityStore.editable(computerId),
    renamable: computerIdentityStore.editable(computerId) && snapshot.namesSupported !== false,
  }), [computerId, defaultLabel, snapshot]);
}
