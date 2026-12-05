import { useCallback } from "react";
import { toast } from "sonner";
import { snapOsViewDesktopIcon, type OsViewDesktopBounds } from "@matrix-os/contracts";
import { trackDesktopEvent } from "../../lib/desktop-analytics";
import type { ApiClient } from "../../lib/api";
import { useConnection } from "../../stores/connection";
import { captureRuntimeGeneration, isCurrentRuntimeGeneration } from "../../stores/runtime-generation";
import { useDesktopIcons, type DesktopIconPlacement } from "../../stores/desktop-icons";

/** Dropping an icon on the grid, and tidying all of them with Undo. */
export function useDesktopIconActions({ api, viewport, shown }: {
  api: ApiClient | null;
  viewport: OsViewDesktopBounds;
  /** The icons where they are drawn now; one whose app is missing is not drawn. */
  shown: readonly DesktopIconPlacement[];
}) {
  const move = useDesktopIcons((state) => state.move);
  const tidy = useDesktopIcons((state) => state.tidy);
  const restore = useDesktopIcons((state) => state.restore);

  const moveIcon = useCallback((path: string, x: number, y: number) => {
    if (!api) return;
    // A full desktop has no free slot: the icon stays where it was dropped.
    const slot = snapOsViewDesktopIcon(shown, path, { x, y }, viewport) ?? { x, y };
    const now = shown.find((icon) => icon.path === path);
    if (now && now.x === slot.x && now.y === slot.y) return;
    void move(path, slot.x, slot.y, api);
    trackDesktopEvent({ name: "desktop_icon_moved" });
  }, [api, move, shown, viewport]);

  const tidyIcons = useCallback(async () => {
    if (!api) return;
    // The toast outlives a computer switch; its Undo belongs to this computer's icons only.
    const generation = captureRuntimeGeneration();
    // Every request of this Tidy and its Undo, conflict retries included, stays on this computer:
    // the trusted core cancels them if another computer is selected meanwhile.
    const { authGeneration, runtimeSlot } = useConnection.getState();
    const computer = api.forSession({ authGeneration, runtimeSlot });
    const result = await tidy(computer, viewport, new Set(shown.map((icon) => icon.path)));
    if (!isCurrentRuntimeGeneration(generation)) return;
    if (!result) { toast.error("Could not tidy icons. Try again."); return; }
    toast("Icons tidied", { action: { label: "Undo", onClick: () => {
      if (!isCurrentRuntimeGeneration(generation)) return;
      void restore(result.previous, result.tidied, computer).then((restored) => {
        if (!restored) toast.error("Could not undo. Try again.");
      });
    } } });
  }, [api, restore, shown, tidy, viewport]);

  return { moveIcon, tidyIcons };
}
