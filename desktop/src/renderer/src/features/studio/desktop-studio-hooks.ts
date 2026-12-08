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
const PANE_FOCUS_TARGETS = ["textarea", "[contenteditable='true']", "input:not([type='hidden']):not([type='file'])", "[tabindex='0']:not(button):not(input[type='file'])"];
const PANE_FOCUS_WAIT_MS = 10_000;

function activePanel(activeTabId: string): HTMLElement | null {
  for (const panel of document.querySelectorAll<HTMLElement>(".st-tab-panels [role='tabpanel']")) {
    if (panel.getAttribute("aria-labelledby") === `st-tab-${activeTabId}`) return panel;
  }
  return null;
}

/**
 * After ⌘T, ⌘W, ⌘1–9 or any tab change, focus moves into the active pane when nothing else holds it (focus on
 * <body>, Studio navigation, or a pane that just hid), so typing reaches the new terminal or chat. Observe
 * delayed content and terminal reparenting: both can happen after the first frame. Text entry elsewhere keeps focus.
 */
export function useFocusActivePane(activeTabId: string | null, focusRequest = 0): void {
  const previousRequest = useRef(focusRequest);
  useEffect(() => {
    const requested = previousRequest.current !== focusRequest;
    previousRequest.current = focusRequest;
    if (!activeTabId || typeof document === "undefined") return;
    const panel = activePanel(activeTabId);
    if (!panel) return;
    let handle = 0;
    let focused: HTMLElement | null = null;
    const attempt = (explicit = false) => {
      const current = document.activeElement;
      if (current?.closest("dialog[open], [role='dialog']")) return;
      const navigation = !focused && current?.closest(".st-rail-btn, .st-tab-main, .st-tab-close, .st-row[role='option'], .st-titlebar button, .st-empty-with-checklist button");
      const idle = explicit || !current || current === document.body || current.closest("[role='tabpanel'][hidden]") !== null || navigation;
      if (!idle) return;
      for (const selector of PANE_FOCUS_TARGETS) {
        for (const target of panel.querySelectorAll<HTMLElement>(selector)) {
          if (target.closest("[hidden], [aria-hidden='true'], .sr-only") || target.matches(":disabled")) continue;
          target.focus({ preventScroll: true });
          if (document.activeElement === target) { focused = target; return; }
        }
      }
    };
    const observer = new MutationObserver(() => attempt());
    observer.observe(panel, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled", "hidden", "aria-hidden"] });
    // A terminal can move its textarea into its presentation stage after attachment. The browser blurs
    // reparented inputs; restore on the next frame only if no other control has claimed the keyboard.
    const onBlur = (event: FocusEvent) => {
      if (event.target !== focused) return;
      cancelAnimationFrame(handle);
      handle = requestAnimationFrame(() => attempt());
    };
    panel.addEventListener("focusout", onBlur);
    const timeout = setTimeout(() => observer.disconnect(), PANE_FOCUS_WAIT_MS);
    attempt(requested);
    return () => {
      cancelAnimationFrame(handle);
      clearTimeout(timeout);
      observer.disconnect();
      panel.removeEventListener("focusout", onBlur);
    };
  }, [activeTabId, focusRequest]);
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
