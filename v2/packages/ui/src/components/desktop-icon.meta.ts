import type { ComponentMeta } from "../meta";

export const desktopIconMeta = {
  component: "DesktopIcon",
  whenNotToUse: [
    {
      when: "An app in the dock",
      why: "Desktop icons carry a visible label and a 52 px tile; the dock uses 44 px tiles, a tooltip and a running dot.",
      instead: "<DockItem>",
    },
    {
      when: "A file or project in a list",
      why: "Desktop icons launch apps on the wallpaper; lists need rows that fit text and metadata.",
      instead: "a row inside a <Card>",
    },
  ],
  limits: { maxLabelChars: 14 },
  aliases: ["app shortcut"],
  allowedClasses: [],
  allowedStyles: [],
  example: '<DesktopIcon label="Notes" icon={<NotebookPen />} onOpen={() => openApp("notes")} />',
} satisfies ComponentMeta;
