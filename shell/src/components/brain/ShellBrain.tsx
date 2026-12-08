"use client";

import { useMemo } from "react";
import { BrainSurface, useBrainCaptureRequest } from "@matrix-os/ui/brain";
import { useWindowManager } from "@/hooks/useWindowManager";
import { createShellBrainClient } from "./shell-brain-client";

/** App search results open their app as a window, like the launcher does. */
function openApp(slug: string, title: string): void {
  useWindowManager.getState().openWindow(title, `apps/${slug}/index.html`, 0);
}

/** `__brain__` in Web Desktop and Web Canvas. */
export default function ShellBrain() {
  const client = useMemo(() => createShellBrainClient(), []);
  const captureKey = useBrainCaptureRequest();
  return <BrainSurface client={client} computerName="this computer" onOpenApp={openApp} openCaptureKey={captureKey} />;
}
