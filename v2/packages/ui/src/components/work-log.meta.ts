import type { ComponentMeta } from "../meta";

export const workLogMeta = {
  component: "WorkGroup",
  aliases: ["WorkRow", "tool calls", "Worked for"],
  whenNotToUse: [
    {
      when: "A command waiting for the person's decision",
      why: "A pending decision needs buttons and attention, not a collapsed row.",
      instead: "<ApprovalCard>",
    },
    {
      when: "Showing a full diff or long command output",
      why: "Rows are one line; long output belongs in an expanded detail or a file view.",
      instead: "a code block inside `expanded`",
    },
  ],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<WorkGroup label="Worked for 3m 12s" detail="5 steps" open={open} onToggle={toggle}><WorkRow icon={<SquareTerminal />} verb="Ran" detail="bun run test" state="done" /></WorkGroup>',
} satisfies ComponentMeta;
