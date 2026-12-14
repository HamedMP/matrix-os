import type { ComponentMeta } from "../meta";

export const textFieldMeta = {
  component: "TextField",
  whenNotToUse: [
    {
      when: "Renaming a title in place",
      why: "A title stays a title until edited; a boxed field changes the page layout.",
      instead: "<InlineTitle>",
    },
    {
      when: "Opening search from the sidebar",
      why: "The sidebar search is a button that opens the Go to picker.",
      instead: "<SearchField>",
    },
  ],
  limits: { maxLabelChars: 32 },
  replaces: ["input"],
  allowedClasses: [],
  allowedStyles: [],
  example: '<TextField label="Project name" value={name} onValueChange={setName} placeholder="e.g. matrix-studio" />',
} satisfies ComponentMeta;
