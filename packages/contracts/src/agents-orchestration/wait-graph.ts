import { z } from "zod/v4";

/** The wait graph (spec 2782 LIV-3/4): every wait is an edge with an owner (the waiter) and a lease. */
export const WaitPartyKindSchema = z.enum(["node", "rabbit", "approval", "decision", "worktree"]);
export const WaitPartySchema = z.object({
  kind: WaitPartyKindSchema,
  id: z.string().min(1).max(400).regex(/^[A-Za-z0-9_.:-]+$/),
  name: z.string().min(1).max(64),
}).strict();
export const WaitReasonSchema = z.enum(["wait", "wait_children", "approval", "decision", "lease"]);

/** `agents.waitGraph.register` (WS-6 rabbit waits; gateway-internal waits use the service). */
export const RegisterWaitEdgeRequestSchema = z.object({
  waiter: WaitPartySchema,
  target: WaitPartySchema,
  reason: WaitReasonSchema,
}).strict();
export type RegisterWaitEdgeRequest = z.infer<typeof RegisterWaitEdgeRequestSchema>;

export const WaitEdgeSchema = z.object({
  id: z.string().uuid(),
  waiter: WaitPartySchema,
  target: WaitPartySchema,
  reason: WaitReasonSchema,
  leaseExpiresAt: z.string(),
  /** Present on the selected cycle when the producer knows when the wait began. */
  startedAt: z.string().datetime().optional(),
}).strict();
export type WaitEdge = z.infer<typeof WaitEdgeSchema>;

export const WaitGraphSchema = z.object({ edges: z.array(WaitEdgeSchema).max(4_096) }).strict();
export type WaitGraph = z.infer<typeof WaitGraphSchema>;

/** 409 body for a refused wait: the cycle, names only (LIV-4). */
export const WaitCycleResponseSchema = z.object({ error: z.literal("wait_cycle"), cycle: z.array(z.string().max(64)).min(2).max(64) }).strict();
