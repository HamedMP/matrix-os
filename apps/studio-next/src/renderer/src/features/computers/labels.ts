import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { StudioComputer } from "@/platform/computers";
import { useComputersStore } from "@/platform/use-computers";

/**
 * Computer names the person chose (Rename on Settings · Computers). Kept on this device until the
 * platform can rename a computer (missing: an owner route to set a runtime slot's or node's label).
 * Keyed by card id (`slot:<slot>` or `node:<id>`); inventory names apply to the shared store, so
 * the sidebar, tabs and status bar follow.
 */
export const MAX_NAME = 40;
const MAX_ENTRIES = 64;

export function cleanName(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
}

interface LabelState { names: Record<string, string>; rename(cardId: string, name: string | null): void }

export const useComputerNames = create<LabelState>()(persist((set) => ({
  names: {},
  rename(cardId, name) {
    set((state) => {
      const next = { ...state.names };
      const clean = name === null ? "" : cleanName(name);
      if (clean) next[cardId] = clean;
      else delete next[cardId];
      return { names: Object.fromEntries(Object.entries(next).slice(-MAX_ENTRIES)) };
    });
  },
}), { name: "studio-next.computers.names", version: 1 }));

/** Inventory computers with chosen names applied; the same array when nothing changes. */
export function applyNames(computers: StudioComputer[], names: Record<string, string>, original: Map<string, string>): StudioComputer[] {
  let changed = false;
  const next = computers.map((computer) => {
    if (!original.has(computer.slot)) original.set(computer.slot, computer.label);
    const wanted = names[`slot:${computer.slot}`] ?? original.get(computer.slot)!;
    if (wanted === computer.label) return computer;
    changed = true;
    return { ...computer, label: wanted };
  });
  return changed ? next : computers;
}

/** The platform's own name for a slot, before any rename (for "Reset name"). */
const originals = new Map<string, string>();
export function originalName(slot: string): string | undefined {
  return originals.get(slot);
}

if (typeof window !== "undefined") {
  const sync = () => {
    const state = useComputersStore.getState();
    const next = applyNames(state.computers, useComputerNames.getState().names, originals);
    if (next !== state.computers) useComputersStore.setState({ computers: next });
  };
  useComputersStore.subscribe((state, previous) => {
    // A fresh inventory read carries platform names again: forget stale originals first.
    if (state.computers !== previous.computers) {
      for (const computer of state.computers) {
        const renamed = useComputerNames.getState().names[`slot:${computer.slot}`];
        if (!renamed || computer.label !== renamed) originals.set(computer.slot, computer.label);
      }
    }
    sync();
  });
  useComputerNames.subscribe(sync);
  sync();
}
