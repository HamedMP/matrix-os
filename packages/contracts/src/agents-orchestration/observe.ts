import { z } from "zod/v4";
import { NodeIdSchema } from "#agents-orchestration/spawn";
import { AgentsEventTypeSchema, AgentsSubjectKindSchema } from "#agents-orchestration/stream";

const timeout = z.number().int().min(0).max(8_000);
export const AgentWaitInputSchema = z.strictObject({
  nodeId: NodeIdSchema.optional(), goal: z.string().min(1).max(128).optional(),
  after: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  until: z.enum(["any", "done", "blocked", "idle", "result", "stalled"]).default("any"), timeoutMs: timeout.default(8_000),
}).refine(value => Boolean(value.nodeId) !== Boolean(value.goal), "Choose a node or a goal");
export type AgentWaitInput = z.output<typeof AgentWaitInputSchema>;
export const AgentWaitResultSchema = z.strictObject({
  reason: z.enum(["idle", "done", "blocked", "failed", "removed", "timeout", "cancelled", "resync", "unavailable", "result", "stalled", "not_found"]),
  cursor: z.number().int().nonnegative().optional(), nodeId: NodeIdSchema.optional(),
});
export type AgentWaitResult = z.output<typeof AgentWaitResultSchema>;
export const AgentEventPageInputSchema = z.strictObject({
  after: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(), timeoutMs: timeout.default(0),
});
export const AgentEventPageSchema = z.strictObject({
  reason: z.enum(["events", "timeout", "resync", "cancelled", "unavailable"]), cursor: z.number().int().nonnegative(),
  events: z.array(z.strictObject({ seq: z.number().int().positive(), event: z.strictObject({
    type: AgentsEventTypeSchema, subjectKind: AgentsSubjectKindSchema, subjectId: z.string().max(400),
    revision: z.number().int().nonnegative(), at: z.string().max(64),
  }) })).max(32),
});
export type AgentEventPage = z.output<typeof AgentEventPageSchema>;
export const AgentReadInputSchema = z.strictObject({ nodeId: NodeIdSchema, lines: z.number().int().min(0).max(500).default(40) });
export const AgentReadResultSchema = z.strictObject({
  screen: z.string().max(16_384), history: z.string().max(16_384), incomplete: z.boolean(),
});
