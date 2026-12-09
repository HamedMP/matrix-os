import { z } from "zod/v4";
import { MissionId, MissionTimestamp } from "./goals.js";

/** The agent block model (spec 2782 block-model.md, Figma 85.14-85.18): an agent page is ordered blocks. */

export const BlockId = z.string().regex(/^b-[A-Za-z0-9_-]{1,64}$/);

export const AgentRefSchema = z.strictObject({ lineageId: MissionId, label: z.string().max(80), harness: z.string().max(32).nullable() });
export type AgentRef = z.infer<typeof AgentRefSchema>;

export const ResultKindSchema = z.enum(["summary", "pr", "test_run", "file", "decision", "diff"]);

const base = {
  id: BlockId,
  position: z.string().min(1).max(64),
  revision: z.number().int().nonnegative(),
  createdAt: MissionTimestamp,
};

export const AgentBlockSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...base, kind: z.literal("message"), author: z.enum(["user", "agent", "envelope"]), from: AgentRefSchema.nullable(), text: z.string().max(16_384) }),
  z.strictObject({ ...base, kind: z.literal("tool_call"), name: z.string().max(80), summary: z.string().max(500), state: z.enum(["running", "done", "failed"]) }),
  z.strictObject({ ...base, kind: z.literal("terminal_snapshot"), lines: z.array(z.string().max(512)).max(200) }),
  z.strictObject({ ...base, kind: z.literal("child_agent"), child: AgentRefSchema, state: z.enum(["working", "blocked", "finished_unread", "failed", "done"]), summary: z.string().max(500).nullable() }),
  z.strictObject({ ...base, kind: z.literal("result"), resultKind: ResultKindSchema, title: z.string().max(160), body: z.string().max(4_000) }),
  z.strictObject({ ...base, kind: z.literal("approval"), approvalId: MissionId, title: z.string().max(160), state: z.enum(["pending", "approved", "denied", "expired"]) }),
  z.strictObject({ ...base, kind: z.literal("note"), text: z.string().max(4_000) }),
  z.strictObject({ ...base, kind: z.literal("embed"), target: AgentRefSchema, blockId: BlockId.nullable(), status: z.enum(["live", "stale", "copy"]), snapshot: z.string().max(8_192), lastSeenAt: MissionTimestamp.nullable() }),
  z.strictObject({ ...base, kind: z.literal("marker"), text: z.string().max(200) }),
]);
export type AgentBlock = z.infer<typeof AgentBlockSchema>;
export type AgentBlockKind = AgentBlock["kind"];

export const AgentPageRequestSchema = z.strictObject({ lineageId: MissionId, cursor: z.string().max(256).optional() });

export const AgentPageSchema = z.strictObject({
  agent: AgentRefSchema,
  breadcrumbs: z.array(AgentRefSchema).max(16),
  blocks: z.array(AgentBlockSchema).max(200),
  nextCursor: z.string().max(256).nullable(),
  /** True while the projector is behind the event log ("Catching up"). */
  catchingUp: z.boolean(),
});
export type AgentPage = z.infer<typeof AgentPageSchema>;

export const MentionTargetSchema = z.strictObject({
  kind: z.enum(["agent", "result"]),
  lineageId: MissionId,
  blockId: BlockId.nullable(),
  label: z.string().max(120),
  archived: z.boolean(),
});
export type MentionTarget = z.infer<typeof MentionTargetSchema>;

export const BacklinkSchema = z.strictObject({ from: AgentRefSchema, blockId: BlockId, excerpt: z.string().max(280), at: MissionTimestamp });
export type Backlink = z.infer<typeof BacklinkSchema>;
