import { useCallback } from "react";
import { toast } from "sonner";
import { snapOsViewDesktopIcon, type OsViewDesktopBounds } from "@matrix-os/contracts";
import { trackDesktopEvent } from "../../lib/desktop-analytics";
import type { ApiClient } from "../../lib/api";
import { useDesktopIcons, type DesktopIconPlacement } from "../../stores/desktop-icons";

/** Dropping an icon on the grid, and tidying all of them with Undo. */
export function useDesktopIconActions({ api, viewport, shown }: {
  api: ApiClient | null;
  viewport: OsViewDesktopBounds;
  /** The icons where they are drawn now. */
  shown: readonly DesktopIconPlacement[];
}) {
  const move = useDesktopIcons((state) => state.move);
  const tidy = useDesktopIcons((state) => state.tidy);
  const restore = useDesktopIcons((state) => state.restore);

  const moveIcon = useCallback((path: string, x: number, y: number) => {
    if (!api) return;
    // A full desktop has no free slot: the icon stays where it was dropped.
    const slot = snapOsViewDesktopIcon(shown, path, { x, y }, viewport) ?? { x, y };
    void move(path, slot.x, slot.y, api);
    trackDesktopEvent({ name: "desktop_icon_moved" });
  }, [api, move, shown, viewport]);

  const tidyIcons = useCallback(async () => {
    if (!api) return;
    const previous = await tidy(api, viewport);
    if (!previous) { toast.error("Could not tidy icons. Try again."); return; }
    const tidied = useDesktopIcons.getState().icons;
    toast("Icons tidied", { action: { label: "Undo", onClick: () => {
      void restore(previous, tidied, api).then((restored) => {
        if (!restored) toast.error("Could not undo. Try again.");
      });
    } } });
  }, [api, restore, tidy, viewport]);

  return { moveIcon, tidyIcons };
}
