"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { OsViewDesktopBounds } from "@matrix-os/contracts";
import { getGatewayUrl } from "@/lib/gateway";
import { Button } from "@/components/ui/button";
import { useDesktopConfigStore, type DesktopIconPlacement } from "@/stores/desktop-config";
import { ShellNotificationCard } from "../ShellNotificationCard";
import { ShellNotificationPortal } from "../ShellNotificationPortal";

const NOTICE_MS = 8_000;

type Notice =
  | { kind: "tidied"; gatewayUrl: string; previous: DesktopIconPlacement[]; tidied: DesktopIconPlacement[] }
  | { kind: "failed"; message: string };

/** Tidying the desktop's icons, and the notice that offers Undo or says it failed. */
export function useWebDesktopTidy(bounds: OsViewDesktopBounds, shown: readonly DesktopIconPlacement[]): { tidy(): Promise<void>; notice: ReactNode } {
  const tidyDesktopIcons = useDesktopConfigStore((state) => state.tidyDesktopIcons);
  const restoreDesktopIcons = useDesktopConfigStore((state) => state.restoreDesktopIcons);
  const [notice, setNotice] = useState<Notice | null>(null);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const tidy = useCallback(async () => {
    // Undo belongs to this computer's icons only.
    const gatewayUrl = getGatewayUrl();
    const result = await tidyDesktopIcons(bounds, new Set(shown.map((icon) => icon.path)));
    if (getGatewayUrl() !== gatewayUrl) return;
    setNotice(result
      ? { kind: "tidied", gatewayUrl, ...result }
      : { kind: "failed", message: "Could not tidy icons. Try again." });
  }, [bounds, shown, tidyDesktopIcons]);

  const undo = async (from: Extract<Notice, { kind: "tidied" }>) => {
    setNotice(null);
    if (getGatewayUrl() !== from.gatewayUrl) return;
    if (!await restoreDesktopIcons(from.previous, from.tidied)) {
      setNotice({ kind: "failed", message: "Could not undo. Try again." });
    }
  };

  return {
    tidy,
    notice: notice ? (
      <ShellNotificationPortal>
        <ShellNotificationCard role={notice.kind === "failed" ? "alert" : "status"}
          className="flex !w-auto items-center gap-3 rounded-xl border bg-popover px-4 py-2 text-sm text-popover-foreground shadow-lg">
          <span>{notice.kind === "tidied" ? "Icons tidied" : notice.message}</span>
          {notice.kind === "tidied" ? <Button type="button" variant="ghost" size="sm" onClick={() => void undo(notice)}>Undo</Button> : null}
        </ShellNotificationCard>
      </ShellNotificationPortal>
    ) : null,
  };
}
