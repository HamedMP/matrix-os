/**
 * Agent approvals in a chat view (spec 2797 → Protected core: trust prompts).
 * A view may show that an approval is pending (`chat.approval`), but only the
 * host draws the buttons that answer it. The host reads the open Chat's
 * pending approvals from the canonical Chat detail and shows the first as a
 * command prompt; the answer goes to the Chat's own approval route. Browser
 * approvals carry their own review and stay in the Chats app.
 */
import { canonicalChatApprovals, type CanonicalChatApprovalDecision, type CanonicalChatDetailResponse } from "@matrix-os/contracts";
import type { TrustAnswer, TrustRequest } from "../host/types";

export interface PendingChatApproval {
  request: Extract<TrustRequest, { kind: "command" }>;
  chatId: string;
  runId: string;
  approvalId: string;
  actionDigest?: string;
}

const PREFIX = "chat-approval:";

export function isChatApprovalId(id: string): boolean {
  return id.startsWith(PREFIX);
}

/** Pending approvals the host can answer with approve, decline and, when offered, approve for this chat. */
export function pendingApprovals(detail: Pick<CanonicalChatDetailResponse, "runs" | "turns" | "messages" | "activities">, chat: { id: string; title: string }): PendingChatApproval[] {
  return canonicalChatApprovals(detail).flatMap((approval) => {
    const decisions = new Set(approval.allowedDecisions);
    if (!approval.pending || approval.browserApproval || !decisions.has("approve") || !decisions.has("decline")) return [];
    return [{
      chatId: chat.id,
      runId: approval.runId,
      approvalId: approval.approvalId,
      ...(approval.actionDigest ? { actionDigest: approval.actionDigest } : {}),
      request: {
        kind: "command",
        id: `${PREFIX}${approval.runId}:${approval.approvalId}`,
        actor: chat.title,
        command: [approval.title, approval.description].filter(Boolean).join("\n").slice(0, 4_000),
        allowChat: decisions.has("approve_for_session"),
      },
    }];
  });
}

/** The Chat decision for the host prompt's answer, or null when it does not fit. */
export function chatDecision(answer: TrustAnswer, approval: PendingChatApproval): CanonicalChatApprovalDecision | null {
  if (answer.kind !== "command") return null;
  if (answer.decision === "approve") return "approve";
  if (answer.decision === "deny") return "decline";
  return approval.request.allowChat ? "approve_for_session" : null;
}
