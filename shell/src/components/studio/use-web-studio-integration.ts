"use client";

import { useCallback, useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { appsQueryOptions } from "@/api/apps";
import { useWindowManager } from "@/hooks/useWindowManager";
import { useCommandStore } from "@/stores/commands";
import { normalizeBuiltInAppPath } from "@/lib/builtin-apps";
import { webShellIconUrlForApp } from "@/lib/web-desktop-app-launch";
import { enqueueTerminalLaunch, type TerminalLaunchAction } from "@/lib/terminal-launch";
import { enqueueExistingProviderTerminal } from "@/lib/provider-terminal-session";
import { OPEN_PROVIDER_SETTINGS_EVENT, OPEN_PROVIDER_TERMINAL_EVENT, providerTerminalSessionFromEvent } from "@/lib/canonical-provider-setup";
import { useOpenTerminalSession } from "@/components/terminal/useOpenTerminalSession";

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
  openSetupTerminal(action: TerminalLaunchAction): void;
  openExistingProviderTerminal(sessionId: string): void;
}

/**
 * The shell-wide wiring Desktop owns and Studio needs too (Greptile #4105): provider-settings and
 * provider-terminal events from Chat, terminal-open events from notifications, the setup Terminal
 * handoff, and app entries in the command palette.
 */
export function useWebStudioIntegration({ openSettings, openApp }: { openSettings: () => void; openApp: (name: string, path: string) => void }): WebStudioIntegration {
  useOpenTerminalSession(0);
  const openSetupTerminal = useCallback((action: TerminalLaunchAction) => {
    focusTerminalForHandoff((targetId) => enqueueTerminalLaunch(action, targetId));
  }, []);
  const openExistingProviderTerminal = useCallback((sessionId: string) => {
    focusTerminalForHandoff((targetId) => { if (targetId) enqueueExistingProviderTerminal(sessionId, targetId); });
  }, []);

  useEffect(() => {
    const onSettings = () => openSettings();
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

  const { data = [] } = useQuery(appsQueryOptions());
  const apps = useMemo(() => data.map((app) => {
    const path = normalizeBuiltInAppPath(app.path.replace(/^\/files\//, ""));
    return { name: app.name, path, iconUrl: webShellIconUrlForApp({ ...app, path }) };
  }), [data]);
  const register = useCommandStore((s) => s.register);
  const unregister = useCommandStore((s) => s.unregister);
  useEffect(() => {
    const commands = apps.map((app) => ({
      id: `app:${app.path}`, label: app.name, group: "Apps" as const, icon: app.iconUrl, keywords: [app.path], execute: () => openApp(app.name, app.path),
    }));
    if (commands.length > 0) register(commands);
    return () => unregister(apps.map((a) => `app:${a.path}`));
  }, [apps, openApp, register, unregister]);

  return { openSetupTerminal, openExistingProviderTerminal };
}
