import type { ComponentMeta } from "../meta";

export const kbdMeta = {
  component: "Kbd",
  whenNotToUse: [],
  limits: { maxLabelChars: 6 },
  replaces: ["kbd"],
  allowedClasses: [],
  allowedStyles: [],
  example: "<Kbd>⌘K</Kbd>",
} satisfies ComponentMeta;
