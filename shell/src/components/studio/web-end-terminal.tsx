"use client";

import { create } from "zustand";
import { PaneEndConfirm } from "@matrix-os/ui/studio";
import { closeHerdrSession, loadHerdrSessions } from "@matrix-os/ui/herdr-sessions";
import { isHerdrRefKey, shellHerdrRequest } from "../terminal/herdr-shell-session";
import { getGatewayUrl } from "@/lib/gateway";

const API_TIMEOUT_MS = 10_000;

export interface WebEndTerminalPending {
  terminalRef: string;
  title: string;
  /** What is still running ("claude"), or null for "A program". */
  program: string | null;
  paneId?: string;
  windowId?: string;
  onEnded?: () => void;
}

/** The terminal whose pane asks "End X?" (L10.2 Delete on a running terminal; parity with Electron). */
export const useWebEndTerminalRequest = create<{
  pending: WebEndTerminalPending | null;
  request(pending: WebEndTerminalPending): void;
  clear(): void;
}>()((set) => ({
  pending: null,
  request: (pending) => set({ pending }),
  clear: () => set({ pending: null }),
}));

/** DELETE …/tabs/:tab: ends a current-computer terminal; true once the gateway confirms. */
export async function deleteWebTerminal(terminalRef: string): Promise<boolean> {
  const [workspaceId, tabId] = terminalRef.split(":");
  if (!workspaceId || !tabId) return false;
  try {
    if (isHerdrRefKey(terminalRef)) {
      const inventory = await loadHerdrSessions(shellHerdrRequest);
      const session = inventory.sessions.find((entry) => entry.tabId === tabId);
      if (!session) return false;
      await closeHerdrSession(shellHerdrRequest, session.id);
      return true;
    }
    const response = await fetch(`${getGatewayUrl()}/api/terminal/workspaces/${encodeURIComponent(workspaceId)}/tabs/${encodeURIComponent(tabId)}`, {
      method: "DELETE", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    return response.ok;
  } catch (error: unknown) {
    console.warn("[studio] end terminal failed:", error instanceof Error ? error.name : "UnknownError");
    return false;
  }
}

/** The card in `terminalRef`'s own pane while it is the pending one; End deletes the terminal, Keep leaves it. */
export function WebEndTerminalConfirm({ terminalRef, paneId, windowId, onEnded }: { terminalRef: string; paneId?: string; windowId?: string; onEnded?: () => void }) {
  const pending = useWebEndTerminalRequest((state) => (state.pending?.terminalRef === terminalRef && (!state.pending.windowId || (state.pending.windowId === windowId && state.pending.paneId === paneId)) ? state.pending : null));
  if (!pending) return null;
  const clear = () => {
    const store = useWebEndTerminalRequest.getState();
    if (store.pending === pending) store.clear();
  };
  return (
    <PaneEndConfirm
      title={pending.title}
      program={pending.program}
      onKeep={clear}
      onEnd={async () => {
        const ok = await deleteWebTerminal(terminalRef);
        if (ok) { clear(); pending.onEnded?.(); onEnded?.(); }
        return ok;
      }}
    />
  );
}
