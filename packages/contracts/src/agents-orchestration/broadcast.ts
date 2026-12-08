import { z } from "zod/v4";
import { ClientRequestIdSchema } from "#agents-orchestration/inbox";
import { NodeIdSchema } from "#agents-orchestration/spawn";

/**
 * Spec 2782 BRD-1: one note to up to 20 agents with an outcome each. A recipient moves
 * pending → sending → delivered | failed; one left in `sending` by a crash is `uncertain`
 * and is resent only on a deliberate Send again (the terminal has no receiver-side key).
 */
export const BROADCAST_MAX_RECIPIENTS = 20;
export const BROADCAST_TEXT_MAX = 2_000;

export const BroadcastRequestSchema = z.object({
  nodeIds: z.array(NodeIdSchema).min(1).max(BROADCAST_MAX_RECIPIENTS).refine((ids) => new Set(ids).size === ids.length, "duplicate agents"),
  text: z.string().trim().min(1).max(BROADCAST_TEXT_MAX),
  clientRequestId: ClientRequestIdSchema,
}).strict();
export type BroadcastRequest = z.infer<typeof BroadcastRequestSchema>;

export const SendAgainRequestSchema = z.object({
  nodeIds: z.array(NodeIdSchema).min(1).max(BROADCAST_MAX_RECIPIENTS),
}).strict();

export const BroadcastRecipientStateSchema = z.enum(["pending", "sending", "delivered", "failed", "uncertain"]);
export const BroadcastRecipientSchema = z.object({
  nodeId: NodeIdSchema,
  name: z.string().max(64),
  state: BroadcastRecipientStateSchema,
  failure: z.enum(["not_found", "not_live", "send_failed"]).nullable(),
}).strict();
export type BroadcastRecipient = z.infer<typeof BroadcastRecipientSchema>;

export const BroadcastSchema = z.object({
  id: z.string().uuid(),
  recipients: z.array(BroadcastRecipientSchema).max(BROADCAST_MAX_RECIPIENTS),
  counts: z.object({
    total: z.number().int().min(0), delivered: z.number().int().min(0), failed: z.number().int().min(0),
    uncertain: z.number().int().min(0), pending: z.number().int().min(0),
  }).strict(),
  createdAt: z.string().datetime(),
}).strict();
export type Broadcast = z.infer<typeof BroadcastSchema>;

export const BroadcastResponseSchema = z.object({ broadcast: BroadcastSchema, replayed: z.boolean().optional() }).strict();
