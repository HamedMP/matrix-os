import { useCallback, useEffect } from "react";
import { normalizeSidebarThenBy, type SidebarThenBy } from "../model/sidebar-config.js";

/** The unshipped slice-1 localStorage stand-in for the sidebar config (`…v1:<owner>`); slice 1b reads ui-config. */
const LEGACY_SIDEBAR_CONFIG_PREFIX = "matrix.studio.sidebar.config.v1:";
/** Bounds the scan of a storage area someone filled with junk. */
const MAX_SCANNED_KEYS = 10_000;

/**
 * Removes every slice-1 sidebar config key (ui-review, slice 1b note 2). Guarded: storage can be missing or throw
 * (sandboxed frames, privacy modes); returns how many keys it removed.
 */
export function clearLegacySidebarConfig(storage: Storage | undefined = globalThis.localStorage): number {
  if (!storage) return 0;
  try {
    const keys: string[] = [];
    for (let index = 0; index < Math.min(storage.length, MAX_SCANNED_KEYS); index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(LEGACY_SIDEBAR_CONFIG_PREFIX)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
    return keys.length;
  } catch (error: unknown) {
    console.warn("[studio] clearing the old sidebar config failed:", error instanceof Error ? error.name : "UnknownError");
    return 0;
  }
}

/**
 * The sidebar's Then by for a host (Figma 97.2 `3617:2`: Status · Folder · Nothing). Every choice patches the owner's
 * `sidebar` ui-config (the contract accepts all three since bcec64d788). An unknown persisted value reads as Status.
 * Both hosts' sidebars start here (once per load), so it also clears the slice-1 localStorage config on mount.
 */
export function useSidebarThenBy(persisted: unknown, patch: (patch: { thenBy: SidebarThenBy }) => void): [SidebarThenBy, (value: SidebarThenBy) => void] {
  useEffect(() => { clearLegacySidebarConfig(); }, []);
  const change = useCallback((value: SidebarThenBy) => patch({ thenBy: value }), [patch]);
  return [normalizeSidebarThenBy(persisted), change];
}
