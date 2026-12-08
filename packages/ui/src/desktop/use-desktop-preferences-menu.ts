"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  arrangeDesktopIconsInOrder,
  orderDesktopIconPaths,
  type DesktopIconSize,
  type DesktopSortEntry,
  type DesktopSortKey,
  type OsViewDesktopBounds,
  type OsViewDesktopIcon,
} from "@matrix-os/contracts";
import type { DesktopBackgroundMenuHandlers } from "./desktop-menu-model";
import { DESKTOP_SORT_LABELS } from "./desktop-menu-model";
import type { DesktopExtrasHandle } from "./use-desktop-extras";

export const DESKTOP_UNDO_MS = 5_000;

export interface DesktopUndo {
  id: number;
  message: string;
  /** Absent for a plain notice (no Undo button). */
  undo?: () => void;
}

/**
 * Sort, icon size and icon visibility for the Desktop background menu (D-3, D-4).
 * A sort writes every logical position and the chosen key in one patch; Undo
 * puts the previous positions back for 5 s.
 */
export function useDesktopPreferencesMenu({
  extras,
  entries,
  bounds,
}: {
  extras: DesktopExtrasHandle;
  /** The icons drawn now, with their display name and kind. */
  entries: readonly DesktopSortEntry[];
  bounds: OsViewDesktopBounds;
}): { preferences: DesktopBackgroundMenuHandlers["preferences"]; pendingUndo: DesktopUndo | null; dismissUndo: () => void } {
  const [pendingUndo, setPendingUndo] = useState<DesktopUndo | null>(null);
  const undoSeq = useRef(0);
  const entriesRef = useRef(entries);
  const boundsRef = useRef(bounds);
  entriesRef.current = entries;
  boundsRef.current = bounds;
  const { state, update } = extras;

  useEffect(() => {
    if (!pendingUndo) return;
    const timer = setTimeout(() => setPendingUndo((current) => current?.id === pendingUndo.id ? null : current), DESKTOP_UNDO_MS);
    return () => clearTimeout(timer);
  }, [pendingUndo]);

  const sort = useCallback((key: DesktopSortKey) => {
    if (!state) return;
    const before: OsViewDesktopIcon[] = state.document.desktop.icons.map((icon) => ({ ...icon }));
    const previousSort = state.desktopExtras.preferences.sortBy;
    void update((latest) => {
      const order = orderDesktopIconPaths(entriesRef.current, key, latest.desktopExtras.iconMeta);
      return {
        desktop: { icons: arrangeDesktopIconsInOrder(latest.document.desktop.icons, order, boundsRef.current) },
        desktopExtras: { preferences: { sortBy: key } },
      };
    }).then((saved) => {
      if (!saved) return;
      undoSeq.current += 1;
      const id = undoSeq.current;
      setPendingUndo({
        id,
        message: `Sorted by ${DESKTOP_SORT_LABELS[key].toLowerCase()}`,
        undo: () => {
          setPendingUndo(null);
          void update((latest) => {
            const current = new Set(latest.document.desktop.icons.map((icon) => icon.path));
            const known = new Set(before.map((icon) => icon.path));
            // The saved order and positions come back; icons added since the sort keep their
            // place, and icons removed since stay removed.
            const restored = [
              ...before.filter((icon) => current.has(icon.path)),
              ...latest.document.desktop.icons.filter((icon) => !known.has(icon.path)),
            ];
            return {
              desktop: { icons: restored },
              desktopExtras: { preferences: { sortBy: previousSort } },
            };
          });
        },
      });
    });
  }, [state, update]);

  const setIconSize = useCallback((size: DesktopIconSize) => {
    void update(() => ({ desktopExtras: { preferences: { iconSize: size } } }));
  }, [update]);

  const setShowIcons = useCallback((show: boolean) => {
    void update(() => ({ desktopExtras: { preferences: { showIcons: show } } }));
  }, [update]);

  const preferences = useMemo<DesktopBackgroundMenuHandlers["preferences"]>(() => state ? {
    sortBy: state.desktopExtras.preferences.sortBy,
    iconSize: state.desktopExtras.preferences.iconSize,
    showIcons: state.desktopExtras.preferences.showIcons,
    sort,
    setIconSize,
    setShowIcons,
  } : undefined, [setIconSize, setShowIcons, sort, state]);

  const dismissUndo = useCallback(() => setPendingUndo(null), []);
  return { preferences, pendingUndo, dismissUndo };
}
