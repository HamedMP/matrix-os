import type { ComponentMeta } from "../meta";

export const checkboxMeta = {
  component: "Checkbox",
  whenNotToUse: [
    {
      when: "A setting that takes effect at once",
      why: "A checkbox reads as part of a form that is saved with a button.",
      instead: "a switch (added with the settings set)",
    },
    {
      when: "Choosing one of several options",
      why: "Checkboxes allow many; one-of choices need radios.",
      instead: "<SegmentedControl> or <ChoiceCards>",
    },
  ],
  limits: { maxLabelChars: 48 },
  allowedClasses: [],
  allowedStyles: [],
  example: '<Checkbox label="Create a Space for this project" checked={withSpace} onCheckedChange={setWithSpace} />',
} satisfies ComponentMeta;
