import type { ComponentMeta } from "../meta";

export const desktopIconMeta = {
  component: "DesktopIcon",
  whenNotToUse: [
    {
      when: "An app in the dock",
      why: "Desktop icons carry a visible label under a 52 px icon (64 px in the launcher); the dock uses 44 px icons, a tooltip and a running dot.",
      instead: "<DockItem>",
    },
    {
      when: "A file or project in a list",
      why: "Desktop icons launch apps on the wallpaper or in the launcher; lists need rows that fit text and metadata.",
      instead: "a row inside a <Card>",
    },
  ],
  limits: { maxLabelChars: 16 },
  aliases: ["app shortcut", "launcher tile"],
  allowedClasses: [],
  allowedStyles: [],
  example: '<DesktopIcon label="Notes" icon={<AppIcon name="notes" />} onOpen={() => openApp(notes)} />',
} satisfies ComponentMeta;
