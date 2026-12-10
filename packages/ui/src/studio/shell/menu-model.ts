import type { MenuEntry, MenuSection } from "./Menu.js";
import { ROW_MENU_MAX_CHILDREN, type RowMenuContext, type RowMenuSection } from "../registry/registries.js";
import type { SidebarRow } from "../model/session-tree.js";

/** Registry row-menu sections → Menu sections; the destructive group renders below a line. */
export function rowMenuToSections(sections: readonly RowMenuSection[], ctx: RowMenuContext): MenuSection[] {
  return sections.map((section) => ({
    id: section.group,
    items: section.items.map((item): MenuEntry => ({
      id: item.id,
      label: item.label,
      icon: item.icon,
      shortcut: item.shortcut,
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

/** The registry context for a sidebar row (L10.3 project, L10.4 computer, L10.6 any row). */
export function rowMenuContext(row: SidebarRow): RowMenuContext | null {
  switch (row.type) {
    case "computer": return { rowKind: "computer", id: row.computer.id, computerId: row.computer.id };
    case "project": return { rowKind: "project", id: row.project.id, computerId: row.computerId, projectId: row.project.id };
    case "workspace": return { rowKind: "workspace", id: row.workspace.id, computerId: row.computerId, projectId: row.projectId };
    case "session": return row.inert ? null : { rowKind: "session", incarnation: row.session.incarnation, id: row.session.id, computerId: row.computerId, projectId: row.projectId, ref: row.session.ref };
    case "chat": return { rowKind: "chat", id: row.chat.id, ref: row.chat.ref, pinned: row.pinned };
    default: return null;
  }
}

