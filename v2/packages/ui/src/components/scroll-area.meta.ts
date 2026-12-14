import type { ComponentMeta } from "../meta";

export const scrollAreaMeta = {
  component: "ScrollArea",
  whenNotToUse: [
    {
      when: "Scrolling an entire page",
      why: "This overlays the last 8 px of a bounded list.",
      instead: "Native page scrolling",
    },
  ],
  limits: { maxLabelChars: 40 },
  allowedClasses: [],
  allowedStyles: [],
  example: '<ScrollArea label="Places">{rows}</ScrollArea>',
} satisfies ComponentMeta;
