import {
  AgentThreadEventSchema,
  supervisedToolApprovalCopy,
  type AgentThreadEvent,
} from "@matrix-os/contracts";
import { approvalCardSubject } from "../chat/claude-builtin-tool-approval.js";

/** Harness approvals offer one-time decisions only: no harness "always" grant is safely scoped. */
export const SUPERVISED_APPROVAL_DECISIONS = ["approve", "decline", "cancel"] as const;

export interface SupervisedApprovalContext {
  threadId: string;
  homePath: string;
  now: () => Date;
  nextEventId: () => string;
}

const base = (context: SupervisedApprovalContext) => ({
  eventId: context.nextEventId(), threadId: context.threadId, occurredAt: context.now().toISOString(),
});

/**
 * One `approval.requested` with the shared supervised-tool copy, so the existing supervised card renders.
 * The agent-written subject is sanitized (home path, credentials, 80 characters); raw text never leaves here.
 */
export function supervisedApprovalRequested(input: {
  tool: string;
  actionKind: "command" | "file_change" | "network";
  approvalId: string;
  correlationId: string;
  subject?: string;
}, context: SupervisedApprovalContext): AgentThreadEvent {
  const copy = supervisedToolApprovalCopy(input.tool);
  const subject = input.subject === undefined ? undefined : approvalCardSubject(input.subject, context.homePath);
  const fields = base(context);
  const event = (title: string) => AgentThreadEventSchema.safeParse({
    ...fields, type: "approval.requested",
    approval: {
      approvalId: input.approvalId, threadId: context.threadId, title, safeDescription: copy.summary,
      risk: copy.risk, actionKind: input.actionKind, allowedDecisions: [...SUPERVISED_APPROVAL_DECISIONS], correlationId: input.correlationId,
    },
  });
  const titled = subject ? event(`${copy.title} · “${subject}”`) : undefined;
  if (titled?.success) return titled.data;
  const plain = event(copy.title);
  if (!plain.success) throw new Error("Supervised approval request invalid");
  return plain.data;
}

/** The harness resolved or expired the request itself: withdraw its card. */
export function supervisedApprovalWithdrawn(approvalId: string, context: SupervisedApprovalContext): AgentThreadEvent {
  return AgentThreadEventSchema.parse({ ...base(context), type: "approval.resolved", approvalId, decision: "cancel" });
}
