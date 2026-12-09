"use client";

import { useCallback, useEffect } from "react";
import { toast } from "sonner";
import { useWindowManager } from "@/hooks/useWindowManager";
import { useCommandStore } from "@/stores/commands";
import { enqueueTerminalLaunch, type TerminalLaunchAction } from "@/lib/terminal-launch";
import { enqueueExistingProviderTerminal } from "@/lib/provider-terminal-session";
import { gatewayIsThisComputer } from "@/lib/terminal-computer";
import { OPEN_PROVIDER_SETTINGS_EVENT, OPEN_PROVIDER_TERMINAL_EVENT, providerTerminalSessionFromEvent } from "@/lib/canonical-provider-setup";
import { useOpenTerminalSession } from "@/components/terminal/useOpenTerminalSession";
import { openWebStudioApp, useWebStudioApps } from "./use-web-studio-apps";

function setupTerminal() {
  return useWindowManager.getState().windows.find((w) => w.path === "__terminal__" && w.terminalPersistence === "ephemeral" && !w.sharedTerminalScopeId);
}

/** Opens or focuses the setup Terminal, then hands its window id to `handoff` (as Desktop does). */
function focusTerminalForHandoff(handoff: (targetId: string | undefined) => void): void {
  const existing = setupTerminal();
  if (existing) useWindowManager.getState().restoreAndFocusWindow(existing.id);
  else useWindowManager.getState().openWindow("Terminal", "__terminal__", 0, { terminalPersistence: "ephemeral" });
  requestAnimationFrame(() => handoff(setupTerminal()?.id));
}

export interface WebStudioIntegration {
  openSetupTerminal(action: TerminalLaunchAction, target?: TerminalComputerTarget): void;
  openExistingProviderTerminal(sessionId: string, target?: TerminalComputerTarget): void;
}

/** The computer a terminal was created on (`/vm/<handle>[?runtime=<slot>]`); omitted means this document. */
export interface TerminalComputerTarget { gateway: string }

/**
 * requests/ws15-web-terminal-computer-handoff.md: the terminal queue reads the document's gateway when it drains,
 * so a terminal from another computer would be looked up here and dropped as missing. Until WS-1's queue keeps
 * the gateway per entry, refuse it with a message instead.
 */
function onThisComputer(target: TerminalComputerTarget | undefined): boolean {
  if (!target || gatewayIsThisComputer(target.gateway)) return true;
  console.warn("[studio] terminal handoff for another computer was not queued");
  toast.error("That terminal is on another computer.");
  return false;
}

/**
 * The shell-wide wiring Desktop owns and Studio needs too (Greptile #4105): provider-settings and
 * provider-terminal events from Chat, terminal-open events from notifications, the setup Terminal
 * handoff, and app entries in the command palette.
 */
export function useWebStudioIntegration({ openSettings, openApp }: { openSettings: (section?: "integrations" | "agents-providers") => void; openApp: (name: string, path: string) => void }): WebStudioIntegration {
  useOpenTerminalSession(0);
  const openSetupTerminal = useCallback((action: TerminalLaunchAction, target?: TerminalComputerTarget) => {
    if (!onThisComputer(target)) return;
    focusTerminalForHandoff((targetId) => enqueueTerminalLaunch(action, targetId));
  }, []);
  const openExistingProviderTerminal = useCallback((sessionId: string, target?: TerminalComputerTarget) => {
    if (!onThisComputer(target)) return;
    focusTerminalForHandoff((targetId) => { if (targetId) enqueueExistingProviderTerminal(sessionId, targetId); });
  }, []);

  useEffect(() => {
    // Agents & providers by name, so inactive billing does not turn it into Billing (own-account and free routes).
    const onSettings = () => openSettings("agents-providers");
    const onTerminal = (event: Event) => {
      const sessionId = providerTerminalSessionFromEvent(event);
      if (sessionId) openExistingProviderTerminal(sessionId);
    };
    window.addEventListener(OPEN_PROVIDER_SETTINGS_EVENT, onSettings);
    window.addEventListener(OPEN_PROVIDER_TERMINAL_EVENT, onTerminal);
    return () => {
      window.removeEventListener(OPEN_PROVIDER_SETTINGS_EVENT, onSettings);
      window.removeEventListener(OPEN_PROVIDER_TERMINAL_EVENT, onTerminal);
    };
  }, [openSettings, openExistingProviderTerminal]);

  const apps = useWebStudioApps();
  const register = useCommandStore((s) => s.register);
  const unregister = useCommandStore((s) => s.unregister);
  useEffect(() => {
    const commands = apps.map((app) => ({
      id: `app:${app.path}`, label: app.name, group: "Apps" as const, icon: app.iconUrl, keywords: [app.path], execute: () => openWebStudioApp(app.path, app.name, { openSettings, open: openApp }),
    }));
    if (commands.length > 0) register(commands);
    return () => unregister(apps.map((a) => `app:${a.path}`));
  }, [apps, openApp, openSettings, register, unregister]);

  return { openSetupTerminal, openExistingProviderTerminal };
}
