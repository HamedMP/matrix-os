import type { ComponentMeta } from "../meta";

export const selectMeta = {
  component: "Select",
  whenNotToUse: [
    {
      when: "Two to four short options that should all stay visible",
      why: "A select hides the alternatives behind a click.",
      instead: "<SegmentedControl>",
    },
    {
      when: "Running a command (add, delete, open)",
      why: "A select keeps a value; commands belong in a menu.",
      instead: "<ActionMenu>",
    },
  ],
  limits: { maxLabelChars: 32 },
  replaces: ["select"],
  allowedClasses: [],
  allowedStyles: [],
  example: '<Select label="Computer" options={computers} value={computerId} onValueChange={setComputerId} />',
} satisfies ComponentMeta;
