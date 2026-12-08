"use client";

import type { ReactElement } from "react";
import type { DesktopSortEntry, OsViewDesktopBounds } from "@matrix-os/contracts";
import { buildDesktopBackgroundMenuItems, type DesktopBackgroundMenuHandlers } from "./desktop-menu-model";
import { DesktopContextMenu } from "./DesktopContextMenu";
import { DesktopUndoToast } from "./DesktopDialogs";
import type { DesktopExtrasHandle } from "./use-desktop-extras";
import { useDesktopPreferencesMenu } from "./use-desktop-preferences-menu";

/**
 * The Desktop background menu (D-3) for Web Desktop and Electron Desktop. Sort,
 * icon size and icon visibility appear only when the owner's Desktop preferences
 * loaded (the `studio_v2_ws9` gate answered); otherwise the menu keeps the items
 * the host passes in.
 */
export function DesktopBackgroundContextMenu({
  extras,
  entries,
  bounds,
  handlers,
  children,
  zIndex,
  onOpenChange,
}: {
  extras: DesktopExtrasHandle;
  entries: readonly DesktopSortEntry[];
  bounds: OsViewDesktopBounds;
  handlers: Omit<DesktopBackgroundMenuHandlers, "preferences">;
  children: ReactElement;
  zIndex?: number;
  onOpenChange?: (open: boolean) => void;
}) {
  const { preferences, pendingUndo, dismissUndo } = useDesktopPreferencesMenu({ extras, entries, bounds });
  const items = buildDesktopBackgroundMenuItems({ ...handlers, preferences });
  return (
    <>
      <DesktopContextMenu items={items} zIndex={zIndex} label="Desktop" onOpenChange={onOpenChange}>{children}</DesktopContextMenu>
      <DesktopUndoToast pending={pendingUndo} onDismiss={dismissUndo} zIndex={zIndex} />
    </>
  );
}
