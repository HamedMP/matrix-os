import type { ComponentMeta } from "../meta";

export const desktopContextMenuMeta = {
  component: "DesktopContextMenu",
  whenNotToUse: [
    {
      when: "A toolbar button opens the menu",
      why: "A context menu opens at the pointer or focused item.",
      instead: "<ActionMenu>",
    },
  ],
  aliases: ["DesktopBackgroundTrigger"],
  limits: { maxLabelChars: 28 },
  allowedClasses: [],
  allowedStyles: [],
  example: '<DesktopContextMenu groups={groups}><DesktopShortcut label="Notes" … /></DesktopContextMenu>',
} satisfies ComponentMeta;
