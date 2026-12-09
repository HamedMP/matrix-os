import { useEffect, useId } from "react";
import { create } from "zustand";
import { useWorkspace } from "@/platform/workspace";
import { useComputerFilter } from "@/shell/computer-filter";
import { leaveSettings, openSettings } from "@/features/settings/store";
import type { ComputerCard } from "./model";

/** Tab kinds this feature renders. */
export const SURFACE = { computer: "computer", add: "computer-add", settings: "computers-settings" } as const;

export type AddStep = "add" | "pair" | "fix";

/** 87.1 Add a computer (and its 87.2 pairing / 87.4 fix steps) in one reusable tab. */
export function openAddComputer(step: AddStep = "add", userCode?: string): void {
  if (useWorkspace.getState().rail === "settings") leaveSettings();
  useWorkspace.getState().openTab({ id: "computer-add", kind: SURFACE.add, title: "Add a computer", computer: null, params: { step, userCode: userCode ?? null } });
  if (useWorkspace.getState().tabs.some((tab) => tab.id === "computer-add")) {
    useWorkspace.getState().updateTab("computer-add", { params: { step, userCode: userCode ?? null } });
  }
}

/** 3b.17: a computer in its own tab. */
export function openComputerTab(card: Pick<ComputerCard, "id" | "name" | "slot" | "node">): void {
  // Figma 3b.17: the sidebar follows the computer the tab shows.
  if (card.slot) useComputerFilter.getState().set(card.slot);
  useWorkspace.getState().openTab({
    id: `computer:${card.id}`,
    kind: SURFACE.computer,
    title: card.name,
    computer: card.slot,
    params: { card: card.id, slot: card.slot, nodeId: card.node?.id ?? null },
  });
  // Settings takes over the main card; a tab opened from there should be seen.
  if (useWorkspace.getState().rail === "settings") leaveSettings();
}

/** 3g.8 Settings · Computers (the Settings takeover); `nodes` opens 87.3 capacity as a tab beside your work. */
export function openComputerSettings(view: "overview" | "nodes" = "overview"): void {
  if (view === "overview") {
    openSettings("computers");
    return;
  }
  useWorkspace.getState().openTab({ id: "computers-settings", kind: SURFACE.settings, title: "Computers", computer: null, params: { view } });
  if (useWorkspace.getState().rail === "settings") leaveSettings();
}

/** The SSH flow (3a.2-3a.5) is one dialog for the whole app, hosted by whichever computers view claimed it first. */
export interface SshDraft { name?: string; target?: string; fromConfig?: boolean }
interface SshDialogState {
  open: boolean;
  draft: SshDraft;
  host: string | null;
  show(draft: SshDraft): void;
  close(): void;
  claim(id: string): void;
  release(id: string): void;
}
export const useSshDialog = create<SshDialogState>((set, get) => ({
  open: false,
  draft: {},
  host: null,
  show: (draft) => set({ open: true, draft }),
  close: () => set({ open: false }),
  claim: (id) => { if (!get().host) set({ host: id }); },
  release: (id) => { if (get().host === id) set({ host: null }); },
}));

export function openSshDialog(draft: SshDraft = {}): void {
  useSshDialog.getState().show(draft);
}

/** True for the one mounted view that renders the SSH dialog. */
export function useSshDialogHost(): boolean {
  const id = useId();
  const host = useSshDialog((state) => state.host);
  useEffect(() => {
    useSshDialog.getState().claim(id);
    return () => useSshDialog.getState().release(id);
  }, [id]);
  useEffect(() => {
    if (host === null) useSshDialog.getState().claim(id);
  }, [host, id]);
  return host === id;
}
