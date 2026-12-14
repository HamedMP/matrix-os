import type { ComponentMeta } from "../meta";

export const searchFieldMeta = {
  component: "SearchField",
  whenNotToUse: [
    {
      when: "Typing a value into a form",
      why: "SearchField is a trigger that opens the ⌘K search; it does not hold text.",
      instead: "an Input from the forms set (added with the Settings screens)",
    },
  ],
  limits: { maxLabelChars: 24 },
  aliases: ["SearchInput", "sidebar search", "filter field"],
  allowedClasses: [],
  allowedStyles: [],
  example: '<SearchField placeholder="Search Studio" shortcut="⌘K" onOpen={openSearch} />',
} satisfies ComponentMeta;
