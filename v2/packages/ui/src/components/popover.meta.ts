import type { ComponentMeta } from "../meta";

export const popoverMeta = {
  component: "Popover",
  whenNotToUse: [
    {
      when: "A list of commands",
      why: "Menus give each command keyboard focus and close on choice.",
      instead: "<ActionMenu>",
    },
    {
      when: "Content that needs the whole window or a confirmation",
      why: "A popover is light and closes on outside click.",
      instead: "<Dialog>",
    },
  ],
  limits: { maxLabelChars: 32 },
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<Popover title="Icon and colour" trigger={<Button variant="ghost" size="icon" aria-label="Change icon" />}>…</Popover>',
} satisfies ComponentMeta;
