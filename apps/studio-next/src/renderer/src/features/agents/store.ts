import { create } from "zustand";
import { toggleSelected } from "./broadcast";
import type { GroupBy } from "./running-model";

export type AgentsTab = "running" | "board" | "rabbits" | "activity";

/** Agents page view state, so commands (⌘K "Board", the sidebar) can open a tab or dialog directly. */
interface AgentsView {
  tab: AgentsTab;
  groupBy: GroupBy;
  computer: string;
  newAgent: { open: boolean; computer: string | null; task: string };
  newGoal: boolean;
  /** 3c.6 Send to several: Running shows checkboxes; `selected` holds card ids (`slot:nodeId`). */
  selecting: boolean;
  selected: string[];
  setTab(tab: AgentsTab): void;
  setGroupBy(groupBy: GroupBy): void;
  setComputer(computer: string): void;
  openNewAgent(computer?: string | null, task?: string): void;
  closeNewAgent(): void;
  setNewGoal(open: boolean): void;
  setSelecting(on: boolean): void;
  toggle(id: string): void;
}

const TABS: readonly AgentsTab[] = ["running", "board", "rabbits", "activity"];
/** `?agentsTab=board` opens a tab directly (captures and deep links). */
function initialTab(): AgentsTab {
  const wanted = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("agentsTab");
  return TABS.find((tab) => tab === wanted) ?? "running";
}

export const useAgentsView = create<AgentsView>((set) => ({
  tab: initialTab(),
  groupBy: "status",
  computer: "all",
  newAgent: { open: false, computer: null, task: "" },
  newGoal: false,
  setTab: (tab) => set({ tab, selecting: false, selected: [] }),
  setGroupBy: (groupBy) => set({ groupBy }),
  setComputer: (computer) => set({ computer }),
  openNewAgent: (computer = null, task = "") => set({ newAgent: { open: true, computer, task } }),
  closeNewAgent: () => set((state) => ({ newAgent: { ...state.newAgent, open: false } })),
  setNewGoal: (newGoal) => set({ newGoal }),
  selecting: false,
  selected: [],
  setSelecting: (selecting) => set({ selecting, selected: [] }),
  toggle: (id) => set((state) => ({ selected: toggleSelected(state.selected, id) })),
}));
