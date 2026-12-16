"use client";

import { useState } from "react";
import { LiveControl, createLiveControlMic, type LiveControlPorts } from "@matrix-os/ui/live-control";
import { loadShellLiveControlCapabilities } from "@/lib/live-control";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { buildAuthenticatedWebSocketUrl } from "@/lib/websocket-auth";
import { useLiveControlToggle } from "@/stores/live-control";

export interface ShellLiveControlProps {
  /** Opens an installed app by a spoken or typed name; false when nothing matches. */
  openAppByName(name: string): { success: boolean };
  /** Brings the Matrix Browser into view, since that is the screen Live Control drives. */
  showBrowser(): void;
}


/**
 * Live Control on Web Desktop and Web Canvas. This host only supplies the
 * gateway connection, the microphone and app opening; the bar itself is the
 * shared one Electron Desktop also mounts.
 */
export function ShellLiveControl({ openAppByName, showBrowser }: ShellLiveControlProps) {
  const [featureFlags] = useState(() => getShellFeatureFlagSource());
  const [mic] = useState(() => createLiveControlMic({ workletUrl: "/audio-worklet-processor.js" }));
  const seq = useLiveControlToggle((state) => state.seq);
  const voice = useLiveControlToggle((state) => state.voice);

  const ports: LiveControlPorts = {
    openSocket: async () => new WebSocket(await buildAuthenticatedWebSocketUrl("/ws/live-control", undefined, { requireToken: true })),
    mic,
    runShellAction: (_kind, target) => openAppByName(target).success,
    onSessionStart: showBrowser,
  };
  return <LiveControl ports={ports} loadCapabilities={loadShellLiveControlCapabilities} featureFlags={featureFlags}
    zIndex={SHELL_Z_INDEX.liveControl} toggle={{ seq, voice }} />;
}
