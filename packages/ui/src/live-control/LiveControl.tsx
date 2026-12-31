import type { ComponentType, ReactNode } from "react";
import type { FeatureFlagSource } from "../feature-flags.js";
import { useLiveControlAvailable } from "./use-availability.js";
import { LiveControlBar } from "./LiveControlBar.js";
import { useLiveControl, type LiveControlPorts } from "./use-live-control.js";

export interface LiveControlProps {
  ports: LiveControlPorts;
  /** Reads `GET /api/live-control/capabilities` the host's way. */
  loadCapabilities(signal: AbortSignal): Promise<unknown>;
  featureFlags?: FeatureFlagSource;
  zIndex: number;
  shortcutHint?: string;
  toggle?: { seq: number; voice: boolean };
  /** Rendered only while the bar is open, for hosts that must make room for it. */
  whileOpen?: ComponentType;
  /** Shown beside the launcher, for a host that lets the owner choose what to drive. */
  launcherExtra?: ReactNode;
}

/**
 * Live Control for a host. It renders nothing until the flag is on and the
 * owner's computer reports the feature ready, so a client never shows a bar
 * that cannot work.
 */
export function LiveControl({ ports, loadCapabilities, featureFlags, zIndex, shortcutHint, toggle, whileOpen, launcherExtra }: LiveControlProps) {
  const available = useLiveControlAvailable(loadCapabilities, featureFlags);
  if (!available) return null;
  return <LiveControlSession ports={ports} zIndex={zIndex} shortcutHint={shortcutHint} toggle={toggle} whileOpen={whileOpen} launcherExtra={launcherExtra} />;
}

function LiveControlSession({ ports, zIndex, shortcutHint, toggle, whileOpen: WhileOpen, launcherExtra }: Pick<LiveControlProps, "ports" | "zIndex" | "shortcutHint" | "toggle" | "whileOpen" | "launcherExtra">) {
  const controller = useLiveControl(ports);
  return (
    <>
      {WhileOpen && controller.state.status !== "off" ? <WhileOpen /> : null}
      <LiveControlBar controller={controller} zIndex={zIndex} shortcutHint={shortcutHint} toggle={toggle} launcherExtra={launcherExtra} screenLabel={controller.screenLabel} />
    </>
  );
}
