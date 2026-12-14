import type { ComponentMeta } from "../meta";

export const computerTagMeta = {
  component: "ComputerTag",
  whenNotToUse: [
    {
      when: "Every session is on the same computer",
      why: "The tag only tells sessions from different computers apart; on one computer it repeats what the page already says.",
      instead: "nothing: leave it out",
    },
    {
      when: "Showing whether a computer is reachable",
      why: "The tag has no state; reachability needs its dot.",
      instead: "<MachineChip>",
    },
  ],
  limits: { maxLabelChars: 12 },
  aliases: ["machine tag", "computer label"],
  allowedClasses: [],
  allowedStyles: [],
  example: '<ComputerTag name="Mac" icon={<Laptop />} />',
} satisfies ComponentMeta;
