"use client";

import { create } from "zustand";
import { toast } from "sonner";
import { matchingTerminalSidebarFacts } from "@matrix-os/ui/terminal-agents";
import { resolveTerminalAgentStatus } from "@matrix-os/contracts/terminal-agent-status";
import { PaneEndConfirm } from "@matrix-os/ui/studio";
import { parseTerminalRefKey } from "@/components/terminal/terminal-session-id";
import { getGatewayUrl } from "@/lib/gateway";
import type { HostedWebTerminalBinding } from "@/lib/web-terminal-binding";
import { useTerminalAgentEvents } from "@/stores/terminal-agent-events";
import { webTerminalEventsMatch } from "./use-web-terminal-events";

export interface WebTerminalCloseTarget {
  terminalRef: string;
  incarnation?: string;
  title: string;
  paneId?: string;
  windowId?: string;
}

interface WebEndTerminalPending extends WebTerminalCloseTarget {
  program: string;
  generation: number;
  end(): Promise<boolean>;
}

export const useWebEndTerminalRequest = create<{
  pending: WebEndTerminalPending | null;
  request(pending: WebEndTerminalPending): void;
  clear(): void;
}>()((set) => ({
  pending: null,
  request: (pending) => set({ pending }),
  clear: () => set({ pending: null }),
}));

export async function requestWebTerminalClose(
  binding: HostedWebTerminalBinding | null,
  target: WebTerminalCloseTarget,
  onEnded: () => void,
  revealPane?: () => void,
): Promise<void> {
  const ref = parseTerminalRefKey(target.terminalRef);
  const incarnation = target.incarnation;
  if (!binding || !ref || !incarnation || !/^ti_[a-f0-9]{32}$/.test(incarnation)) {
    toast.error("Couldn't verify this terminal. Refresh and try again.");
    return;
  }
  const exact = { ...ref, incarnation };
  const foregroundNow = () => {
    const state = useTerminalAgentEvents.getState();
    return webTerminalEventsMatch(binding, state) ? matchingTerminalSidebarFacts(state, exact)?.foreground : undefined;
  };
  const foreground = foregroundNow();
  if (!foreground?.name) {
    toast.error("Couldn't verify what's running in this terminal. Try again when it's connected.");
    return;
  }

  const end = async () => {
    const current = foregroundNow();
    if (!current || current.name !== foreground.name || current.agent !== foreground.agent) return false;
    try {
      const path = `/api/terminal/workspaces/${ref.workspaceId}/tabs/${ref.tabId}/end?expectedIncarnation=${incarnation}`;
      const response = await binding.request(path, { method: "DELETE", timeoutMs: 10_000 });
      if (response.status !== 204) return false;
      if (!binding.signal.aborted && getGatewayUrl() === binding.documentGatewayUrl) onEnded();
      return true;
    } catch (error) {
      console.warn("[studio] close terminal failed:", error instanceof Error ? error.name : "UnknownError");
      return false;
    }
  };

  const program = resolveTerminalAgentStatus({ foreground }, { nowMs: Date.now() }).program;
  if (program) {
    useWebEndTerminalRequest.getState().request({ ...target, program: program.name, generation: binding.generation, end });
    revealPane?.();
  } else if (!(await end())) {
    toast.error("Couldn't close the terminal. Refresh and try again.");
  }
}

/** Confirm the close in the exact pane that requested it, or in the pane revealed by a sidebar action. */
export function WebEndTerminalConfirm({ terminalRef, paneId, windowId }: { terminalRef: string; paneId?: string; windowId?: string }) {
  const pending = useWebEndTerminalRequest((state) => (state.pending?.terminalRef === terminalRef && (!state.pending.windowId || (state.pending.windowId === windowId && state.pending.paneId === paneId)) ? state.pending : null));
  if (!pending) return null;
  const clear = () => {
    const store = useWebEndTerminalRequest.getState();
    if (store.pending === pending) store.clear();
  };
  return <PaneEndConfirm title={pending.title} program={pending.program} onKeep={clear} onEnd={async () => {
    const ok = await pending.end();
    if (ok) clear();
    return ok;
  }} />;
}
