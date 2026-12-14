import type { ComponentMeta } from "../meta";

export const machineChipMeta = {
  component: "MachineChip",
  whenNotToUse: [
    {
      when: "Choosing or switching computers",
      why: "The chip only shows which computer the view runs on and whether it is reachable; it is not a button.",
      instead: "a computer row in the Studio sidebar",
    },
    {
      when: "Showing an agent or session state",
      why: "The dot is the computer's reachability; agent state uses its own pill.",
      instead: "<StatusPill>",
    },
  ],
  limits: { maxLabelChars: 24 },
  aliases: ["computer chip", "Studio/Machine chip"],
  allowedClasses: [],
  allowedStyles: [],
  example: '<MachineChip name="Main computer" icon={<Monitor />} status="done" />',
} satisfies ComponentMeta;
