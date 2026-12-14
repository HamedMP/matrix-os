import type { ComponentMeta } from "../meta";

export const fileViewOptionsMeta = {
  component: "FileViewOptions",
  whenNotToUse: [
    {
      when: "Switching between list, icons, columns and gallery",
      why: "The layout is one tap away and always visible; this menu holds the choices that refine a layout.",
      instead: "<IconSegments>",
    },
    {
      when: "Running a command such as New folder",
      why: "Every item here is a choice that stays checked, not an action.",
      instead: "<ActionMenu> or a toolbar button",
    },
  ],
  limits: { maxLabelChars: 24 },
  aliases: ["Finder view options", "sort and group menu", "arrange by"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<FileViewOptions label="Sort and group" icon={<ArrowUpDown />} sections={[{ id: "sort", heading: "Sort by", value: "name", options: [{ value: "name", label: "Name", shortcut: "⌃⌥⌘1" }], onValueChange: setSortKey }]} />',
} satisfies ComponentMeta;
