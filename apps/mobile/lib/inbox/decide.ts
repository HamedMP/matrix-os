import type { ApprovalDecisionResult, ApprovalOption, InboxItem } from "@/lib/inbox/contract";

/** The settle before a decided row collapses (quality bar §8 hitstop, 60-80 ms). */
export const HITSTOP_MS = 70;

export type DecisionView =
  | { phase: "sending"; option: ApprovalOption }
  | { phase: "applied"; option: ApprovalOption; decisionId: string | null; undo: "available" | "undoing" | "gone" }
  /** Another surface answered first (M4.9): calm notice with the real outcome. */
  | { phase: "elsewhere"; option: ApprovalOption | null; via: string | null }
  | { phase: "expired" }
  | { phase: "failed"; option: ApprovalOption };

export function decisionRequest(item: InboxItem, option: ApprovalOption, clientRequestId: string) {
  const approval = item.approval;
  if (!approval) throw new Error("Not an approval");
  return {
    revision: approval.revision,
    decision: option,
    actionDigest: approval.actionDigest,
    sessionGeneration: approval.sessionGeneration,
    clientRequestId,
  };
}

export function viewForResult(option: ApprovalOption, result: ApprovalDecisionResult): DecisionView {
  switch (result.outcome) {
    case "applied":
      return { phase: "applied", option, decisionId: result.decisionId ?? null, undo: result.decisionId ? "available" : "gone" };
    case "expired":
      return { phase: "expired" };
    case "stale":
    case "resolved_elsewhere":
      return { phase: "elsewhere", option: result.decision ?? null, via: result.decidedVia ?? null };
    default: {
      const never: never = result.outcome;
      return never;
    }
  }
}

export function optionLabel(option: ApprovalOption): string {
  return option === "deny" ? "Denied" : option === "allow_session" ? "Approved for this chat" : "Approved";
}

/** M4.9 copy: never an error, always the outcome that won. */
export function elsewhereMessage(view: Extract<DecisionView, { phase: "elsewhere" }>): string {
  const where = view.via ? `on ${view.via}` : "elsewhere";
  return view.option ? `Already answered ${where} · ${optionLabel(view.option)}` : `Already answered ${where}`;
}
