import { useEffect, useEffectEvent, useRef } from "react";
import type { ClientViewMode, StudioLayoutPrefsV1 } from "@matrix-os/contracts/studio";
import { isTypingTarget, useStudioChordKeys } from "@matrix-os/ui/studio";
import { SHORTCUT_ACTION_IDS } from "@matrix-os/contracts/keyboard-shortcuts";

const CATALOG_ACTION_IDS: ReadonlySet<string> = new Set(SHORTCUT_ACTION_IDS);
import { useStudioShell } from "../../stores/studio/studio-shell";
import { useUi } from "../../stores/ui";
import type { Tab } from "../../stores/tabs";
import { useFirstRun } from "../first-run/first-run-store";
import { useStudioTabsView } from "./studio-actions";

/** Native app pages paint above the renderer; an open Studio dialog takes the overlay lease so they hide. */
export function useOverlayLease(open: boolean): void {
  useEffect(() => {
    if (!open) return;
    useUi.getState().acquireRendererOverlay();
    return () => useUi.getState().releaseRendererOverlay();
  }, [open]);
}

/**
 * A tab hidden by ⌘W shows again on a new focus action (⌘⇧T, palette, link), never right after closing.
 * On mount the active tab always shows: it may have been reopened while Desktop or Canvas was on screen.
 */
export function useShowReopenedHiddenTab(activeTabId: string | null): void {
  const previousActive = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (activeTabId !== previousActive.current && activeTabId && useStudioTabsView.getState().hidden.includes(activeTabId)) {
      useStudioTabsView.getState().show(activeTabId);
    }
    previousActive.current = activeTabId;
  }, [activeTabId]);
}

export { useFocusActivePane } from "@matrix-os/ui/studio";

/** Checklist facts come only from what really happened (R38); the store loads before anything is recorded. */
export function useChecklistObservation({ status, connected, tabs, sessions, hydrated }: {
  status: string;
  connected: boolean;
  tabs: readonly Tab[];
  sessions: ReadonlyArray<{ agent?: string; agentVisualStatus?: string }>;
  hydrated: boolean;
}): void {
  useEffect(() => {
    if (!hydrated) return;
    const observe = useFirstRun.getState().observe;
    if (status === "signed-in") observe("signed-in");
    if (connected) observe("computer-connected");
    if (tabs.some((t) => t.kind === "terminal" || t.kind === "terminals")) observe("terminal-opened");
    if (tabs.some((t) => t.kind === "project" || (t.kind === "work" && t.workRoute === "project"))) observe("project-opened");
    if (sessions.some((s) => s.agent && s.agentVisualStatus)) observe("agent-started");
  }, [hydrated, status, connected, sessions, tabs]);
}

/** Studio's renderer keys: ⌃⌘1–3 views, ⌘⌥B right panel, ⌘B sidebar, ? shortcut sheet outside inputs. */
export function useStudioKeys({ onViewChange, setLayout, openSheet, isFlagOn }: {
  onViewChange: (mode: ClientViewMode) => void;
  setLayout: (patch: Partial<StudioLayoutPrefsV1>) => void;
  openSheet: () => void;
  isFlagOn: (flag: string) => boolean;
}): void {
  // Sidebar, right panel, view switch and registered command keys win over a focused terminal (t14m). The palette
  // is the menu's catalog key (nav.palette) and tab N the catalog's, so they are not bound twice here; nor is a
  // registered command whose id the catalog binds (brain.capture), which the catalog already runs.
  useStudioChordKeys({
    host: "electron", deferToNativeCatalog: true, isFlagOn,
    boundElsewhere: (commandId) => CATALOG_ACTION_IDS.has(commandId),
    sidebar: () => setLayout({ sidebarCollapsed: !useStudioShell.getState().layout.sidebarCollapsed }),
    rightPanel: () => {
      const rp = useStudioShell.getState().layout.rightPanel;
      setLayout({ rightPanel: { ...rp, open: !rp.open } });
    },
    view: onViewChange,
  });
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.key === "?" && !event.metaKey && !event.ctrlKey && !isTypingTarget(event.target)) {
      event.preventDefault();
      openSheet();
    }
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
}
