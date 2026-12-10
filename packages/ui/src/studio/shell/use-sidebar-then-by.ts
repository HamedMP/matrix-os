import { useCallback, useState } from "react";
import { normalizeSidebarThenBy, type SidebarThenBy } from "../model/sidebar-config.js";

/**
 * The sidebar's Then by for a host (Figma 97.2: Status · Folder · Nothing). The `sidebar` ui-config contract allows
 * "status" | "none" today, so "folder" is kept for this session only (never patched: the contract would refuse it) until
 * herdr-parity adds the value; choosing Status or Nothing patches the config as before. An unknown persisted value
 * reads as Status.
 */
export function useSidebarThenBy(persisted: unknown, patch: (patch: { thenBy: SidebarThenBy }) => void): [SidebarThenBy, (value: SidebarThenBy) => void] {
  const [local, setLocal] = useState<SidebarThenBy | null>(null);
  const change = useCallback((value: SidebarThenBy) => {
    if (value === "folder") { setLocal("folder"); return; }
    setLocal(null);
    patch({ thenBy: value });
  }, [patch]);
  return [local ?? normalizeSidebarThenBy(persisted), change];
}
