import type { BrainStatus, BrainTreeEntry } from "@matrix-os/contracts/brain";
import { create } from "zustand";
import { brainApi } from "./api";

const EXPANDED_KEY = "studio.brain.expanded";
const MAX_DIRS = 200;

function readExpanded(): string[] {
  try {
    const raw = globalThis.localStorage?.getItem(EXPANDED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string").slice(0, MAX_DIRS) : [];
  } catch (error: unknown) {
    console.warn("[brain] expanded folders unreadable", error instanceof Error ? error.name : "unknown");
    return [];
  }
}

function writeExpanded(dirs: readonly string[]): void {
  try {
    globalThis.localStorage?.setItem(EXPANDED_KEY, JSON.stringify(dirs.slice(0, MAX_DIRS)));
  } catch (error: unknown) {
    console.warn("[brain] expanded folders not saved", error instanceof Error ? error.name : "unknown");
  }
}

interface BrainState {
  /** Folder path ("" = vault root) -> its entries, as last read. Capped; oldest folders drop first. */
  dirs: Record<string, BrainTreeEntry[]>;
  expanded: string[];
  status: BrainStatus | null;
  rootState: "loading" | "ready" | "error";
  loadDir(dir: string): Promise<void>;
  toggle(dir: string): void;
  refresh(): Promise<void>;
}

/** The vault tree the sidebar draws, read folder by folder as the owner opens them; open folders are remembered. */
export const useBrain = create<BrainState>((set, get) => ({
  dirs: {},
  expanded: readExpanded(),
  status: null,
  rootState: "loading",
  async loadDir(dir) {
    try {
      const page = await brainApi.tree(dir);
      const dirs = { ...get().dirs, [dir]: page.entries };
      const keys = Object.keys(dirs);
      if (keys.length > MAX_DIRS) for (const key of keys.slice(0, keys.length - MAX_DIRS)) if (key !== "") delete dirs[key];
      set({ dirs, ...(dir === "" ? { rootState: "ready" as const } : {}) });
    } catch (error: unknown) {
      console.warn("[brain] folder failed", error instanceof Error ? error.message : "unknown");
      if (dir === "") set((state) => ({ rootState: state.dirs[""] ? "ready" : "error" }));
    }
  },
  toggle(dir) {
    const open = get().expanded.includes(dir);
    const expanded = open ? get().expanded.filter((item) => item !== dir) : [...get().expanded, dir];
    set({ expanded });
    writeExpanded(expanded);
    if (!open && !get().dirs[dir]) void get().loadDir(dir);
  },
  async refresh() {
    const loads = ["", ...get().expanded].map((dir) => get().loadDir(dir));
    const status = brainApi.status().then((next) => set({ status: next }), (error: unknown) => {
      console.warn("[brain] status failed", error instanceof Error ? error.message : "unknown");
    });
    await Promise.all([...loads, status]);
  },
}));
