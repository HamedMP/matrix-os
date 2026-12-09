import { z } from "zod/v4";
import { TerminalCallerInputSchema } from "#agents-orchestration/approvals";
import { ClientRequestIdSchema } from "#agents-orchestration/inbox";

/**
 * Spec 2782 ORC-3 decision gate: an agent (or Matrix AI) asks the person to pick one of
 * 2–4 options; the run waits; the pick reaches the asker exactly once. An unanswered
 * gate expires (default 24 h) into an expired item and never waits forever.
 */
export const DECISION_QUESTION_MAX = 300;
export const DECISION_OPTION_MAX = 80;
export const DECISION_DEFAULT_TIMEOUT_MINUTES = 24 * 60;
export const DECISION_AWAIT_MAX_MS = 60_000;

const Text = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\u0000-\u0008\u000b-\u001f\u007f]+$/);

export const AskDecisionRequestSchema = z.object({
  question: Text(DECISION_QUESTION_MAX),
  options: z.array(Text(DECISION_OPTION_MAX)).min(2).max(4).refine((options) => new Set(options).size === options.length, "options must differ"),
  timeoutMinutes: z.number().int().min(1).max(DECISION_DEFAULT_TIMEOUT_MINUTES).default(DECISION_DEFAULT_TIMEOUT_MINUTES),
  /** An agent asking from its own pane; the pick is typed back into it. */
  caller: TerminalCallerInputSchema.optional(),
  clientRequestId: ClientRequestIdSchema,
}).strict();
export type AskDecisionRequest = z.input<typeof AskDecisionRequestSchema>;

export const DecisionAskerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pane"), workspaceId: z.string().min(1).max(128), tabId: z.string().min(1).max(128) }).strict(),
  /** Matrix AI (kernel tools) or an owner API caller: it reads the pick by waiting. */
  z.object({ kind: z.literal("owner") }).strict(),
]);
export type DecisionAsker = z.infer<typeof DecisionAskerSchema>;

export const DecisionStateSchema = z.enum(["open", "chosen", "expired"]);
export const DecisionGateSchema = z.object({
  id: z.string().uuid(),
  question: z.string().max(DECISION_QUESTION_MAX),
  options: z.array(z.string().max(DECISION_OPTION_MAX)).min(2).max(4),
  state: DecisionStateSchema,
  choice: z.number().int().min(0).max(3).nullable(),
  asker: DecisionAskerSchema,
  expiresAt: z.string().datetime(),
  chosenAt: z.string().datetime().nullable(),
  revision: z.number().int().min(1),
}).strict();
export type DecisionGate = z.infer<typeof DecisionGateSchema>;

export const ChooseDecisionRequestSchema = z.object({
  optionIndex: z.number().int().min(0).max(3),
  revision: z.number().int().min(1),
  clientRequestId: ClientRequestIdSchema,
}).strict();
export type ChooseDecisionRequest = z.infer<typeof ChooseDecisionRequestSchema>;

export const DecisionResponseSchema = z.object({ decision: DecisionGateSchema, replayed: z.boolean().optional() }).strict();
export type DecisionResponse = z.infer<typeof DecisionResponseSchema>;
