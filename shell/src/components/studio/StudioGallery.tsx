"use client";

import { StudioGallery, useStudioRootAttributes } from "@matrix-os/ui/studio";
import { useShellStudioFlags } from "./use-shell-studio-flags";
import { ShellNotificationPortal } from "../ShellNotificationPortal";
import { ShellNotificationStack } from "../ShellNotificationStack";

/** Web host for the Figma comparison gallery; renders nothing unless both Studio flags are on. */
export function WebStudioGallery() {
  const flags = useShellStudioFlags();
  const enabled = flags.shell === true;
  useStudioRootAttributes(enabled);
  if (flags.shell === null) return null;
  if (!enabled) return <p style={{ padding: 24 }}>Studio is not enabled for this account.</p>;
  return <div style={{ position: "fixed", inset: 0 }}><StudioGallery NotificationHost={ShellNotificationPortal} /><ShellNotificationStack placement="studio" /></div>;
}
