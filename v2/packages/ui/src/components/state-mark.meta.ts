import type { ComponentMeta } from "../meta";

export const stateMarkMeta = {
  component: "StateMark",
  whenNotToUse: [
    {
      when: "A list where the state needs to be read as words (a table column, an overview card)",
      why: "The mark is a coloured dot (a spinner while working) for dense rows and headers; it does not spell the state out.",
      instead: "<StatusPill>",
    },
    {
      when: "Whether a computer is reachable",
      why: "Reachability is a property of the computer, not of the work running on it.",
      instead: "<StatusDot> inside <MachineChip>",
    },
  ],
  aliases: ["Studio/State", "session state", "agent state glyph"],
  allowedClasses: [],
  allowedStyles: [],
  example: '<StateMark status="working" />',
} satisfies ComponentMeta;
