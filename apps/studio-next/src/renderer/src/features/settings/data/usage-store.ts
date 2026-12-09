import type { UsageAgent } from "@matrix-os/contracts/ai-usage";
import { create } from "zustand";
import { fetchUsageReports, type UsageMode, type UsageRange, type UsageReports } from "./usage";

/**
 * AI usage state shared across visits to the page: the filters, and each computer's reports with
 * the time they arrived, so opening the page again renders at once and refreshes behind it.
 */
interface ComputerUsage { status: "loading" | "ready" | "error"; reports: UsageReports; at: number }

interface UsageState {
  computer: string;
  harness: UsageAgent | "all";
  range: UsageRange;
  mode: UsageMode;
  breakdown: "model" | "day";
  bySlot: Record<string, ComputerUsage>;
  set(patch: Partial<Pick<UsageState, "computer" | "harness" | "range" | "mode" | "breakdown">>): void;
  load(slots: readonly string[], force?: boolean): void;
}

const FRESH_MS = 60_000;
const MAX_SLOTS = 32;
const inflight = new Set<string>();

export const useUsage = create<UsageState>((set, get) => ({
  computer: "all",
  harness: "all",
  range: "30d",
  mode: "cost",
  breakdown: "model",
  bySlot: {},
  set: (patch) => set(patch),
  load(slots, force = false) {
    for (const slot of slots.slice(0, MAX_SLOTS)) {
      const current = get().bySlot[slot];
      if (inflight.has(slot)) continue;
      if (!force && current && current.status !== "error" && Date.now() - current.at < FRESH_MS) continue;
      inflight.add(slot);
      set((state) => ({ bySlot: { ...state.bySlot, [slot]: { status: current?.status === "ready" ? "ready" : "loading", reports: current?.reports ?? [], at: current?.at ?? 0 } } }));
      void fetchUsageReports(slot)
        .then((reports) => set((state) => ({ bySlot: { ...state.bySlot, [slot]: { status: "ready", reports, at: Date.now() } } })))
        .catch((error: unknown) => {
          console.warn("[settings] usage unavailable", slot, error instanceof Error ? error.message : typeof error);
          set((state) => ({ bySlot: { ...state.bySlot, [slot]: { status: current?.reports.length ? "ready" : "error", reports: current?.reports ?? [], at: Date.now() } } }));
        })
        .finally(() => inflight.delete(slot));
    }
  },
}));
