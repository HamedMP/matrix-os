import { z } from "zod/v4";
import { ClientRequestIdSchema } from "#agents-orchestration/inbox";

/**
 * Structured approvals from terminal agents (spec 2782 APR-1..7). One writer:
 * `pending → decided → applied | resolved_elsewhere | stale | expired`, and a
 * decision lands exactly once (CAS on state, revision, digest and generation).
 */
export const APPROVAL_STATES = ["pending", "decided", "applied", "resolved_elsewhere", "stale", "expired"] as const;
export const ApprovalStateSchema = z.enum(APPROVAL_STATES);
export type ApprovalState = z.infer<typeof ApprovalStateSchema>;

export const ApprovalDecisionSchema = z.enum(["allow_once", "allow_session", "deny"]);
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

export const ApprovalOptionSchema = z.object({
  decision: ApprovalDecisionSchema,
  label: z.string().min(1).max(60),
}).strict();
export type ApprovalOption = z.infer<typeof ApprovalOptionSchema>;
export const DEFAULT_APPROVAL_OPTIONS: readonly ApprovalOption[] = [
  { decision: "allow_once", label: "Approve" },
  { decision: "allow_session", label: "Approve for this chat" },
  { decision: "deny", label: "Deny" },
];

/** Harnesses whose hooks can carry a decision back (APR-1). Others are observe-only. */
export const StructuredHarnessSchema = z.enum(["claude", "codex", "opencode"]);
export type StructuredHarness = z.infer<typeof StructuredHarnessSchema>;

export const APPROVAL_HOLD_DEFAULT_MS = 120_000;
export const APPROVAL_HOLD_MAX_MS = 300_000;
/** One `await` poll never exceeds this (below the 90 s wait cap and proxy idle limits). */
export const APPROVAL_AWAIT_MAX_MS = 60_000;
/**
 * A card takes an answer only while its hook proves it is still waiting (APR-4): registering
 * grants this much, and every `await` poll renews it for the poll plus this much. A hook that
 * is gone (killed, fallen back to the pane) lets it lapse, and the card says "Answer in the pane".
 */
export const APPROVAL_HOOK_LEASE_MS = 15_000;
export const APPROVAL_SUMMARY_MAX = 240;

const DigestSchema = z.string().regex(/^[0-9a-f]{64}$/);
/** The id the hook made up when it raised the approval. Only that hook knows it: it is the hook's proof on await and applied. */
const HookRequestIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9_.:-]+$/);
const SessionGenerationSchema = z.string().min(1).max(64).regex(/^[A-Za-z0-9_.:-]+$/);
export const ApprovalIdSchema = z.string().uuid();
export const TerminalCallerInputSchema = z.object({
  sessionName: z.string().regex(/^matrix-(?:w-|rt_)[0-9a-f]{32}$/),
  paneId: z.string().regex(/^[0-9]{1,9}$/),
}).strict();

export const AgentApprovalSchema = z.object({
  id: ApprovalIdSchema,
  nodeId: z.string().min(1).max(400),
  workspaceId: z.string().min(1).max(128),
  tabId: z.string().min(1).max(128),
  harness: StructuredHarnessSchema,
  requestId: z.string().min(1).max(128),
  sessionGeneration: z.string().min(1).max(64),
  actionSummary: z.string().min(1).max(APPROVAL_SUMMARY_MAX),
  actionDigest: DigestSchema,
  options: z.array(ApprovalOptionSchema).min(1).max(3),
  state: ApprovalStateSchema,
  decision: ApprovalDecisionSchema.nullable(),
  /** The device that answered ("Already answered on iPhone"). */
  decidedVia: z.string().max(64).nullable(),
  /** The standing decision's clientRequestId (what `revoke` names), or null. */
  decisionId: z.string().max(64).nullable(),
  revision: z.number().int().min(1),
  holdUntil: z.string(),
  expiresAt: z.string(),
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
  appliedAt: z.string().nullable(),
}).strict();
export type AgentApproval = z.infer<typeof AgentApprovalSchema>;

/** `POST /api/agents/approvals` (local terminal token only): the bridge raises an approval for its own tab. */
export const RegisterApprovalRequestSchema = z.object({
  caller: TerminalCallerInputSchema,
  harness: StructuredHarnessSchema,
  requestId: HookRequestIdSchema,
  sessionGeneration: SessionGenerationSchema,
  actionSummary: z.string().min(1).max(APPROVAL_SUMMARY_MAX),
  actionDigest: DigestSchema,
  options: z.array(ApprovalOptionSchema).min(1).max(3).optional(),
  holdMs: z.number().int().min(5_000).max(APPROVAL_HOLD_MAX_MS).optional(),
}).strict();
export type RegisterApprovalRequest = z.infer<typeof RegisterApprovalRequestSchema>;

export const AwaitApprovalQuerySchema = z.object({
  sessionName: TerminalCallerInputSchema.shape.sessionName,
  paneId: TerminalCallerInputSchema.shape.paneId,
  requestId: HookRequestIdSchema,
  timeoutMs: z.coerce.number().int().min(0).max(APPROVAL_AWAIT_MAX_MS).default(APPROVAL_AWAIT_MAX_MS),
}).strict();

/** What the bridge needs to act: a decision to apply, keep waiting, or give up and let the pane prompt. */
export const AwaitApprovalResponseSchema = z.object({
  state: ApprovalStateSchema,
  decision: ApprovalDecisionSchema.nullable(),
  revision: z.number().int().min(1),
  /** The hold passed with no answer: return no decision so the harness shows its own prompt (APR-4). */
  holdExpired: z.boolean(),
}).strict();
export type AwaitApprovalResponse = z.infer<typeof AwaitApprovalResponseSchema>;

/** `POST /api/agents/approvals/:id/decision` (human only, APR-6). Echoes what the person saw (APR-2). */
export const DecideApprovalRequestSchema = z.object({
  decision: ApprovalDecisionSchema,
  actionDigest: DigestSchema,
  sessionGeneration: z.string().min(1).max(64),
  /** The base revision the surface saw (APR-2). */
  revision: z.number().int().min(1),
  clientRequestId: ClientRequestIdSchema,
  device: z.string().min(1).max(64),
}).strict();
export type DecideApprovalRequest = z.infer<typeof DecideApprovalRequestSchema>;

export const DecideApprovalResponseSchema = z.object({
  approval: AgentApprovalSchema,
  /** The same clientRequestId was already applied: this is the stored result, nothing new happened. */
  replayed: z.boolean(),
}).strict();
export type DecideApprovalResponse = z.infer<typeof DecideApprovalResponseSchema>;

/**
 * `agents.approvals.revoke` (program D16): take a decision back while the run has not
 * consumed it (the bridge marks it applied before handing it to the harness). Exactly
 * once under the same revision rule as decide; after consumption it is a 409 conflict.
 */
export const RevokeApprovalRequestSchema = z.object({
  /** The decision's clientRequestId. */
  decisionId: ClientRequestIdSchema,
  revision: z.number().int().min(1),
  device: z.string().min(1).max(64),
}).strict();
export type RevokeApprovalRequest = z.infer<typeof RevokeApprovalRequestSchema>;

/** 409 body: the approval as it is now, so the losing surface can say "Already answered on …". */
export const StaleApprovalResponseSchema = z.object({
  error: z.literal("stale_approval"),
  approval: AgentApprovalSchema,
}).strict();

export const ApprovalAppliedRequestSchema = z.object({
  caller: TerminalCallerInputSchema,
  requestId: HookRequestIdSchema,
  revision: z.number().int().min(1),
}).strict();

export const APPROVAL_PANE_PROMPTS_MAX = 16;
/**
 * The pane answered the prompt itself (a later hook of the same agent session in the same tab, APR-5).
 * `requests` names the prompts that pane raised, by the public request id registration returned:
 * only those resolve, never the session's other approvals.
 */
export const ApprovalPaneResolvedRequestSchema = z.object({
  caller: TerminalCallerInputSchema,
  sessionGeneration: SessionGenerationSchema,
  requests: z.array(z.string().regex(/^[0-9a-f]{32}$/)).min(1).max(APPROVAL_PANE_PROMPTS_MAX),
}).strict();

/**
 * The size of the action travels in the summary, which is all that is stored of it:
 * "Write: src/big.ts · 300 lines". Push consumers read it back to decide whether an
 * inline answer is safe; a summary without the suffix is a one-line action.
 */
const SUMMARY_LINES = / · ([1-9][0-9]{0,6}) lines$/;
export function approvalSummaryWithLines(summary: string, lines: number): string {
  if (!Number.isSafeInteger(lines) || lines <= 1) return summary.slice(0, APPROVAL_SUMMARY_MAX);
  const suffix = ` · ${Math.min(lines, 9_999_999)} lines`;
  return `${summary.replace(SUMMARY_LINES, "").slice(0, APPROVAL_SUMMARY_MAX - suffix.length)}${suffix}`;
}
export function approvalLineCount(summary: string): number {
  const match = SUMMARY_LINES.exec(summary);
  return match ? Number(match[1]) : 1;
}

/** Who may decide (2780 interfaces `ApprovalDecisionPort`): always a human, via one surface. */
export const ApprovalActorSchema = z.object({
  kind: z.literal("human"),
  via: z.enum(["studio", "mobile_action", "channel_link", "voice"]),
  /** Shown as "Already answered on <device>"; defaults to the `via` label. */
  device: z.string().min(1).max(64).optional(),
}).strict();
export type ApprovalActor = z.infer<typeof ApprovalActorSchema>;

/** First 8 hex chars, shown on the card: "bound to this exact prompt · digest 3fa9c1e0". */
export function digestPrefix(digest: string): string {
  return digest.slice(0, 8);
}
