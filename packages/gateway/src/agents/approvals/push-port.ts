import { z } from "zod/v4";
import { approvalLineCount } from "@matrix-os/contracts/agents-orchestration";
import { defineStudioV2Port } from "../../server/studio-v2-startup.js";
import { AgentsError } from "../errors.js";
import type { ApprovalsService } from "../approvals-service.js";
import type { ApprovalDecisionPort } from "./decision-port.js";

/** What a push can carry for an approval (WS-17 `PushApprovalFacts`, coordinator D20). */
export interface PushApprovalFacts {
  binding: { approvalId: string; revision: number; actionDigest: string; sessionGeneration: string };
  /** Lines in what is being approved; WS-17 offers only Open in Matrix above 200. */
  diffLines: number;
  /** A structured, still-pending approval a human may decide (APR-6). */
  humanDecidable: boolean;
  /** When the answer stops being able to apply (the hold), ms since epoch. */
  expiresAt: number;
}

/** The `agents.approvals` port: the single writer, plus the approval behind an attention push. */
export interface AgentApprovalsPort extends ApprovalDecisionPort {
  approvalForPush?: (attention: unknown) => Promise<PushApprovalFacts | null>;
}

/** Same id as WS-17's token (packages/gateway/src/mobile/studio.ts); ports match by id. */
export const AGENT_APPROVALS_PORT = defineStudioV2Port<AgentApprovalsPort>("agents.approvals");

/** An attention names its approval directly, or through the agent inbox item / source ref that raised it. */
const AttentionSchema = z.object({
  approvalId: z.string().uuid().optional(),
  sourceRef: z.string().uuid().optional(),
  agentItemId: z.string().uuid().optional(),
  /** An AttentionPush whose target is an agent item (requests/ws4-agent-push.md). */
  target: z.object({ type: z.literal("agent_item"), itemId: z.string().uuid(), approvalId: z.string().uuid().optional() }).passthrough().optional(),
}).passthrough();

/**
 * The port behind the same gate as the routes: with the flag off (rollback) an outstanding
 * push action decides nothing (`unavailable`) and no push gets approval facts.
 */
export function gateAgentApprovalsPort(port: AgentApprovalsPort, enabled: () => Promise<boolean>): AgentApprovalsPort {
  return {
    async decide(input) {
      if (!await enabled()) throw new AgentsError("unavailable");
      return port.decide(input);
    },
    async approvalForPush(attention) {
      if (!port.approvalForPush || !await enabled()) return null;
      return port.approvalForPush(attention);
    },
  };
}

export function createAgentApprovalsPort(options: {
  approvals: Pick<ApprovalsService, "get">;
  decisions: ApprovalDecisionPort;
  ownerId: string;
  /** Maps an agent inbox item id to its approval id (source "approval" items use the approval id as sourceRef). */
  approvalIdForItem?: (itemId: string) => Promise<string | null>;
  now?: () => number;
}): AgentApprovalsPort {
  const now = options.now ?? Date.now;
  return {
    decide: (input) => options.decisions.decide(input),
    async approvalForPush(attention) {
      const parsed = AttentionSchema.safeParse(attention);
      if (!parsed.success) return null;
      const itemId = parsed.data.agentItemId ?? parsed.data.target?.itemId;
      const approvalId = parsed.data.approvalId ?? parsed.data.target?.approvalId ?? parsed.data.sourceRef
        ?? (itemId && options.approvalIdForItem ? await options.approvalIdForItem(itemId) : null);
      if (!approvalId) return null;
      let approval;
      try {
        approval = await options.approvals.get(options.ownerId, approvalId);
      } catch (error: unknown) {
        if ((error as { code?: unknown }).code === "not_found") return null;
        throw error;
      }
      const expiresAt = Date.parse(approval.holdUntil);
      return {
        binding: { approvalId: approval.id, revision: approval.revision, actionDigest: approval.actionDigest, sessionGeneration: approval.sessionGeneration },
        // The stored summary is one line; the bridge writes the action's real size into it.
        diffLines: approvalLineCount(approval.actionSummary),
        humanDecidable: approval.state === "pending" && expiresAt > now(),
        expiresAt,
      };
    },
  };
}
