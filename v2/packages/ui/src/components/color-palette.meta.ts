import type { ComponentMeta } from "../meta";

export const colorPaletteMeta = {
  component: "ColorPalette",
  whenNotToUse: [
    {
      when: "Choosing anything other than the colour of a project, Space or computer mark",
      why: "The dots use the tag colours, which only mean a person's own label.",
      instead: "<SegmentedControl> or <Select>",
    },
    {
      when: "More than eight colours",
      why: "One row fits eight 32 px swatches in a 320 px sheet.",
      instead: "<SwatchPicker>",
    },
  ],
  limits: { maxLabelChars: 24 },
  allowedClasses: [],
  allowedStyles: [],
  example: '<ColorPalette label="Color" colors={colors} value={color} onValueChange={setColor} />',
} satisfies ComponentMeta;
