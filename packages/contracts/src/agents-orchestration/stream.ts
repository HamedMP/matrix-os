import { z } from "zod/v4";
import { ActivityInboxItemSchema } from "#agents-orchestration/inbox";
import { AgentApprovalSchema } from "#agents-orchestration/approvals";
import { AgentNodeSchema } from "#agents-orchestration/spawn";

/**
 * `/ws/agents/stream?after=<seq>`: one ordered event stream per computer
 * (spec 2782 Linearizability). `seq` order equals commit order.
 */
export const AGENTS_STREAM_PATH = "/ws/agents/stream";
export const AGENTS_STREAM_HEARTBEAT_MS = 5_000;
export const AGENTS_STREAM_MAX_CLIENT_FRAME_BYTES = 4 * 1024;

export const AGENTS_EVENT_TYPES = [
  "inbox.item.upserted", "inbox.item.resolved", "inbox.read",
  "approval.requested", "approval.decided", "approval.applied", "approval.expired",
  "node.spawned", "node.status", "node.finished", "node.removed",
  "space.notes.appended", "race.entry.progress", "race.state", "waitgraph.cycle", "watchdog.stall",
  "handoff", "decision.requested", "decision.chosen", "decision.expired",
] as const;
export const AgentsEventTypeSchema = z.enum(AGENTS_EVENT_TYPES);
export type AgentsEventType = z.infer<typeof AgentsEventTypeSchema>;

export const AgentsSubjectKindSchema = z.enum(["inbox_item", "approval", "node", "space", "race", "wait_edge", "owner", "decision"]);

const InboxItemEventPayload = z.object({ item: ActivityInboxItemSchema }).strict();
const ApprovalEventPayload = z.object({ approval: AgentApprovalSchema }).strict();
const NodeEventPayload = z.object({ node: AgentNodeSchema }).strict();
const InboxReadPayload = z.object({ itemIds: z.array(z.string().uuid()).max(2_000), readAt: z.string(), device: z.string().max(64) }).strict();

/** Payloads we know are typed; others stay bounded JSON until their layer lands. */
export const AgentsEventSchema = z.object({
  type: AgentsEventTypeSchema,
  subjectKind: AgentsSubjectKindSchema,
  subjectId: z.string().min(1).max(400),
  revision: z.number().int().min(0),
  at: z.string(),
  payload: z.unknown(),
}).strict().superRefine((event, context) => {
  const schema = event.type === "inbox.item.upserted" || event.type === "inbox.item.resolved"
    ? InboxItemEventPayload
    : event.type === "inbox.read" ? InboxReadPayload
      : event.type.startsWith("approval.") ? ApprovalEventPayload
        : event.type.startsWith("node.") ? NodeEventPayload : null;
  if (schema && !schema.safeParse(event.payload).success) {
    context.addIssue({ code: "custom", message: "payload does not match event type", path: ["payload"] });
  }
});
export type AgentsEvent = z.infer<typeof AgentsEventSchema>;

/** Negotiation for strict older Agents REST and WebSocket clients. */
export const AGENT_REPLY_ACCEPT = "application/json; matrix-agent-reply-at=1";
export const AGENT_REPLY_STREAM_QUERY = "includeLastReplyAt";

export const AgentsStreamCursorSchema = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const AgentsServerFrameSchema = z.discriminatedUnion("type", [
  /** Subscription is live; `seq` is the head at subscribe time. */
  z.object({ type: z.literal("ready"), seq: z.number().int().min(0) }).strict(),
  z.object({ type: z.literal("event"), seq: z.number().int().min(1), event: AgentsEventSchema }).strict(),
  z.object({ type: z.literal("heartbeat"), seq: z.number().int().min(0), at: z.string() }).strict(),
  /** The cursor is older than the retained log (or the subscriber fell behind): refetch, then resume from `seq`. */
  z.object({ type: z.literal("resync_required"), seq: z.number().int().min(0) }).strict(),
  z.object({ type: z.literal("shutdown") }).strict(),
  z.object({ type: z.literal("error"), code: z.enum(["unavailable", "feature_disabled", "not_found", "capacity", "invalid_frame"]) }).strict(),
]);
export type AgentsServerFrame = z.infer<typeof AgentsServerFrameSchema>;

export const AgentsClientFrameSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ping") }).strict(),
  z.object({ type: z.literal("resume"), cursor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }).strict(),
]);
export type AgentsClientFrame = z.infer<typeof AgentsClientFrameSchema>;

/** The one parser every consumer (SDK, UI, mobile) uses for server frames. */
export function parseAgentsServerFrame(raw: string): AgentsServerFrame | null {
  if (raw.length > 1024 * 1024) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  const parsed = AgentsServerFrameSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Bounded client-frame parse: size first, then JSON, then schema. */
export function parseAgentsClientFrame(raw: unknown): AgentsClientFrame | null {
  if (typeof raw !== "string" || raw.length > AGENTS_STREAM_MAX_CLIENT_FRAME_BYTES) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  const parsed = AgentsClientFrameSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
