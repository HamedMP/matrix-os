import type { ComponentMeta } from "../meta";

export const iconPaletteMeta = {
  component: "IconPalette",
  whenNotToUse: [
    {
      when: "Picking a command or a view",
      why: "The palette is a radio group for one mark's glyph; the chosen glyph takes the mark's colour.",
      instead: "<IconSegments> or <ActionMenu>",
    },
    {
      when: "More than nine icons",
      why: "One row fits nine 32 px icons in a 320 px sheet.",
      instead: "<SwatchPicker>",
    },
  ],
  limits: { maxLabelChars: 24 },
  allowedClasses: [],
  allowedStyles: [],
  example: '<IconPalette label="Icon" icons={icons} value={icon} color={color} onValueChange={setIcon} />',
} satisfies ComponentMeta;
