import { create } from "zustand";
import type { PaneLayout } from "./layout";
import type { TerminalFacts } from "./model";

/**
 * Terminals state. Serializable: facts per terminal (from the events stream), the pane
 * layout of each open terminal tab (keyed by shell tab id), and transient UI (rename,
 * find, picker). The live sockets live in `events.ts` and `attach.ts`, never here.
 */
export type ComputerLink = "connecting" | "live" | "offline" | "error";

interface TerminalsState {
  facts: Record<string, TerminalFacts>;
  links: Record<string, ComputerLink>;
  layouts: Record<string, PaneLayout>;
  /** Pane being renamed in place (F2). */
  renaming: string | null;
  /** Shell tab whose find bar is open (⌘F). */
  findTab: string | null;
  pickerOpen: boolean;
  /** The 25.1 "+" menu: which computer it starts a terminal on, or null when closed. */
  agentMenu: string | null;
  /** The project the 25.1 menu starts in (from a project's "+"), else the focused terminal's folder. */
  agentProject: { id: string; cwd: string } | null;
  /** Shell tab ids of the most recently shown terminal tabs, newest first (kept warm). */
  recent: string[];
  setFacts(update: (facts: Record<string, TerminalFacts>) => Record<string, TerminalFacts>): void;
  setLink(computer: string, link: ComputerLink): void;
  setLayout(tabId: string, layout: PaneLayout | null): void;
  touch(tabId: string): void;
}

/** Three most recent terminal tabs stay attached in the background (Figma 6.5). */
export const WARM_TABS = 3;
const MAX_LAYOUTS = 64;

export const useTerminals = create<TerminalsState>((set, get) => ({
  facts: {},
  links: {},
  layouts: {},
  renaming: null,
  findTab: null,
  pickerOpen: false,
  agentMenu: null,
  agentProject: null,
  recent: [],
  setFacts(update) {
    const next = update(get().facts);
    if (next !== get().facts) set({ facts: next });
  },
  setLink(computer, link) {
    if (get().links[computer] !== link) set({ links: { ...get().links, [computer]: link } });
  },
  setLayout(tabId, layout) {
    const layouts = { ...get().layouts };
    if (layout) layouts[tabId] = layout;
    else delete layouts[tabId];
    // Bounded like the shell's tab cap: layouts of tabs long gone drop first.
    const keys = Object.keys(layouts);
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_LAYOUTS))) delete layouts[key];
    set({ layouts });
  },
  touch(tabId) {
    const recent = [tabId, ...get().recent.filter((id) => id !== tabId)].slice(0, WARM_TABS);
    if (recent.join() !== get().recent.join()) set({ recent });
  },
}));
