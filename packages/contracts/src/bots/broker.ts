import { BotConnectionRequestInputSchema, BotCreationDraftPatchSchema, BotSettingsProposalInputSchema, BotSetupQuestionInputSchema } from "#bot-creation-draft";
import { SlackRuleOperationSchema } from "#bots/slack-rules";
import { RoutineCliOperationSchema } from "#bots/routine-cli";
import { BotToolDisplaySchema } from "#bots/tool-display";
import {BotRoutineProposalSchema,BotRoutineToolControlSchema} from "#bots/routines";
import { z } from "zod/v4";
import { SharedBrowserActionSchema } from "#shared-browser";
import { canonicalBoundedText, canonicalEncodedByteLength, canonicalOwnerRelativePath, canonicalReferenceId } from "#canonical-chat-primitives";
import { BotConnectionIdSchema, BotIntegrationServiceSchema } from "#bots/ids";
import { BotInteractionPayloadSchema } from "#bots/interactions";
import { BotMemoryContentSchema, BotMemoryKindSchema, BotMemoryScopeSchema, BotMemorySourceSchema } from "#bots/memory";
import { JevInboxInputSchema } from "#jev-inbox";
import { GithubDeveloperActionSchema } from "#bots/github-developer";

/** Leaves room for the broker envelope inside the 256 KiB broker request cap. */
export const BOT_ARTIFACT_MAX_BYTES = 192 * 1024;
/** Binary imports stay in the workspace; each explicit read returns at most 32 KiB. */
export const BOT_ARTIFACT_BINARY_MAX_BYTES = 1024 * 1024;
/** Explicitly submitted uploads have their own bound; workspace/integration imports stay unchanged. */
export const BOT_INPUT_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const BOT_ARTIFACT_CHUNK_MAX_BYTES = 32 * 1024;
const MAX_INTEGRATION_PARAMS_BYTES = 32 * 1024;
/** Saved bot transcripts; the runtime compacts well before this cap. */
export const BOT_SESSION_MAX_BYTES = 512 * 1024;
const MAX_TOOL_REQUEST_BYTES = 240 * 1024;

const ToolCallIdSchema = canonicalReferenceId(128);
const ArtifactPathSchema = canonicalOwnerRelativePath(256, 1_024);
const ArtifactMimeTypeSchema = z.enum(["text/markdown", "text/plain", "text/csv", "application/json", "text/html"]);
const textEncoder = new TextEncoder();

/** M1 capabilities. Later milestones add handoffs and computer actions. */
export const BotToolCapabilitySchema = z.enum([
  "bot.creation.propose",
  "bot.settings.propose",
  "slack.rules",
  "routine.cli",
  "routine.propose",
  "routine.control",
  "agent.task",
  "browser.action",
  "github.developer",
  "integration.inventory",
  "integration.call",
  "integration.describe",
  "jev.inbox",
  "mcp.inventory",
  "mcp.describe",
  "mcp.search",
  "mcp.call",
  "memory.propose",
  "memory.search",
  "interaction.create",
  "artifact.write",
  "artifact.read",
]);

const capability = <Name extends z.infer<typeof BotToolCapabilitySchema>, Args extends z.ZodType>(name: Name, args: Args) => z.object({
  toolCallId: ToolCallIdSchema,
  capability: z.literal(name),
  args,
}).strict();

const BotToolRequestUnionSchema = z.discriminatedUnion("capability", [
  capability("bot.creation.propose", z.union([z.object({ patch: BotCreationDraftPatchSchema }).strict(), BotSetupQuestionInputSchema, BotConnectionRequestInputSchema])),
  capability("bot.settings.propose", BotSettingsProposalInputSchema),
  capability("slack.rules", SlackRuleOperationSchema),
  capability("browser.action", SharedBrowserActionSchema),
  capability("github.developer", GithubDeveloperActionSchema),
  capability("routine.cli", RoutineCliOperationSchema),
  capability("routine.propose",BotRoutineProposalSchema).extend({ routineRequestId: z.uuid().optional() }),
  capability("routine.control",BotRoutineToolControlSchema).extend({ routineRequestId: z.uuid().optional() }),
  capability("agent.task", z.object({ prompt: canonicalBoundedText(16 * 1024, 32 * 1024) }).strict()),
  capability("jev.inbox", JevInboxInputSchema),
  capability("integration.inventory", z.object({ service: BotIntegrationServiceSchema.optional() }).strict()),
  capability("integration.describe", z.object({ service: BotIntegrationServiceSchema }).strict()),
  capability("mcp.inventory", z.object({}).strict()),
  capability("mcp.describe", z.object({ serverId: z.uuid() }).strict()),
  // Matrix Core MCP progressive discovery; results carry the serverId mcp_describe/mcp_call take.
  capability("mcp.search", z.object({ query: canonicalBoundedText(200, 800),
    service: z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9-]*$/).optional() }).strict()),
  capability("mcp.call", z.object({ serverId: z.uuid(), tool: canonicalBoundedText(128, 512),
    arguments: z.record(z.string().min(1).max(128), z.unknown())
      .refine((params) => canonicalEncodedByteLength(params) <= MAX_INTEGRATION_PARAMS_BYTES, { message: "Parameters are too large" }),
  }).strict()),
  capability("integration.call", z.object({
    service: BotIntegrationServiceSchema,
    action: canonicalReferenceId(128),
    connectionId: BotConnectionIdSchema,
    params: z.record(z.string().min(1).max(128), z.unknown())
      .refine((params) => canonicalEncodedByteLength(params) <= MAX_INTEGRATION_PARAMS_BYTES, { message: "Parameters are too large" }),
  }).strict()),
  capability("memory.propose", z.object({
    kind: BotMemoryKindSchema,
    scope: BotMemoryScopeSchema,
    content: BotMemoryContentSchema,
    source: BotMemorySourceSchema,
  }).strict()),
  capability("memory.search", z.object({
    query: canonicalBoundedText(500, 2_000),
    limit: z.number().int().min(1).max(20),
  }).strict()),
  capability("interaction.create", z.object({
    blocking: z.boolean(),
    payload: BotInteractionPayloadSchema,
  }).strict()),
  capability("artifact.write", z.object({
    relPath: ArtifactPathSchema,
    content: z.string().max(BOT_ARTIFACT_MAX_BYTES)
      .refine((content) => textEncoder.encode(content).byteLength <= BOT_ARTIFACT_MAX_BYTES, { message: "Artifact is too large" }),
    mimeType: ArtifactMimeTypeSchema,
    replace: z.union([
      z.object({ baseRevision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) }).strict(),
      z.object({ expectedSha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
    ]).optional(),
  }).strict()),
  capability("artifact.read", z.object({
    relPath: ArtifactPathSchema,
    withHash: z.boolean().optional(),
    chunk: z.object({
      offset: z.number().int().min(0).max(BOT_INPUT_FILE_MAX_BYTES),
      length: z.number().int().min(1).max(BOT_ARTIFACT_CHUNK_MAX_BYTES),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
    }).strict().optional(),
  }).strict()),
]);

/** Serialized size includes JSON escaping, so it cannot exceed the broker's 256 KiB request cap. */
export const BotToolRequestSchema = BotToolRequestUnionSchema.refine(
  (request) => canonicalEncodedByteLength(request) <= MAX_TOOL_REQUEST_BYTES,
  { message: "Tool request is too large" },
);

export const BotToolErrorCodeSchema = z.enum([
  "denied",
  "not_granted",
  "approval_required",
  "invalid_arguments",
  "artifact_digest_mismatch",
  "unavailable",
  "timeout",
  "budget_exhausted",
  "stale_generation",
]);

export const BotToolResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    content: z.array(z.object({ type: z.literal("text"), text: z.string().max(64 * 1024) }).strict()).min(1).max(16),
  }).strict(),
  z.object({ ok: z.literal(false), code: BotToolErrorCodeSchema }).strict(),
]);

/** Gateway-authored receipt for a proposal handled by the interactive setup client. */
export const BOT_DRAFT_REVIEW_RECEIPT = { proposed: true, awaitOwnerReview: true } as const;

/** Pi agent events projected for canonical Chat; model reasoning deltas are never forwarded. */
export const BotEventSchema = z.object({
  seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  event: z.discriminatedUnion("type", [
    z.object({ type: z.literal("assistant_delta"), text: z.string().min(1).max(16 * 1024) }).strict(),
    z.object({
      type: z.literal("tool_progress"),
      toolCallId: ToolCallIdSchema,
      capability: BotToolCapabilitySchema,
      phase: z.enum(["started", "updated", "completed", "failed", "cancelled"]),
      display: BotToolDisplaySchema.optional(),
    }).strict(),
    z.object({ type: z.literal("activity"), label: canonicalBoundedText(200, 800), state: z.enum(["started", "completed", "failed"]) }).strict(),
  ]),
}).strict().refine((event) => canonicalEncodedByteLength(event) <= 64 * 1024, { message: "Event is too large" });

/** Pi transcript entries stay opaque here; the bot runtime owns their structure. */
export const BotSessionSaveRequestSchema = z.object({
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  messages: z.array(z.record(z.string(), z.unknown())).max(4_000),
  compactedThroughSeq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  /** The worker discarded invalidated derived summaries from this loaded revision. */
  recompactionHandled: z.literal(true).optional(),
}).strict().refine((request) => canonicalEncodedByteLength(request.messages) <= BOT_SESSION_MAX_BYTES, { message: "Session is too large" });

/** Largest accepted image, as base64 characters (2 MiB decoded). */
export const BOT_IMAGE_MAX_BASE64_CHARS = Math.ceil((2 * 1024 * 1024) / 3) * 4;
/** Images are read in chunks so every broker reply stays under the frame cap. */
export const BOT_IMAGE_CHUNK_CHARS = 384 * 1024;

export const BotImageChunkRequestSchema = z.object({
  index: z.number().int().min(0).max(3),
  offset: z.number().int().min(0).max(BOT_IMAGE_MAX_BASE64_CHARS),
}).strict();

export const BotImageChunkSchema = z.object({
  mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
  totalChars: z.number().int().min(4).max(BOT_IMAGE_MAX_BASE64_CHARS),
  data: z.string().min(1).max(BOT_IMAGE_CHUNK_CHARS).regex(/^[A-Za-z0-9+/]+={0,2}$/),
}).strict();

export const BotReviewBatchResultSchema = z.strictObject({
  index: z.number().int().nonnegative(),
  text: canonicalBoundedText(8 * 1024, 8 * 1024),
});
export const BotReviewBatchAcceptedSchema = z.strictObject({ accepted: z.literal(true) });

export type BotToolRequest = z.infer<typeof BotToolRequestSchema>;
export type BotToolCapability = z.infer<typeof BotToolCapabilitySchema>;
export type BotToolErrorCode = z.infer<typeof BotToolErrorCodeSchema>;
export type BotToolResult = z.infer<typeof BotToolResultSchema>;
export type BotEvent = z.infer<typeof BotEventSchema>;
export type BotSessionSaveRequest = z.infer<typeof BotSessionSaveRequestSchema>;

const BrokerEnvelope = {
  version: z.literal(1),
  requestId: z.string().uuid(),
  runtimeHandle: z.string().regex(/^runtime_[a-f0-9]{32}$/),
  executionGeneration: z.string().regex(/^(0|[1-9][0-9]{0,19})$/),
  runId: z.string().regex(/^run_[A-Za-z0-9_-]{1,128}$/),
};
/**
 * Tool and event frames stay under the shared 256 KiB request cap on their own.
 * Session frames carry a whole transcript, so bot frames (and the session load
 * reply) may reach the session cap plus envelope headroom.
 */
export const BOT_BROKER_MAX_FRAME_BYTES = BOT_SESSION_MAX_BYTES + 64 * 1024;

/**
 * Bot frames on the scope-runtime broker socket: one newline-delimited JSON
 * request per connection. The runtime handle and generation authenticate the
 * workload; the gateway binds everything else at admission.
 */
export const BotBrokerRequestSchema = z.discriminatedUnion("action", [
  z.object({ ...BrokerEnvelope, action: z.literal("bot.run.load"), reviewBatch: z.number().int().positive().optional() }).strict(),
  z.object({ ...BrokerEnvelope, action: z.literal("bot.review.result"), reviewResult: BotReviewBatchResultSchema }).strict(),
  z.object({ ...BrokerEnvelope, action: z.literal("bot.input.image"), image: BotImageChunkRequestSchema }).strict(),
  z.object({ ...BrokerEnvelope, action: z.literal("bot.session.load") }).strict(),
  z.object({ ...BrokerEnvelope, action: z.literal("bot.session.save"), session: BotSessionSaveRequestSchema }).strict(),
  z.object({ ...BrokerEnvelope, action: z.literal("bot.tool"), tool: BotToolRequestSchema,
    /** New routine tools require newline dispatch with a retained cancellable write direction. */
    transport: z.literal("live").optional(),
  }).strict(),
  z.object({ ...BrokerEnvelope, action: z.literal("bot.event"), event: BotEventSchema }).strict(),
]).refine(request => request.action !== "bot.tool" || (request.tool.capability === "routine.cli" ? request.transport === "live" : request.transport === undefined),
  { message: "Routine CLI calls require their live transport" })
  .refine((request) => canonicalEncodedByteLength(request) <= BOT_BROKER_MAX_FRAME_BYTES, { message: "Broker request is too large" });

export const BotSessionSnapshotSchema = z.object({
  /** Required so a worker cannot silently reuse summaries when invalidation metadata is missing. */
  needsRecompaction: z.boolean(),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  messages: z.array(z.record(z.string(), z.unknown())).max(4_000),
}).strict();

export const BotSessionSaveResultSchema = z.object({ revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) }).strict();
export const BotEventAcceptedSchema = z.object({ accepted: z.literal(true) }).strict();

export const BotBrokerResponseSchema = z.discriminatedUnion("ok", [
  z.object({ version: z.literal(1), requestId: z.string().uuid(), ok: z.literal(true), result: z.unknown() }).strict(),
  z.object({ version: z.literal(1), requestId: z.string().uuid(), ok: z.literal(false), code: BotToolErrorCodeSchema }).strict(),
]);

export type BotBrokerRequest = z.infer<typeof BotBrokerRequestSchema>;
export type BotBrokerResponse = z.infer<typeof BotBrokerResponseSchema>;
export type BotSessionSnapshot = z.infer<typeof BotSessionSnapshotSchema>;
export type BotImageChunkRequest = z.infer<typeof BotImageChunkRequestSchema>;
export type BotImageChunk = z.infer<typeof BotImageChunkSchema>;
export type BotReviewBatchResult = z.infer<typeof BotReviewBatchResultSchema>;
