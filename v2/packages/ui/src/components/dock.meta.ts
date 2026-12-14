import type { ComponentMeta } from "../meta";

export const dockMeta = {
  component: "Dock",
  whenNotToUse: [
    {
      when: "Navigation in Studio (places, views, settings)",
      why: "The dock launches and restores Desktop windows; Studio navigates with the rail, sidebar and place tabs.",
      instead: "<IconButton> in the rail or <PlaceTab>",
    },
    {
      when: "A toolbar of actions inside a window",
      why: "Dock items are 44 px 3D app icons with a running dot; actions need labels or compact icon buttons.",
      instead: "<IconButton> or <Button>",
    },
  ],
  limits: { maxLabelChars: 30 },
  aliases: ["DockItem", "DockSeparator", "launcher bar"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<Dock><DockItem label="Notes" icon={<AppIcon name="notes" />} running={open} onSelect={launch} /><DockSeparator /></Dock>',
} satisfies ComponentMeta;
