import { z } from "zod/v4";
import { CiStateSchema, MissionId, MissionTimestamp } from "#agents-orchestration/mission/goals";

/** The agent block model (spec 2782 block-model.md, Figma 85.14-85.18): an agent page is ordered blocks. */

export const BlockId = z.string().regex(/^b-[A-Za-z0-9_-]{1,64}$/);

export const AgentRefSchema = z.strictObject({ lineageId: MissionId, label: z.string().max(80), harness: z.string().max(32).nullable() });
export type AgentRef = z.infer<typeof AgentRefSchema>;

export const ResultKindSchema = z.enum(["summary", "pr", "test_run", "file", "decision", "diff"]);
export type ResultKind = z.infer<typeof ResultKindSchema>;

/** Structured facts of a test-run result ("63 passed · 0 failed · 41 s · vitest"). */
export const TestRunFactsSchema = z.strictObject({
  passed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  durationSec: z.number().int().nonnegative().nullable(),
  runner: z.string().max(32).nullable(),
});

/** Structured facts of a PR result ("#4201 · hamed/ws9-d1 → main · Greptile 5/5 · CI ✓ · +412 −38 · 9 files"). */
export const PrFactsSchema = z.strictObject({
  number: z.number().int().positive(),
  head: z.string().max(255),
  base: z.string().max(255),
  reviewScore: z.number().int().min(0).max(5).nullable(),
  ci: CiStateSchema,
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  files: z.number().int().nonnegative(),
});

const base = {
  id: BlockId,
  position: z.string().min(1).max(64),
  revision: z.number().int().nonnegative(),
  createdAt: MissionTimestamp,
};

export const AgentBlockSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...base, kind: z.literal("message"), author: z.enum(["user", "agent", "envelope"]), from: AgentRefSchema.nullable(),
    /** For envelopes: whether the sender is this agent's parent (a brief) or a child (a result). */
    relation: z.enum(["parent", "child"]).nullable(),
    /** Envelope headline ("brief", "finished · delivered at idle turn 13:42"). */
    headline: z.string().max(160).nullable(),
    text: z.string().max(16_384),
  }),
  z.strictObject({
    ...base, kind: z.literal("tool_call"), name: z.string().max(80),
    /** "Ran", "Edited", "Opened", "Wrote". */
    verb: z.string().max(24),
    summary: z.string().max(500),
    /** Right-hand fact ("63 passed", "+142 -18", "hamed/ws9-d1"). */
    meta: z.string().max(80).nullable(),
    state: z.enum(["running", "done", "failed"]),
  }),
  z.strictObject({ ...base, kind: z.literal("terminal_snapshot"), lines: z.array(z.string().max(512)).max(200) }),
  z.strictObject({
    ...base, kind: z.literal("child_agent"), child: AgentRefSchema, state: z.enum(["working", "blocked", "finished_unread", "failed", "done"]),
    computerName: z.string().max(64).nullable(), summary: z.string().max(500).nullable(),
  }),
  z.strictObject({
    ...base, kind: z.literal("result"), resultKind: ResultKindSchema, title: z.string().max(160), body: z.string().max(4_000),
    testRun: TestRunFactsSchema.nullable(), pr: PrFactsSchema.nullable(),
  }),
  z.strictObject({
    ...base, kind: z.literal("approval"), approvalId: MissionId, title: z.string().max(160),
    state: z.enum(["pending", "approved", "denied", "expired"]),
    /** The requested command when known in full; older approvals can have only a summary. */
    command: z.string().min(1).max(2_000).optional(),
    /** Where the requesting agent ran, including when its approval is displayed on a parent's page. */
    where: z.strictObject({ project: z.string().min(1).max(80), computerName: z.string().min(1).max(64) }).optional(),
  }),
  z.strictObject({ ...base, kind: z.literal("note"), text: z.string().max(4_000) }),
  z.strictObject({ ...base, kind: z.literal("embed"), target: AgentRefSchema, blockId: BlockId.nullable(), status: z.enum(["live", "stale", "copy"]), snapshot: z.string().max(8_192), lastSeenAt: MissionTimestamp.nullable() }),
  z.strictObject({ ...base, kind: z.literal("marker"), text: z.string().max(200) }),
]);
export type AgentBlock = z.infer<typeof AgentBlockSchema>;
export type AgentBlockKind = AgentBlock["kind"];

export const AgentPageRequestSchema = z.strictObject({ lineageId: MissionId, cursor: z.string().max(256).optional() });

export const AgentPageSchema = z.strictObject({
  agent: AgentRefSchema,
  /** "Main computer". */
  computerName: z.string().max(64).nullable(),
  /** "~/matrix-os · main". */
  location: z.string().max(200).nullable(),
  parent: AgentRefSchema.nullable(),
  breadcrumbs: z.array(AgentRefSchema).max(16),
  blocks: z.array(AgentBlockSchema).max(200),
  nextCursor: z.string().max(256).nullable(),
  /** True while the projector is behind the event log ("Catching up"). */
  catchingUp: z.boolean(),
});
export type AgentPage = z.infer<typeof AgentPageSchema>;

const mentionFields = {
  lineageId: MissionId,
  blockId: BlockId.nullable(),
  /** The inserted token, e.g. "ws9-d1-broker/result". */
  label: z.string().max(120),
  /** Right-hand fact ("pull request · 10:01", "claude · needs you · Main computer"). */
  detail: z.string().max(120),
  archived: z.boolean(),
};
export const MentionTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...mentionFields, kind: z.literal("result"), resultKind: ResultKindSchema.optional() }),
  z.strictObject({ ...mentionFields, kind: z.enum(["agent", "brain_note", "file"]) }),
]);
export type MentionTarget = z.infer<typeof MentionTargetSchema>;

/** Content injected for a mention is capped at 8 KiB (BM-4). */
export const MENTION_INJECT_MAX_BYTES = 8_192;

export const PageSendRequestSchema = z.strictObject({
  lineageId: MissionId,
  text: z.string().min(1).max(8_000),
  refs: z.array(z.strictObject({ lineageId: MissionId, blockId: BlockId.nullable() })).max(8),
  clientRequestId: z.string().uuid(),
});
export type PageSendRequest = z.infer<typeof PageSendRequestSchema>;

export const BacklinkSchema = z.strictObject({
  from: AgentRefSchema,
  blockId: BlockId,
  kind: z.enum(["mention", "embed"]),
  excerpt: z.string().max(280),
  at: MissionTimestamp,
});
export type Backlink = z.infer<typeof BacklinkSchema>;
