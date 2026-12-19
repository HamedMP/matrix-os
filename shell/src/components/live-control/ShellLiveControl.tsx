"use client";

import { useState } from "react";
import { LiveControl, createDomScreen, createLiveControlMic, type LiveControlPorts } from "@matrix-os/ui/live-control";
import { loadShellLiveControlCapabilities } from "@/lib/live-control";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { buildAuthenticatedWebSocketUrl } from "@/lib/websocket-auth";
import { useLiveControlToggle } from "@/stores/live-control";
import { liveControlApps, openLiveControlApp, type LiveControlApp } from "./live-control-apps";

export interface ShellLiveControlProps {
  /** Every app the desktop lists, built-in ones included. */
  apps: readonly LiveControlApp[];
  openApp(path: string, name?: string): void;
  openSettings(section?: string): void;
  /** Brings the Matrix Browser into view, since a session starts on its page. */
  showBrowser(): void;
}


/**
 * Live Control on Web Desktop and Web Canvas. This host supplies the gateway
 * connection, the microphone, app opening and this page as the Matrix desktop
 * a session can operate; the bar itself is the shared one Electron Desktop
 * also mounts.
 */
export function ShellLiveControl({ apps, openApp, openSettings, showBrowser }: ShellLiveControlProps) {
  const [featureFlags] = useState(() => getShellFeatureFlagSource());
  const [mic] = useState(() => createLiveControlMic({ workletUrl: "/audio-worklet-processor.js" }));
  const [desktop] = useState(() => (typeof document === "undefined" ? undefined : createDomScreen({ document, windowSelector: "[data-window-id]" })));
  const seq = useLiveControlToggle((state) => state.seq);
  const voice = useLiveControlToggle((state) => state.voice);

  const ports: LiveControlPorts = {
    openSocket: async () => new WebSocket(await buildAuthenticatedWebSocketUrl("/ws/live-control", undefined, { requireToken: true })),
    mic,
    runShellAction: (_kind, target) => {
      if (/^(?:the\s+)?(?:matrix\s+)?browser$/i.test(target.trim())) { showBrowser(); return true; }
      return openLiveControlApp(apps, target, { openApp, openSettings });
    },
    onSessionStart: showBrowser,
    desktop,
    appNames: () => liveControlApps(apps).map((app) => app.name),
  };
  return <LiveControl ports={ports} loadCapabilities={loadShellLiveControlCapabilities} featureFlags={featureFlags}
    zIndex={SHELL_Z_INDEX.liveControl} toggle={{ seq, voice }} />;
}
