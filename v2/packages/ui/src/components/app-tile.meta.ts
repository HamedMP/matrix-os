import type { ComponentMeta } from "../meta";

export const appTileMeta = {
  component: "AppTile",
  whenNotToUse: [
    {
      when: "A clickable app icon on the desktop or in the dock",
      why: "AppTile is only the picture; it has no label, button, focus ring or running state.",
      instead: "<DesktopIcon> or <DockItem>",
    },
    {
      when: "An icon in a row, tab or button",
      why: "Tiles are 44–52 px surfaces for launching apps; in dense UI they read as a second brand.",
      instead: "a 16 px lucide icon",
    },
  ],
  aliases: ["app icon"],
  allowedClasses: [],
  allowedStyles: [],
  example: '<AppTile size="dock" icon={<NotebookPen />} />',
} satisfies ComponentMeta;
