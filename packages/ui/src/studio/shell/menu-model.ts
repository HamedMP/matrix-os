import type { MenuEntry, MenuSection } from "./Menu.js";
import { ROW_MENU_MAX_CHILDREN, type RowMenuContext, type RowMenuSection } from "../registry/registries.js";
import type { SidebarRow, SidebarScope } from "../model/session-tree.js";

/** Registry row-menu sections → Menu sections; the destructive group renders below a line. */
export function rowMenuToSections(sections: readonly RowMenuSection[], ctx: RowMenuContext): MenuSection[] {
  return sections.map((section) => ({
    id: section.group,
    items: section.items.map((item): MenuEntry => ({
      id: item.id,
      label: item.label,
      icon: item.icon,
      shortcut: item.shortcut,
      ...(item.keys ? { keys: item.keys } : {}),
      destructive: item.destructive ?? section.group === "destructive",
      disabled: item.disabled?.(ctx) === true,
      onSelect: () => item.run?.(ctx),
      ...(item.children ? {
        children: item.children(ctx).slice(0, ROW_MENU_MAX_CHILDREN).map((child): MenuEntry => ({
          id: child.id, label: child.label, icon: child.icon, disabled: child.disabled, onSelect: () => child.run(ctx),
        })),
      } : {}),
    })),
  }));
}

/** A host's folder lookup for a project or folder scope (`studioScopeFolderTarget` over its sidebar sources). */
export type RowFolderLookup = (scope: SidebarScope) => { computerId: string; path: string } | null;

/** The scope a group header stands for as a folder: a Project lens project or folder group, or a Then-by-Folder sub-group. */
function groupFolderScope(row: Extract<SidebarRow, { type: "group" }>): SidebarScope | null {
  if (!row.collapsible) return null;
  if (row.scope?.kind === "project" || row.scope?.kind === "folder") return row.scope;
  return !row.scope && row.group === "folder" ? { kind: "folder", id: row.label } : null;
}

/**
 * The registry context for a sidebar row (L10.3 project, L10.4 computer, L10.6 any row). A folder or project group
 * header is a "folder" row when the host's `folderFor` knows its folder (ENG-767 Share…).
 */
export function rowMenuContext(row: SidebarRow, options: { folderFor?: RowFolderLookup } = {}): RowMenuContext | null {
  switch (row.type) {
    case "group": {
      const scope = groupFolderScope(row);
      const folder = scope && options.folderFor ? options.folderFor(scope) : null;
      return folder ? { rowKind: "folder", id: row.key, computerId: folder.computerId, folder } : null;
    }
    case "computer": return { rowKind: "computer", id: row.computer.id, computerId: row.computer.id };
    case "project": return { rowKind: "project", id: row.project.id, computerId: row.computerId, projectId: row.project.id };
    case "workspace": return { rowKind: "workspace", id: row.workspace.id, computerId: row.computerId, projectId: row.projectId };
    case "session": return row.inert ? null : { rowKind: "session", incarnation: row.session.incarnation, id: row.session.id, computerId: row.computerId, projectId: row.projectId, ref: row.session.ref };
    case "chat": return { rowKind: "chat", id: row.chat.id, ref: row.chat.ref, pinned: row.pinned };
    default: return null;
  }
}

