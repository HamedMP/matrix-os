"use client";

import { useEffect, useMemo } from "react";
import { useWindowManager } from "@/hooks/useWindowManager";
import { useDesktopMode } from "@/stores/desktop-mode";

export function useWebWindowPresentation() {
  const mode = useDesktopMode((state) => state.mode);
  const fullscreenWindowId = useWindowManager((state) => state.fullscreenWindowId);
  const activeFullscreenId = useWindowManager((state) =>
    mode === "canvas" ? state.canvasFullscreenWindowId : state.fullscreenWindowId,
  );
  const desktopMaximizedWindowIds = useWindowManager((state) => state.desktopMaximizedWindowIds);
  const desktopHiddenWindowIds = useWindowManager((state) => state.desktopHiddenWindowIds);
  const suppressedWindowIds = useMemo(
    () => new Set([...desktopMaximizedWindowIds, ...desktopHiddenWindowIds]),
    [desktopMaximizedWindowIds, desktopHiddenWindowIds],
  );

  useEffect(() => {
    if (!activeFullscreenId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) useWindowManager.getState().exitFullscreen();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeFullscreenId]);

  return {
    fullscreenWindowId,
    desktopMaximizedWindowIds,
    isDesktopWindowHidden: (id: string) => id !== fullscreenWindowId
      && (fullscreenWindowId !== null || suppressedWindowIds.has(id)),
  };
}
