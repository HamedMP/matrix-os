// swarm-stub: ApprovalDecisionPort from WS-4 (packages/gateway/src/agents/approvals/decision-port.ts,
// hamed/ws4-agents @ 0be8a03e35; spec 2782 APR-8). Same shape: the outcome is the
// decision that stands, and a losing caller gets an error whose `code` is
// "stale_approval" with the current approval in `detail`.

export type ApprovalDecision = "allow_once" | "allow_session" | "deny";

export interface ApprovalDecideInput {
  approvalId: string;
  revision: number;
  decision: ApprovalDecision;
  actionDigest: string;
  sessionGeneration: string;
  clientRequestId: string;
  actor: { kind: "human"; via: "studio" | "mobile_action" | "channel_link" | "voice"; device?: string };
}

export interface ApprovalDecideResult {
  /** The decision that stands after this call (equal to the input unless another surface won). */
  outcome: ApprovalDecision;
  revision: number;
  decidedAt: string;
  replayed: boolean;
}

export interface ApprovalDecisionPort {
  decide(input: ApprovalDecideInput): Promise<ApprovalDecideResult>;
}

/** The decision a WS-4 `stale_approval` (or `stale_revision`) error says won, if it carries one. */
export function staleDecisionOf(error: unknown): { stale: boolean; decision: ApprovalDecision | null; expired: boolean; reopened: boolean } {
  const code = (error as { code?: unknown } | null)?.code;
  if (code !== "stale_approval" && code !== "stale_revision") return { stale: false, decision: null, expired: false, reopened: false };
  const approval = ((error as { detail?: { approval?: { decision?: unknown; state?: unknown } } }).detail?.approval) ?? {};
  const decision = approval.decision === "allow_once" || approval.decision === "allow_session" || approval.decision === "deny" ? approval.decision : null;
  // Pending again with no decision: it was answered and undone after this push was sent.
  return { stale: true, decision, expired: approval.state === "expired", reopened: approval.state === "pending" && decision === null };
}
