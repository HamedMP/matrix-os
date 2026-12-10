"use client";

import { useEffect } from "react";
import type { AppWindow } from "@/hooks/useWindowManager";
import { useTerminalAgentEvents } from "@/stores/terminal-agent-events";
import { useWebFirstRun } from "@/stores/studio/web-first-run";

/**
 * Records Web Studio's setup-checklist facts from what really happened (R38), like Electron's
 * `useChecklistObservation`: Web is always signed in to the Matrix computer it is served from, the
 * computer is connected, a terminal window opened, an agent ran in a terminal. Projects tick on Electron.
 */
export function useWebChecklistObservation(connected: boolean, windows: readonly AppWindow[]): void {
  const agentTabs = useTerminalAgentEvents((s) => s.tabs);
  useEffect(() => {
    const observe = useWebFirstRun.getState().observe;
    observe("signed-in");
    if (connected) observe("computer-connected");
    if (windows.some((w) => w.path.startsWith("__terminal__"))) observe("terminal-opened");
    if (Object.values(agentTabs).some((tab) => tab.state === "live" && tab.agentStatus)) observe("agent-started");
  }, [connected, windows, agentTabs]);
}
