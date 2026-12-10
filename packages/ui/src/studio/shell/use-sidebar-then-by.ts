import { useCallback } from "react";
import { normalizeSidebarThenBy, type SidebarThenBy } from "../model/sidebar-config.js";

/**
 * The sidebar's Then by for a host (Figma 97.2 `3617:2`: Status · Folder · Nothing). Every choice patches the owner's
 * `sidebar` ui-config (the contract accepts all three since bcec64d788). An unknown persisted value reads as Status.
 */
export function useSidebarThenBy(persisted: unknown, patch: (patch: { thenBy: SidebarThenBy }) => void): [SidebarThenBy, (value: SidebarThenBy) => void] {
  const change = useCallback((value: SidebarThenBy) => patch({ thenBy: value }), [patch]);
  return [normalizeSidebarThenBy(persisted), change];
}
