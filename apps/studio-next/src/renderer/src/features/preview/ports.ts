import { StudioPortsResponseSchema, type StudioPort } from "@matrix-os/contracts/studio";
import { useEffect } from "react";
import { create } from "zustand";
import { currentBearer } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { useWorkspace } from "@/platform/workspace";
import { useComputerFilter } from "@/shell/computer-filter";

/**
 * Dev servers listening on a computer (Figma 17.3, `GET /api/studio/ports`): the status bar's
 * "2 ports" and the Preview panel's list. One shared reader per window, refreshed every 30 s
 * while someone shows them; This Mac has no gateway, so it has no list here.
 */
const FRESH_MS = 30_000;
const MAX_SLOTS = 32;
const SLOT = /^[a-z0-9][a-z0-9-]{0,62}$/;

export interface ComputerPorts {
  status: "loading" | "ready" | "error";
  /** Everything listening at the last read (the Preview panel, so a dev server you just started shows). */
  ports: readonly StudioPort[];
  /** Ports seen in the last two reads (the first read counts whole): the status bar and its popover, so test runners and other short-lived listeners don't make the count jump. */
  steady: readonly StudioPort[];
  at: number;
}

/** Pure: the ports of `next` that were also listening at the previous read; with no previous read, all of them. */
export function steadyPorts(previous: readonly StudioPort[] | null, next: readonly StudioPort[]): StudioPort[] {
  if (!previous) return [...next];
  const seen = new Set(previous.map((port) => port.port));
  return next.filter((port) => seen.has(port.port));
}

interface PortsState {
  bySlot: Record<string, ComputerPorts>;
  load(slot: string, force?: boolean): void;
}

const inflight = new Set<string>();

/** Pure: the reply as the panel lists it, ports in ascending order. Unparseable replies throw. */
export function readPorts(value: unknown): StudioPort[] {
  return [...StudioPortsResponseSchema.parse(value).ports].sort((a, b) => a.port - b.port);
}

/** "1 port", "3 ports"; null when there are none (the status bar shows nothing then). */
export function portsLabel(count: number): string | null {
  if (count <= 0) return null;
  return `${count} ${count === 1 ? "port" : "ports"}`;
}

export async function fetchPorts(slot: string): Promise<StudioPort[]> {
  const token = await currentBearer();
  const query = slot === "primary" ? "" : `?runtime=${encodeURIComponent(slot)}`;
  const response = await fetch(`/api/studio/ports${query}`, {
    headers: { authorization: `Bearer ${token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`ports unavailable (${response.status})`);
  return readPorts(await response.json());
}

export const usePorts = create<PortsState>((set, get) => ({
  bySlot: {},
  load(slot, force = false) {
    if (!SLOT.test(slot) || slot === "this-mac" || inflight.has(slot)) return;
    const current = get().bySlot[slot];
    if (!force && current && Date.now() - current.at < FRESH_MS) return;
    inflight.add(slot);
    set((state) => {
      const bySlot = { ...state.bySlot, [slot]: { status: current?.status === "ready" ? "ready" as const : "loading" as const, ports: current?.ports ?? [], steady: current?.steady ?? [], at: current?.at ?? 0 } };
      // Bounded: the oldest computer drops out first.
      const keys = Object.keys(bySlot);
      for (const key of keys.slice(0, Math.max(0, keys.length - MAX_SLOTS))) delete bySlot[key];
      return { bySlot };
    });
    void fetchPorts(slot)
      .then((ports) => set((state) => {
        const before = state.bySlot[slot];
        const previous = before?.status === "ready" && before.at > 0 ? before.ports : null;
        return { bySlot: { ...state.bySlot, [slot]: { status: "ready", ports, steady: steadyPorts(previous, ports), at: Date.now() } } };
      }))
      .catch((error: unknown) => {
        console.warn("[preview] ports unavailable", slot, error instanceof Error ? error.message : typeof error);
        set((state) => ({ bySlot: { ...state.bySlot, [slot]: { status: current?.ports.length ? "ready" : "error", ports: current?.ports ?? [], steady: current?.steady ?? [], at: Date.now() } } }));
      })
      .finally(() => inflight.delete(slot));
  },
}));

/** The computer Preview and Ports follow: the active tab's, else the sidebar's, else Main. */
export function usePreviewComputer(): string {
  const tabComputer = useWorkspace((state) => state.tabs.find((tab) => tab.id === state.activeTabId)?.computer ?? null);
  const filtered = useComputerFilter((state) => state.slot);
  return tabComputer ?? filtered ?? "primary";
}

/** The ports of one computer, kept fresh while the caller is mounted. */
export function useComputerPorts(slot: string | null): ComputerPorts | null {
  const entry = usePorts((state) => (slot ? state.bySlot[slot] ?? null : null));
  useEffect(() => {
    if (!slot || fixtureActive("figma")) return;
    const load = (force = false) => usePorts.getState().load(slot, force);
    load();
    const timer = setInterval(() => { if (document.visibilityState === "visible") load(true); }, FRESH_MS);
    return () => clearInterval(timer);
  }, [slot]);
  return entry;
}
