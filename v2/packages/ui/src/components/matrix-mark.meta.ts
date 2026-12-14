import type { ComponentMeta } from "../meta";

export const matrixMarkMeta = {
  component: "MatrixMark",
  whenNotToUse: [
    {
      when: "An app, file or computer icon",
      why: "The rabbit is the Matrix brand; using it for things inside Matrix makes it mean nothing.",
      instead: "a lucide icon from labels.tsx",
    },
    {
      when: "A coloured logo moment (onboarding, empty states)",
      why: "The mark takes currentColor and has no colour of its own; set the colour on the parent with a role token.",
      instead: '<span className="text-brand"><MatrixMark /></span>',
    },
  ],
  aliases: ["logo", "rabbit", "brand mark"],
  allowedClasses: [],
  allowedStyles: [],
  example: '<MatrixMark /> <span className="font-semibold">Matrix</span>',
} satisfies ComponentMeta;
