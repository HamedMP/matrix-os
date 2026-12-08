import { z } from "zod/v4";
import { TerminalCallerInputSchema } from "#agents-orchestration/approvals";
import { ClientRequestIdSchema } from "#agents-orchestration/inbox";
import { NodeIdSchema } from "#agents-orchestration/spawn";

/** Spec 2782 ORC-2: an agent hands its work to another; recorded, delivered, shown as a card naming both. */
export const HandoffRequestSchema = z.object({
  caller: TerminalCallerInputSchema,
  toNodeId: NodeIdSchema,
  note: z.string().trim().min(1).max(4_000),
  clientRequestId: ClientRequestIdSchema,
}).strict();

const Party = z.object({ nodeId: NodeIdSchema, name: z.string().max(64), computerId: z.string().max(64).nullable() }).strict();
export const HandoffSchema = z.object({
  id: z.string().uuid(),
  from: Party,
  to: Party,
  // Null means the terminal write has been claimed and its outcome is still pending.
  delivered: z.boolean().nullable(),
  createdAt: z.string().datetime(),
}).strict();
export type Handoff = z.infer<typeof HandoffSchema>;
export const HandoffResponseSchema = z.object({ handoff: HandoffSchema }).strict();
