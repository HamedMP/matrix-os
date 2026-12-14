import type { ComponentMeta } from "../meta";

export const contextMenuMeta = {
  component: "ContextMenu",
  whenNotToUse: [
    {
      when: "The only way to reach an action",
      why: "Right-click is hidden; every action in it must also have a visible control or a shortcut.",
      instead: "a visible <IconButton> plus the same action here",
    },
    {
      when: "A menu that opens from a button",
      why: "Button menus anchor to their trigger and announce themselves.",
      instead: "<ActionMenu>",
    },
  ],
  limits: { maxLabelChars: 28 },
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<ContextMenu actions={[{ id: "edit", label: "Edit…", icon: <Pencil />, onSelect: (row) => edit(row) }]}><SidebarRow … /></ContextMenu>',
} satisfies ComponentMeta;
