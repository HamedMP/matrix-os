// swarm-stub: ApprovalDecisionPort from WS-4 (packages/gateway/src/agents/approvals/decision-port.ts, spec 2782 APR-8)
// The single writer for agent approvals. WS-17 calls it for push and Live
// Activity actions with actor.via = "mobile_action". Until WS-4 lands, the
// gateway has no port and mobile actions answer 503 unavailable.

export type ApprovalDecision = "allow_once" | "allow_session" | "deny";

export interface ApprovalDecideInput {
  approvalId: string;
  revision: number;
  decision: ApprovalDecision;
  actionDigest: string;
  sessionGeneration: number;
  clientRequestId: string;
  actor: { kind: "human"; via: "studio" | "mobile_action" | "channel_link" | "voice" };
}

export interface ApprovalDecideResult {
  outcome: "applied" | "stale" | "expired" | "resolved_elsewhere";
  revision?: number;
  decidedAt?: number;
  replayed?: boolean;
  /** The decision that won when the outcome is stale. */
  decision?: ApprovalDecision;
}

export interface ApprovalDecisionPort {
  decide(input: ApprovalDecideInput): Promise<ApprovalDecideResult>;
}
