import type { ComponentMeta } from "../meta";

export const appTileMeta = {
  component: "AppTile",
  whenNotToUse: [
    {
      when: "A clickable app icon on the desktop, in the dock or in the launcher",
      why: "AppTile is only the sized picture; it has no label, button, focus ring or running state.",
      instead: "<DesktopIcon> or <DockItem>",
    },
    {
      when: "An icon in a row, tab or button",
      why: "Tiles hold the 3D app icons at the four designed sizes (16 window header, 44 dock, 52 desktop, 64 launcher).",
      instead: "a 16 px lucide icon",
    },
  ],
  aliases: ["app icon slot"],
  allowedClasses: [],
  allowedStyles: [],
  example: '<AppTile size="dock" icon={<AppIcon name="notes" />} />',
} satisfies ComponentMeta;
