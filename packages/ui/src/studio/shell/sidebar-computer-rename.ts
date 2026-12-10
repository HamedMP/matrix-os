import { Pencil } from "lucide-react";
import { registerSidebarRowMenu } from "../registry/registries.js";

/**
 * Computer rename requests (Hamed 15:3x: computer names are easy to rename). The row menu's Rename… asks by computer
 * id; the sidebar tree that lists that computer starts its inline edit. A tree subscribes only when its host can save a
 * name, and the Rename… row-menu entry is registered only while at least one such tree is mounted, so the menu never
 * offers a rename nothing can save (and refreshes through the registry when that changes).
 */
const MAX_LISTENERS = 16;
const listeners = new Set<(computerId: string) => void>();
let unregisterMenu: (() => void) | null = null;

export function subscribeSidebarComputerRename(listener: (computerId: string) => void): () => void {
  if (listeners.size >= MAX_LISTENERS) listeners.delete(listeners.values().next().value!);
  listeners.add(listener);
  unregisterMenu ??= registerSidebarRowMenu({
    id: "computer.rename", rowKinds: ["computer"], group: "edit", label: "Rename…", icon: Pencil,
    run: (ctx) => requestSidebarComputerRename(ctx.id),
  });
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && unregisterMenu) { unregisterMenu(); unregisterMenu = null; }
  };
}

/** Deferred a frame so the row menu's own close (and its focus restore) finishes before the field takes focus. */
export function requestSidebarComputerRename(computerId: string): void {
  requestAnimationFrame(() => { for (const listener of [...listeners]) listener(computerId); });
}
