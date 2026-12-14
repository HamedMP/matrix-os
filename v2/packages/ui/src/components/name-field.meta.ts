import type { ComponentMeta } from "../meta";

export const nameFieldMeta = {
  component: "NameField",
  whenNotToUse: [
    {
      when: "Any text field without a live mark",
      why: "The name field shows the item's mark beside its name so the person sees the result as they type.",
      instead: "<TextField>",
    },
    {
      when: "Renaming in place on a page",
      why: "Names change in the edit sheet, together with colour and icon.",
      instead: "<SheetPopover> with a <NameField>",
    },
  ],
  limits: { maxLabelChars: 32 },
  allowedClasses: [],
  allowedStyles: [],
  example: '<NameField label="Space name" mark={libraryIcon(draft)} value={name} onValueChange={setName} />',
} satisfies ComponentMeta;
