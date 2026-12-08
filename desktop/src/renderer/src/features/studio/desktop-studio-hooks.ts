import { useEffect, useEffectEvent, useRef } from "react";
import type { ClientViewMode, StudioLayoutPrefsV1 } from "@matrix-os/contracts/studio";
import { isTypingTarget } from "@matrix-os/ui/studio";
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

// Text entry first (xterm's helper textarea, the Chat composer, an input), then an explicit tab stop. Never a
// header button, which would show a focus ring nobody asked for.
const PANE_FOCUS_TARGETS = ["textarea", "input:not([type='hidden'])", "[contenteditable='true']", "[tabindex='0']:not(button)"];
// A terminal's input appears once it attaches (p50 ~0.5 s under load), so the pane is watched this long.
const PANE_FOCUS_WAIT_MS = 3000;
// Focus inside these is someone else's: the palette, a confirm or any other open dialog.
const HELD_ELSEWHERE = "dialog[open], [role='dialog'], [role='alertdialog'], [aria-modal='true']";

function activePanel(activeTabId: string): HTMLElement | null {
  for (const panel of document.querySelectorAll<HTMLElement>(".st-tab-panels [role='tabpanel']")) {
    if (panel.getAttribute("aria-labelledby") === `st-tab-${activeTabId}`) return panel;
  }
  return null;
}

function paneFocusTarget(panel: HTMLElement | null): HTMLElement | null {
  for (const selector of PANE_FOCUS_TARGETS) {
    const target = panel?.querySelector<HTMLElement>(selector);
    if (target) return target;
  }
  return null;
}

/**
 * After ⌘T, ⌘N, ⌘W, ⌘1–9 or any tab change, focus moves into the active pane so typing reaches the new terminal
 * or chat. Studio chrome (rail, tab strip, sidebar) doesn't keep focus against a tab change; focus inside an
 * open dialog or already inside the pane is left alone. A terminal's input appears after it attaches, so the
 * pane is watched (bounded) until it does.
 */
export function useFocusActivePane(activeTabId: string | null): void {
  useEffect(() => {
    if (!activeTabId || typeof document === "undefined") return;
    let observer: MutationObserver | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const stop = () => {
      observer?.disconnect();
      observer = null;
      if (timer) clearTimeout(timer);
      timer = null;
    };
    const attempt = (): boolean => {
      const panel = activePanel(activeTabId);
      const current = document.activeElement;
      if (current?.closest(HELD_ELSEWHERE) || (panel && current && panel.contains(current) && current !== panel)) return true;
      const target = paneFocusTarget(panel);
      if (!target) return false;
      target.focus({ preventScroll: true });
      return true;
    };
    if (attempt()) return;
    const root = document.querySelector(".st-tab-panels") ?? document.body;
    observer = new MutationObserver(() => { if (attempt()) stop(); });
    observer.observe(root, { childList: true, subtree: true });
    timer = setTimeout(stop, PANE_FOCUS_WAIT_MS);
    return stop;
  }, [activeTabId]);
}

/** Checklist facts come only from what really happened (R38); the store loads before anything is recorded. */
export function useChecklistObservation({ status, connected, tabs, sessions, hydrated }: {
  status: string;
  connected: boolean;
  tabs: readonly Tab[];
  sessions: ReadonlyArray<{ agent?: string; agentVisualStatus?: string }>;
  hydrated: boolean;
}): void {
  useEffect(() => { if (!useFirstRun.getState().hydrated) void useFirstRun.getState().load(); }, []);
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
export function useStudioKeys({ onViewChange, setLayout, openSheet }: {
  onViewChange: (mode: ClientViewMode) => void;
  setLayout: (patch: Partial<StudioLayoutPrefsV1>) => void;
  openSheet: () => void;
}): void {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    {
      const mod = event.metaKey || event.ctrlKey;
      if (event.ctrlKey && event.metaKey && /^Digit[1-3]$/.test(event.code)) {
        event.preventDefault();
        onViewChange((["desktop", "canvas", "studio"] as const)[Number(event.code.slice(5)) - 1]!);
        return;
      }
      if (mod && event.altKey && !event.shiftKey && event.code === "KeyB") {
        event.preventDefault();
        const rp = useStudioShell.getState().layout.rightPanel;
        setLayout({ rightPanel: { ...rp, open: !rp.open } });
        return;
      }
      if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "b") {
        event.preventDefault();
        setLayout({ sidebarCollapsed: !useStudioShell.getState().layout.sidebarCollapsed });
        return;
      }
      if (event.key === "?" && !mod && !isTypingTarget(event.target)) {
        event.preventDefault();
        openSheet();
      }
    }
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
}
