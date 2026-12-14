import type { ComponentMeta } from "../meta";

export const swatchPickerMeta = {
  component: "SwatchPicker",
  whenNotToUse: [
    {
      when: "Options that need words to tell apart",
      why: "Swatches show only a picture; the label is for screen readers.",
      instead: "<SegmentedControl> or <Select>",
    },
  ],
  allowedClasses: [],
  allowedStyles: [],
  example: '<SwatchPicker label="Colour" swatches={colours} value={color} onValueChange={setColor} />',
} satisfies ComponentMeta;
