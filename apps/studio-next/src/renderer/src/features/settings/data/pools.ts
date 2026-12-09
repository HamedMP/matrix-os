import type { AccountPool, AccountPoolUpdate, PoolCandidate, PoolHarness } from "@matrix-os/contracts/ai-accounts";
import { POOL_HARNESSES } from "@matrix-os/contracts/ai-accounts";
import { create } from "zustand";
import { fetchPool, fetchPoolCandidates, savePool, SettingsRequestError } from "./api";

/**
 * Account pools per harness (`/api/ai/accounts/pool`, spec 2792 LC-18): ordered members, the
 * limit policy and auto-continue. Writes are revision-checked; a conflict reloads the pool.
 */
type PoolEntry = { status: "loading" | "ready" | "error"; pool: AccountPool | null; candidates: PoolCandidate[]; saving: boolean };

interface PoolsState {
  pools: Partial<Record<PoolHarness, PoolEntry>>;
  load(harness: PoolHarness): Promise<void>;
  save(harness: PoolHarness, change: (pool: AccountPool) => Omit<AccountPoolUpdate, "harness" | "baseRevision">): Promise<boolean>;
}

export const isPoolHarness = (value: string): value is PoolHarness => (POOL_HARNESSES as readonly string[]).includes(value);

export const usePools = create<PoolsState>((set, get) => ({
  pools: {},
  async load(harness) {
    const current = get().pools[harness];
    set({ pools: { ...get().pools, [harness]: { status: current?.pool ? "ready" : "loading", pool: current?.pool ?? null, candidates: current?.candidates ?? [], saving: false } } });
    try {
      const [pool, candidates] = await Promise.all([fetchPool(harness), fetchPoolCandidates(harness)]);
      set({ pools: { ...get().pools, [harness]: { status: "ready", pool, candidates, saving: false } } });
    } catch (error: unknown) {
      console.warn("[settings] account pool unavailable", harness, error instanceof Error ? error.message : typeof error);
      set({ pools: { ...get().pools, [harness]: { status: "error", pool: current?.pool ?? null, candidates: current?.candidates ?? [], saving: false } } });
    }
  },
  async save(harness, change) {
    const entry = get().pools[harness];
    if (!entry?.pool) return false;
    const base = entry.pool;
    set({ pools: { ...get().pools, [harness]: { ...entry, saving: true } } });
    try {
      const pool = await savePool({ harness, baseRevision: base.revision, ...change(base) });
      set({ pools: { ...get().pools, [harness]: { ...entry, status: "ready", pool, saving: false } } });
      return true;
    } catch (error: unknown) {
      console.warn("[settings] account pool save failed", harness, error instanceof Error ? error.message : typeof error);
      set({ pools: { ...get().pools, [harness]: { ...entry, saving: false } } });
      if (error instanceof SettingsRequestError && error.code === "revision_conflict") void get().load(harness);
      return false;
    }
  },
}));

/** The members of a pool as an update payload (keeps order, labels and enablement). */
export function membersOf(pool: AccountPool): AccountPoolUpdate["members"] {
  return [...pool.members].sort((a, b) => a.position - b.position)
    .map(({ accountRef, label, provider, kind, enabled }) => ({ accountRef, label, provider, kind, enabled }));
}
