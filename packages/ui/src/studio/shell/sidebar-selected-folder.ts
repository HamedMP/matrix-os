import type { StudioTabRef } from "@matrix-os/contracts/studio";
import { folderPageTarget } from "../folder-page/folder-page-surface.js";
import type { SidebarSources } from "../model/sidebar-model.js";
import type { SidebarRow, SidebarScope } from "../model/session-tree.js";
import { studioScopeFolderTarget } from "./scope-page-open.js";

/**
 * The sidebar row a folder page tab selects (both hosts), like a terminal tab selects its row: the first project or
 * folder group header, or pinned scope, standing for the page's folder. A project group holds the folder on the page's
 * computer when that computer's project of the same name (groups span computers by name) has it as its root; a folder
 * group (`~/code/x`) when its folder is the page's. Null for any other tab or when no row stands for the folder.
 */
export function sidebarSelectedFolderKey(rows: readonly SidebarRow[], ref: StudioTabRef | null | undefined, sources: SidebarSources): string | null {
  const target = folderPageTarget(ref);
  if (!target) return null;
  for (const row of rows) {
    const scope = row.type === "group" || row.type === "scope" ? row.scope : undefined;
    if (scope && scopeHoldsFolder(scope, target, sources)) return row.key;
  }
  return null;
}

function scopeHoldsFolder(scope: SidebarScope, target: { computerId: string; path: string }, sources: SidebarSources): boolean {
  if (scope.kind === "folder") return studioScopeFolderTarget(scope, sources)?.path === target.path;
  if (scope.kind !== "project") return false;
  const names = new Set(sources.computers.flatMap((computer) => computer.projects.filter((project) => project.id === scope.id).map((project) => project.name.toLowerCase())));
  const computer = sources.computers.find((entry) => entry.id === target.computerId);
  return Boolean(computer?.projects.some((project) => project.folder === target.path && (project.id === scope.id || names.has(project.name.toLowerCase()))));
}
