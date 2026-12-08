"use client";

import { useEffect } from "react";
import { useWindowManager } from "@/hooks/useWindowManager";
import { createOsViewLayoutMemory, transitionOsViewLayout } from "@/lib/os-view-layout-memory";
import type { DesktopMode } from "@/stores/desktop-mode";

/**
 * Geometry belongs to the presentation namespace: switching OS views keeps canonical windows and sessions
 * alive while restoring each view's last in-memory geometry. The memory lives at module scope, above the
 * view switch, because Studio replaces (unmounts) Desktop; `heldMode` records which view the windows'
 * current geometry belongs to, so a remount applies only real transitions. Bounded: two geometry lists
 * sized by the open windows.
 */
let memory = createOsViewLayoutMemory();
let heldMode: DesktopMode | null = null;

export function resetOsViewLayoutTransitionForTests(): void {
  memory = createOsViewLayoutMemory();
  heldMode = null;
}

export function useOsViewLayoutTransition(desktopMode: DesktopMode, previousMode: DesktopMode | null, reconcileToViewport: () => void): void {
  useEffect(() => {
    if (heldMode === null) heldMode = previousMode && previousMode !== desktopMode ? previousMode : desktopMode;
    if (heldMode === desktopMode) return;
    const transition = transitionOsViewLayout(
      memory,
      heldMode,
      desktopMode,
      useWindowManager.getState().windows,
      { width: window.innerWidth, height: window.innerHeight },
    );
    memory = transition.memory;
    heldMode = desktopMode;
    useWindowManager.setState({ windows: transition.windows });
    if (desktopMode === "desktop") reconcileToViewport();
  }, [desktopMode, previousMode, reconcileToViewport]);
}
