/**
 * Frames the host accepts over `/ws/blackboard` (spec 2797 → Gateway API →
 * WebSocket). Each is size-checked, parsed and validated with bounded schemas
 * before anything reads it; an unknown or malformed frame is dropped. Objects
 * are not strict, so a gateway that adds a field does not break older shells.
 *
 * `trust.request` and `trust.resolved` are the host's trust-prompt channel:
 * only the host draws the prompt and the answer goes back over the socket as
 * `trust.answer`. The prompt closes when the gateway resolves it, never before.
 */
import { z } from "zod/v4";
import { APP_OS_RISKY_SCOPE_NAMES } from "@matrix-os/contracts/app-os";
import { JsonPatchSchema, OWNER_BLOCK_CAPABILITIES, PublishTokenSchema, TurnIdSchema, ViewIdSchema } from "@matrix-os/contracts/blackboard";

/** Live source results can be large; the gateway caps rows, this caps bytes. */
const MAX_FRAME_CHARS = 2 * 1024 * 1024;

const Text = (max: number) => z.string().max(max);
const TrustId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

const SourceResultSchema = z.union([
  z.object({ ok: z.literal(true), data: z.unknown() }),
  z.object({ ok: z.literal(false) }),
]);

export const TrustRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("command"), id: TrustId, actor: Text(80), command: Text(4_000), where: Text(120).optional() }),
  z.strictObject({
    kind: z.literal("decision"),
    id: TrustId,
    title: Text(160),
    detail: Text(500).optional(),
    options: z.array(z.strictObject({ id: TrustId, label: Text(120), source: Text(80).optional() })).min(1).max(10),
  }),
  // A view's action needs a risky scope. The host words the risk from its own scope list, never from the gateway.
  z.strictObject({ kind: z.literal("permission"), id: TrustId, view: Text(60), scope: z.enum(APP_OS_RISKY_SCOPE_NAMES) }),
  // An owner-made block asks for bridge powers. The host words each power from its own list.
  z.strictObject({ kind: z.literal("grant"), id: TrustId, block: Text(60), capabilities: z.array(z.enum(OWNER_BLOCK_CAPABILITIES)).min(1).max(OWNER_BLOCK_CAPABILITIES.length) }),
  // A publish: the sources and sample lines are the owner's own public data, shown as text.
  z.strictObject({
    kind: z.literal("publish"), id: TrustId, title: Text(60), destination: z.enum(["page", "gallery"]),
    sources: z.array(Text(40)).max(40), sample: z.array(Text(120)).max(5), risky: z.array(z.enum(APP_OS_RISKY_SCOPE_NAMES)).max(APP_OS_RISKY_SCOPE_NAMES.length),
  }),
  // An import: the host words each risky scope and block power from its own lists.
  z.strictObject({
    kind: z.literal("import"), id: TrustId, name: Text(60), what: z.enum(["view", "space", "block"]),
    risky: z.array(z.enum(APP_OS_RISKY_SCOPE_NAMES)).max(APP_OS_RISKY_SCOPE_NAMES.length),
    apps: z.array(Text(64)).max(20), capabilities: z.array(z.enum(OWNER_BLOCK_CAPABILITIES)).max(OWNER_BLOCK_CAPABILITIES.length),
  }),
]);

const ServerFrameSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready") }),
  z.object({ type: z.literal("pong") }),
  z.object({ type: z.literal("error") }),
  z.object({ type: z.literal("server.closing") }),
  z.object({ type: z.literal("view.subscribed"), viewId: ViewIdSchema }),
  z.object({ type: z.literal("view.patched"), viewId: ViewIdSchema, revision: z.int().min(1), ops: JsonPatchSchema.optional() }),
  z.object({ type: z.literal("view.created"), viewId: ViewIdSchema }),
  z.object({ type: z.literal("view.deleted"), viewId: ViewIdSchema }),
  z.object({ type: z.literal("space.patched"), revision: z.int().min(1) }),
  z.object({ type: z.literal("blocks.changed") }),
  z.object({ type: z.literal("source.changed"), viewId: ViewIdSchema, source: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/), result: SourceResultSchema }),
  z.object({ type: z.literal("compose.status"), turnId: TurnIdSchema, step: z.enum(["plan", "data", "layout", "check", "waiting"]) }),
  z.object({ type: z.literal("compose.op"), turnId: TurnIdSchema, viewId: ViewIdSchema, ops: JsonPatchSchema }),
  z.object({
    type: z.literal("compose.ask"), turnId: TurnIdSchema, questionId: z.string().regex(/^q_[a-f0-9]{16}$/),
    text: Text(300), options: z.array(Text(120)).max(8),
  }),
  z.object({ type: z.literal("compose.done"), turnId: TurnIdSchema, viewId: ViewIdSchema, revision: z.int().min(1).nullable(), summary: Text(2_000) }),
  z.object({ type: z.literal("compose.failed"), turnId: TurnIdSchema, code: Text(40), message: Text(500) }),
  z.object({ type: z.literal("trust.request"), request: TrustRequestSchema }),
  // An approved publish prompt carries the one-time token the publish route needs.
  z.object({ type: z.literal("trust.resolved"), id: TrustId, outcome: z.enum(["approved", "denied", "expired"]).optional(), token: PublishTokenSchema.optional() }),
]);

export type ServerFrame = z.infer<typeof ServerFrameSchema>;
export type FrameOf<T extends ServerFrame["type"]> = Extract<ServerFrame, { type: T }>;
export type ComposeFrame = Extract<ServerFrame, { turnId: string }>;

/** Null for anything the host does not accept. */
export function parseFrame(raw: unknown): ServerFrame | null {
  if (typeof raw !== "string" || raw.length > MAX_FRAME_CHARS) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return null;
  }
  const parsed = ServerFrameSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

export function isComposeFrame(frame: ServerFrame): frame is ComposeFrame {
  return "turnId" in frame;
}
