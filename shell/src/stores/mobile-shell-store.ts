import { create } from "zustand";

/** Web Mobile Studio v2 navigation (spec 2794 A6). Serializable state only. */
export type WebMobileTab = "studio" | "inbox" | "rabbits" | "brain" | "more";
export type WebMobileFilter = "all" | "needs_you" | "working" | "done";

export interface MobileShellState {
  tab: WebMobileTab;
  /** "all" or a computer id. */
  selection: string;
  filter: WebMobileFilter;
  /** The session open full screen on this computer, as `computerId/sessionId`. */
  openSession: string | null;
  /** The inbox item open, as `computerId/itemId`. */
  openItem: string | null;
  /** The person chose the classic launcher for this visit. */
  classic: boolean;
  /** An app or built-in path the classic launcher opens on arrival (Store Open, Build with Matrix). */
  classicLaunch: string | null;
  /** More › Shared with me is open (ENG-767 §19); `added` names the scope just accepted. */
  sharedWithMe: { added: string | null } | null;
  setTab: (tab: WebMobileTab) => void;
  openSharedWithMe: (added: string | null) => void;
  closeSharedWithMe: () => void;
  select: (selection: string) => void;
  setFilter: (filter: WebMobileFilter) => void;
  openSessionView: (key: string | null) => void;
  openInboxItem: (key: string | null) => void;
  setClassic: (classic: boolean) => void;
  openInClassic: (path: string) => void;
}

export const useMobileShellStore = create<MobileShellState>((set) => ({
  tab: "studio",
  selection: "all",
  filter: "all",
  openSession: null,
  openItem: null,
  classic: false,
  classicLaunch: null,
  sharedWithMe: null,
  // Pressing the active tab again pops it to its root (MB-F2).
  setTab: (tab) => set((state) => (state.tab === tab ? { openSession: null, openItem: null, sharedWithMe: null } : { tab, openSession: null, openItem: null, sharedWithMe: null })),
  openSharedWithMe: (added) => set({ tab: "more", openSession: null, openItem: null, sharedWithMe: { added } }),
  closeSharedWithMe: () => set({ sharedWithMe: null }),
  select: (selection) => set({ selection }),
  setFilter: (filter) => set({ filter }),
  openSessionView: (openSession) => set({ openSession }),
  openInboxItem: (openItem) => set({ openItem }),
  setClassic: (classic) => set({ classic, classicLaunch: null }),
  openInClassic: (path) => set({ classic: true, classicLaunch: path }),
}));
