import type { ComponentMeta } from "../meta";

export const harnessIconMeta = {
  component: "HarnessIcon",
  whenNotToUse: [
    {
      when: "A session that is not run by an agent harness (a terminal, a file)",
      why: "The mark says which harness does the work; a terminal has none.",
      instead: "a lucide icon such as <SquareTerminal />",
    },
    {
      when: "A harness that has no exported mark yet",
      why: "Marks come from the Figma Studio/Agent mark component, never redrawn.",
      instead: "export the mark into packages/ui/src/assets/harnesses; until then the letter tile shows",
    },
  ],
  aliases: ["agent mark", "harness logo"],
  allowedClasses: [],
  allowedStyles: [],
  example: '<HarnessIcon harness="claude-code" />',
} satisfies ComponentMeta;
