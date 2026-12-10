import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import {
  ComputerIdentityKeySchema, ComputerIdentityListOutputSchema, ComputerIdentitySetOutputSchema, STUDIO_LOCAL_COMPUTER_ID,
  type ComputerIdentityChoice, type ComputerIdentitySetInput,
} from "@matrix-os/contracts/studio";
import { assignComputerIdentities, COMPUTER_EMOJI, type ComputerIdentity } from "./computer-identity.js";

/** The root SDK's `client.computers.identity` (Figma section 89), on the authenticated platform transport. */
export interface ComputerIdentityClient {
  computers: { identity: { list(input: Record<string, never>): Promise<unknown>; set(input: ComputerIdentitySetInput): Promise<unknown> } };
}

export type ComputerIdentitySaveResult = { ok: true } | { ok: false; reason: "conflict" | "failed" };

interface StoredEntry { identity: ComputerIdentity | null; revision: number }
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
}

/** Computers Studio can list (STUDIO_MAX_COMPUTERS 85) plus paired nodes. */
const MAX_KNOWN = 128;
const EMPTY: State = { entries: new Map(), editing: null, known: new Map() };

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
  const publish = (next: State) => { state = next; for (const listener of [...listeners]) listener(); };

  /** A Studio computer id as its identity key; This Mac (`local`) is keyed per device, or not at all without one. */
  function keyFor(computerId: string): string | null {
    const key = computerId === STUDIO_LOCAL_COMPUTER_ID ? deviceKey : computerId;
    return key && ComputerIdentityKeySchema.safeParse(key).success ? key : null;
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

  async function refresh(): Promise<void> {
    const client = getClient?.();
    if (!client) return;
    const at = generation;
    try {
      const { items } = ComputerIdentityListOutputSchema.parse(await client.computers.identity.list({}));
      if (at !== generation) return;
      publish({ ...state, entries: new Map(items.map((item) => [item.computerId, { identity: toIdentity(item.identity), revision: item.revision }])) });
    } catch (err: unknown) {
      console.warn("[studio] computer identities read failed", errorCode(err) ?? (err instanceof Error ? err.name : "unknown"));
    }
  }

  async function save(computerId: string, choice: ComputerIdentityChoice | null): Promise<ComputerIdentitySaveResult> {
    const client = getClient?.();
    const key = keyFor(computerId);
    if (!client || !key) return { ok: false, reason: "failed" };
    const baseRevision = state.entries.get(key)?.revision ?? 0;
    try {
      const committed = ComputerIdentitySetOutputSchema.parse(await client.computers.identity.set({ computerId: key, identity: choice, baseRevision }));
      const entries = new Map(state.entries);
      if (committed.revision === 0) entries.delete(key);
      else entries.set(key, { identity: toIdentity(committed.identity), revision: committed.revision });
      publish({ ...state, entries });
      return { ok: true };
    } catch (err: unknown) {
      if (errorCode(err) === "conflict") { await refresh(); return { ok: false, reason: "conflict" }; }
      console.warn("[studio] computer identity write failed", errorCode(err) ?? (err instanceof Error ? err.name : "unknown"));
      return { ok: false, reason: "failed" };
    }
  }

  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getSnapshot: () => state,
    /** Bind to the signed-in account's client. `deviceKey` (`device:<id>`) keys This Mac on this device. */
    bind(next: () => ComputerIdentityClient | null, options: { deviceKey?: string }) {
      generation++;
      getClient = next;
      deviceKey = options.deviceKey ?? null;
      publish({ ...EMPTY });
    },
    refresh,
    save,
    /** Stored identities for these Studio computer ids (only the ones the owner changed), from `entries` (a snapshot). */
    stored: (ids: readonly string[], entries: ReadonlyMap<string, StoredEntry> = state.entries) => storedFor(ids, entries),
    /** Whether this computer can be given an identity here (This Mac needs a device key). */
    editable: (computerId: string) => Boolean(getClient) && keyFor(computerId) !== null,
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
    reset() { generation++; getClient = null; deviceKey = null; publish({ ...EMPTY }); },
  };
}

export const computerIdentityStore = createComputerIdentityStore();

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
    if (!accountId) { computerIdentityStore.reset(); return; }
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
