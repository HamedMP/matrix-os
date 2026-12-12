import type { MenuSection } from "./Menu.js";
import type { RowMenuContext, RowMenuSection } from "../registry/registries.js";

/** Registry row-menu sections → Menu sections; the destructive group renders below a line. */
export function rowMenuToSections(sections: readonly RowMenuSection[], ctx: RowMenuContext): MenuSection[] {
  return sections.map((section) => ({
    id: section.group,
    items: section.items.map((item) => ({
      id: item.id,
      label: item.label,
      icon: item.icon,
      shortcut: item.shortcut,
      destructive: section.group === "destructive",
      onSelect: () => item.run(ctx),
    })),
  }));
}
