import { useEffect, useEffectEvent, useRef } from "react";

const TARGETS = ["textarea", "[contenteditable='true']", "input:not([type='hidden']):not([type='file'])", "[tabindex='0']:not(button):not(input[type='file'])"];
const WAIT_MS = 10_000;
type PanelTarget = HTMLElement | null | (() => HTMLElement | null);

/** Resolve after React commits, including a newly mounted panel; no host CSS classes are required. */
export function studioTabPanel(activeTabId: string | null): HTMLElement | null {
  if (!activeTabId || typeof document === "undefined") return null;
  return [...document.querySelectorAll<HTMLElement>("[role='tabpanel']")]
    .find((panel) => panel.getAttribute("aria-labelledby") === `st-tab-${activeTabId}`) ?? null;
}

/** Common host adapter. Panel selection uses the same labelled-tab relationship as the tab primitives. */
export function useFocusActivePane(activeTabId: string | null, focusRequest = 0): void {
  useStudioPaneFocus(() => studioTabPanel(activeTabId), activeTabId, focusRequest);
}

/**
 * Hand keyboard focus to a pane until the user chooses otherwise. A getter resolves a new DOM panel
 * after commit. The activation key, rather than a fresh getter identity, starts a new focus lease.
 * The activating navigation control can hand focus to its pane. Later user intent cancels the lease;
 * only an explicit focus request can override another live input.
 */
export function useStudioPaneFocus(panel: PanelTarget, activationKey: string | null, focusRequest = 0): void {
  const resolvePanel = useEffectEvent(() => typeof panel === "function" ? panel() : panel);
  const previousRequest = useRef(focusRequest);
  const ownFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const requested = previousRequest.current !== focusRequest;
    previousRequest.current = focusRequest;
    const targetPanel = resolvePanel();
    if (!targetPanel) return;
    return focusPane(targetPanel, requested, ownFocus.current, (target) => { ownFocus.current = target; });
  }, [activationKey, focusRequest]);
}

function focusPane(panel: HTMLElement, requested: boolean, previousFocus: HTMLElement | null, remember: (target: HTMLElement) => void): () => void {
  const doc = panel.ownerDocument;
  const activationControl = doc.activeElement?.closest("[data-studio-nav]") ? doc.activeElement : null;
  let stopped = false;
  let movingFocus = false;
  // StrictMode restarts effects after our initial focus move; retain ownership only of that exact input.
  let focused = previousFocus && panel.contains(previousFocus) && doc.activeElement === previousFocus ? previousFocus : null;
  let frame = 0;
  let timeout: ReturnType<typeof setTimeout>;

  function stop() {
    if (stopped) return;
    stopped = true;
    observer.disconnect();
    clearTimeout(timeout);
    cancelAnimationFrame(frame);
    doc.removeEventListener("keydown", stop, true);
    doc.removeEventListener("pointerdown", stop, true);
    doc.removeEventListener("focusin", onFocus, true);
    doc.defaultView?.removeEventListener("blur", stop);
    panel.removeEventListener("focusout", onBlur);
  }

  function onFocus() {
    if (!movingFocus) stop();
  }

  function attempt() {
    if (stopped) return;
    const current = doc.activeElement;
    if (!panel.isConnected || panel.closest("[hidden], [aria-hidden='true'], [inert]")
      || current?.closest("dialog[open], [role='dialog']")
      || doc.querySelector("dialog[open], [role='dialog'][aria-modal='true']")) { stop(); return; }
    if (focused && current === focused) return;
    const idle = !current || current === doc.body || current.closest("[role='tabpanel'][hidden]") !== null
      || (!focused && current === activationControl);
    if (!(requested && !focused) && !idle) { stop(); return; }
    const focusScope = panel.querySelector<HTMLElement>('[data-pane][data-focused="true"]') ?? panel;
    for (const selector of TARGETS) {
      for (const target of focusScope.querySelectorAll<HTMLElement>(selector)) {
        if (target.closest("[hidden], [aria-hidden='true'], [inert], .sr-only") || target.matches(":disabled")) continue;
        const style = doc.defaultView?.getComputedStyle(target);
        if (style?.display === "none" || style?.visibility === "hidden" || style?.visibility === "collapse") continue;
        movingFocus = true;
        try { target.focus({ preventScroll: true }); }
        finally { movingFocus = false; }
        if (doc.activeElement === target) { focused = target; remember(target); return; }
        // A consumer redirected focus during focus(); respect that choice too.
        if (doc.activeElement !== current) { stop(); return; }
      }
    }
  }

  function onBlur(event: FocusEvent) {
    if (event.target !== focused || stopped) return;
    // DOM reparenting can blur xterm without a user focusin. Restore only while this lease is live.
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(attempt);
  }

  const observer = new MutationObserver(attempt);
  observer.observe(panel, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled", "hidden", "aria-hidden", "inert", "style", "data-focused"] });
  // Capture runs before host activation handlers. A listener installed by that activation therefore
  // cannot see the event which created it, even when React commits before the event finishes bubbling.
  doc.addEventListener("keydown", stop, true);
  doc.addEventListener("pointerdown", stop, true);
  doc.addEventListener("focusin", onFocus, true);
  doc.defaultView?.addEventListener("blur", stop);
  panel.addEventListener("focusout", onBlur);
  timeout = setTimeout(stop, WAIT_MS);
  attempt();
  return stop;
}
