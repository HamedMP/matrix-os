import type { ApprovalActor, ApprovalDecision } from "@matrix-os/contracts/agents-orchestration";
import type { ApprovalsService, StageApprovalWrite } from "../approvals-service.js";

/**
 * The single writer for agent approvals (spec 2782 APR-8, 2780 interfaces). Every
 * surface (Studio, mobile actions, channel links, voice) decides through this port;
 * none writes approvals directly. A repeat with the same `(approvalId, clientRequestId)`
 * returns the stored result with `replayed: true`; any other late caller gets
 * `stale_approval` carrying the real outcome.
 */
export interface ApprovalDecisionInput {
  approvalId: string;
  /** The base revision the surface saw. */
  revision: number;
  decision: ApprovalDecision;
  actionDigest: string;
  sessionGeneration: string;
  clientRequestId: string;
  actor: ApprovalActor;
}

export interface ApprovalDecisionResult {
  outcome: ApprovalDecision;
  revision: number;
  decidedAt: string;
  replayed: boolean;
}

export interface ApprovalDecisionPort {
  decide(input: ApprovalDecisionInput): Promise<ApprovalDecisionResult>;
}

/** Gateway code can stage related owner-DB writes with a fresh human decision. */
export interface ApprovalDecisionTransactionPort extends ApprovalDecisionPort {
  decideAndStage(input: ApprovalDecisionInput, stage: StageApprovalWrite): Promise<ApprovalDecisionResult>;
}

export function createApprovalDecisionPort(approvals: Pick<ApprovalsService, "decide">, ownerId: string): ApprovalDecisionTransactionPort {
  async function decide(input: ApprovalDecisionInput, stage?: StageApprovalWrite): Promise<ApprovalDecisionResult> {
    const device = input.actor.device ?? input.actor.via;
    const { approval, replayed } = await approvals.decide(ownerId, input.approvalId, {
      decision: input.decision, actionDigest: input.actionDigest, sessionGeneration: input.sessionGeneration,
      revision: input.revision, clientRequestId: input.clientRequestId, device,
    }, { ...input.actor, device }, stage);
    return {
      outcome: approval.decision ?? input.decision,
      revision: approval.revision,
      decidedAt: approval.decidedAt ?? new Date().toISOString(),
      replayed,
    };
  }
  return { decide: (input) => decide(input), decideAndStage: decide };
}
