import type { ComponentMeta } from "../meta";

export const statusMeta = {
  component: "StatusPill",
  whenNotToUse: [
    {
      when: "Showing state in a dense row such as the sidebar or a tab",
      why: "A pill takes 40-75 px and pulls attention; dense rows show many states at once.",
      instead: "<StatusDot status=… /> next to a short text",
    },
    {
      when: "Showing something that is not an agent or computer state (a tag, a count, a plan)",
      why: "Status colours mean working, needs you, done, failed or idle everywhere in Matrix.",
      instead: "plain text-muted-foreground text, or a branch-style outline chip",
    },
  ],
  aliases: ["badge", "chip", "state"],
  allowedClasses: [],
  allowedStyles: [],
  example: "<StatusPill status={session.status} />",
} satisfies ComponentMeta;
