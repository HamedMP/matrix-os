import { isCanonicalShellSessionId } from "@/components/terminal/terminal-session-id";
import { openTerminalSession } from "./terminal-session-open";

const HANDOFF_PARAM = "openTerminal";
// Inventory runtime slots ("primary", "preview-1").
const RUNTIME_SLOT = /^[a-z0-9][a-z0-9_-]{0,79}$/;
// The platform's session routing for a computer: /vm/<handle>, optionally ?runtime=<slot>.
const GATEWAY_PATH = /^\/vm\/[a-z0-9][a-z0-9-]{0,62}(\?runtime=[a-z0-9][a-z0-9_-]{0,79})?$/;
// The current-computer placeholders some adapters still send.
const CURRENT = new Set(["this", "current"]);

export interface WebAgentTerminalDeps {
  computers: { get(slot: string): Promise<{ gatewayPath: string }> };
  navigate: (url: string) => void;
  /** This document's runtime slot. */
  currentSlot: string;
  onError?: () => void;
}

/**
 * Opens an Agents row's terminal on the row's computer (D63, Web). This computer: the existing open event.
 * Another computer: its authorized gateway path (from the inventory, never built here) with a terminal handoff
 * that the destination consumes once. It never dispatches another computer's ids on this document.
 */
export async function openWebAgentTerminal(target: { workspaceId: string; tabId: string }, computerId: string | undefined, deps: WebAgentTerminalDeps): Promise<void> {
  const sessionId = `${target.workspaceId}:${target.tabId}`;
  if (!computerId || CURRENT.has(computerId) || computerId === deps.currentSlot) {
    openTerminalSession(sessionId);
    return;
  }
  if (!RUNTIME_SLOT.test(computerId) || !isCanonicalShellSessionId(sessionId)) {
    deps.onError?.();
    return;
  }
  let gatewayPath: string;
  try {
    ({ gatewayPath } = await deps.computers.get(computerId));
  } catch (error: unknown) {
    console.warn("[agents] computer lookup failed:", error instanceof Error ? error.name : "UnknownError");
    deps.onError?.();
    return;
  }
  if (!GATEWAY_PATH.test(gatewayPath)) {
    deps.onError?.();
    return;
  }
  deps.navigate(`${gatewayPath}${gatewayPath.includes("?") ? "&" : "?"}${HANDOFF_PARAM}=${encodeURIComponent(sessionId)}`);
}

/** On arrival: open a valid terminal handoff once and remove it from the URL (an invalid one is only removed). */
export function consumeAgentTerminalHandoff(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  const sessionId = url.searchParams.get(HANDOFF_PARAM);
  if (sessionId === null) return;
  url.searchParams.delete(HANDOFF_PARAM);
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  if (isCanonicalShellSessionId(sessionId)) openTerminalSession(sessionId);
}
