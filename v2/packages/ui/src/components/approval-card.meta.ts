import type { ComponentMeta } from "../meta";

export const approvalCardMeta = {
  component: "ApprovalCard",
  whenNotToUse: [
    {
      when: "A decision that was already made",
      why: "The card asks for attention; settled approvals read as history.",
      instead: "<WorkRow> with the approved or denied state",
    },
    {
      when: "A destructive action the person started themselves",
      why: "The card is for an agent asking; a person's own action confirms in a dialog.",
      instead: "<Dialog>",
    },
  ],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<ApprovalCard asker="Claude Code" when="just now" question="Run this command?" command="bun run test" busy={false} onApprove={approve} onDeny={deny} />',
} satisfies ComponentMeta;
