import type { ComponentMeta } from "../meta";

export const actionMenuMeta = {
  component: "ActionMenu",
  whenNotToUse: [
    {
      when: "Picking a value that stays shown",
      why: "A menu runs a command and closes; it does not show the current choice.",
      instead: "<Select>",
    },
    {
      when: "Only one action is possible",
      why: "A menu with one item hides a button behind an extra click.",
      instead: "<Button>",
    },
  ],
  limits: { maxLabelChars: 24 },
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<ActionMenu label="Add project" icon={<FolderPlus />} heading="Projects" actions={unlinked} empty="Every project is already here" />',
} satisfies ComponentMeta;
