// swarm-stub: ActivityInboxItemSchema and agents.approvals.decide from WS-4
// (@matrix-os/contracts/agents-orchestration/{inbox,approvals}.ts, spec 2782
// INB-1..6, APR-2..4). Shapes follow the spec; the integrator swaps this file
// for the WS-4 contract when it lands.
import { z } from "zod/v4";

export const APPROVAL_OPTIONS = ["allow_once", "allow_session", "deny"] as const;
export type ApprovalOption = (typeof APPROVAL_OPTIONS)[number];

export const InboxApprovalSchema = z.object({
  approvalId: z.string().min(1).max(128),
  revision: z.number().int().min(0),
  actionDigest: z.string().regex(/^[0-9a-f]{64}$/),
  sessionGeneration: z.number().int().min(0),
  actionSummary: z.string().max(500),
  options: z.array(z.enum(APPROVAL_OPTIONS)).min(1).max(3),
  expiresAt: z.number().int(),
  /** Lines in the diff, when the approval carries one (> 200 opens the app only). */
  diffLines: z.number().int().min(0).optional(),
});
export type InboxApproval = z.infer<typeof InboxApprovalSchema>;

export const InboxItemKindSchema = z.string().min(1).max(64);
export const InboxItemSchema = z.object({
  id: z.string().min(1).max(128),
  source: z.string().min(1).max(32),
  kind: InboxItemKindSchema,
  state: z.enum(["needs_you", "failed", "stalled", "done"]),
  title: z.string().min(1).max(200),
  preview: z.string().max(180).optional(),
  actor: z.object({ name: z.string().min(1).max(80), harness: z.string().max(40).optional() }),
  sessionRef: z.string().max(260).optional(),
  createdAt: z.number().int(),
  revision: z.number().int().min(0),
  approval: InboxApprovalSchema.optional(),
});
export type InboxItem = z.infer<typeof InboxItemSchema>;

export const InboxListResponseSchema = z.object({
  items: z.array(InboxItemSchema).max(100),
  nextCursor: z.string().max(256).nullable(),
});
export type InboxListResponse = z.infer<typeof InboxListResponseSchema>;

/** REST body of `POST /api/agents/approvals/:id/decision` (2782 APR-2, APR-8). */
export const ApprovalDecisionRequestSchema = z.object({
  /** The base revision this surface saw. */
  revision: z.number().int().min(0),
  decision: z.enum(APPROVAL_OPTIONS),
  actionDigest: z.string().regex(/^[0-9a-f]{64}$/),
  sessionGeneration: z.number().int().min(0),
  clientRequestId: z.string().uuid(),
}).strict();
export type ApprovalDecisionRequest = z.infer<typeof ApprovalDecisionRequestSchema>;

/** `{ outcome, revision, decidedAt, replayed }` (APR-8); a 409 `stale_approval` carries the real outcome. */
export const ApprovalDecisionResultSchema = z.object({
  outcome: z.enum(["applied", "stale", "expired", "resolved_elsewhere"]),
  revision: z.number().int().min(0).optional(),
  decidedAt: z.number().int().optional(),
  /** A retry with the same clientRequestId got the stored result; nothing applied again. */
  replayed: z.boolean().optional(),
  /** Names the applied decision for Undo (`agents.approvals.revoke`, D16). */
  decisionId: z.string().min(1).max(128).optional(),
  /** The decision that won, when another surface answered first. */
  decision: z.enum(APPROVAL_OPTIONS).optional(),
  decidedVia: z.string().max(40).optional(),
});
export type ApprovalDecisionResult = z.infer<typeof ApprovalDecisionResultSchema>;

// swarm-stub: agents.approvals.revoke from WS-4 (coordinator D16). Undo until the agent resumes.
export const ApprovalRevokeRequestSchema = z.object({ decisionId: z.string().min(1).max(128) }).strict();
export type ApprovalRevokeRequest = z.infer<typeof ApprovalRevokeRequestSchema>;
/** `conflict`: the agent already acted on it, so it cannot be undone ("Already applied"). */
export const ApprovalRevokeResultSchema = z.object({ outcome: z.enum(["revoked", "conflict"]) });
export type ApprovalRevokeResult = z.infer<typeof ApprovalRevokeResultSchema>;
