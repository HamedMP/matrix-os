/**
 * Linear webhook verification and normalization (spec 2730 "Platform pieces" 4).
 * The signature is the hex HMAC-SHA256 of the raw body with the webhook
 * secret; `webhookTimestamp` (ms) must be within 60 s. Agent session and
 * comment payloads are reduced to the bounded `linear.event` payload the
 * coordinator's Linear adapter reads; everything else is ignored.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod/v4";

export const LINEAR_WEBHOOK_MAX_AGE_MS = 60_000;
/** Bodies and descriptions are cut to these JSON-escaped sizes before relaying (relay limit 64 KiB). */
export const LINEAR_EVENT_LIMITS = { body: 8 * 1024, description: 16 * 1024, title: 240, name: 120 } as const;

export function verifyLinearSignature(input: { secret: string; signature: string | undefined; body: string }): boolean {
  if (!input.secret || !input.signature || !/^[a-f0-9]{64}$/.test(input.signature)) return false;
  const expected = createHmac("sha256", input.secret).update(input.body).digest();
  return timingSafeEqual(expected, Buffer.from(input.signature, "hex"));
}

export function linearTimestampFresh(webhookTimestamp: unknown, now: Date): boolean {
  return typeof webhookTimestamp === "number" && Number.isFinite(webhookTimestamp)
    && Math.abs(now.getTime() - webhookTimestamp) <= LINEAR_WEBHOOK_MAX_AGE_MS;
}

const Id = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
const Identifier = z.string().regex(/^[A-Z]{2,10}-[0-9]{1,7}$/);
const Text = z.string().max(200_000);
const IssueSchema = z.object({
  id: Id, identifier: Identifier, title: Text, url: z.string().max(500).optional(), description: Text.nullish(),
}).passthrough();
const PersonSchema = z.object({ id: Id, name: Text.optional(), displayName: Text.optional(), email: z.string().max(320).nullish() }).passthrough();

const SessionEventSchema = z.object({
  type: z.literal("AgentSessionEvent"),
  action: z.enum(["created", "prompted"]),
  organizationId: Id,
  webhookTimestamp: z.number(),
  agentSession: z.object({
    id: Id,
    issue: IssueSchema.nullish(),
    comment: z.object({ id: Id, body: Text.nullish() }).passthrough().nullish(),
    creator: PersonSchema.nullish(),
  }).passthrough(),
  agentActivity: z.object({
    id: Id,
    signal: z.string().max(40).nullish(),
    content: z.object({ type: z.string().max(40), body: Text.nullish() }).passthrough().nullish(),
    user: PersonSchema.nullish(),
  }).passthrough().nullish(),
}).passthrough();

const CommentEventSchema = z.object({
  type: z.literal("Comment"),
  action: z.string().max(20),
  organizationId: Id,
  webhookTimestamp: z.number(),
  data: z.object({
    id: Id,
    body: Text,
    userId: Id.nullish(),
    botActor: z.unknown().optional(),
    issue: IssueSchema.nullish(),
    user: PersonSchema.nullish(),
  }).passthrough(),
}).passthrough();

export type LinearEventKind = "session.created" | "session.prompted" | "session.stop" | "comment.created";

export interface NormalizedLinearIssue {
  id: string; identifier: string; title: string; url: string | null; description: string;
}
export interface NormalizedLinearAuthor { linearUserId: string; name: string; email: string | null }
export interface NormalizedLinearPayload {
  sessionId: string | null;
  commentId: string | null;
  activityId: string | null;
  issue: NormalizedLinearIssue;
  author: NormalizedLinearAuthor | null;
  body: string;
  [key: string]: unknown;
}
export interface NormalizedLinearEvent {
  eventId: string;
  kind: LinearEventKind;
  organizationId: string;
  payload: NormalizedLinearPayload;
}

export type LinearWebhookParse =
  | { ok: true; event: NormalizedLinearEvent }
  | { ok: false; reason: "invalid" | "stale" | "ignored" };

/** UTF-8 size of `text` once JSON-escaped, as it travels in the relayed message (quotes excluded). */
function jsonBytes(text: string): number {
  return Buffer.byteLength(JSON.stringify(text), "utf8") - 2;
}

/**
 * Cut to `bytes` of JSON-escaped UTF-8: the relay limits the serialized message,
 * so a control character counts as its six-byte escape. Never splits a surrogate pair.
 */
function cut(text: string | null | undefined, bytes: number): string {
  const value = text ?? "";
  if (jsonBytes(value) <= bytes) return value;
  let low = 0;
  let high = Math.min(value.length, bytes);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (jsonBytes(value.slice(0, mid)) <= bytes) low = mid;
    else high = mid - 1;
  }
  const code = value.charCodeAt(low - 1);
  if (low > 0 && code >= 0xd800 && code <= 0xdbff) low -= 1;
  return value.slice(0, low);
}

function issueOf(issue: z.infer<typeof IssueSchema>): NormalizedLinearIssue {
  return {
    id: issue.id, identifier: issue.identifier, title: cut(issue.title, LINEAR_EVENT_LIMITS.title) || issue.identifier,
    url: issue.url && /^https:\/\/linear\.app\//.test(issue.url) ? issue.url : null,
    description: cut(issue.description, LINEAR_EVENT_LIMITS.description),
  };
}

function authorOf(person: z.infer<typeof PersonSchema> | null | undefined): NormalizedLinearAuthor | null {
  if (!person) return null;
  const email = person.email && z.email().safeParse(person.email).success ? person.email.toLowerCase() : null;
  return { linearUserId: person.id, name: cut(person.displayName || person.name || "Linear user", LINEAR_EVENT_LIMITS.name), email };
}

/**
 * Parse a verified-signature body. `appUserId` is the installation's app user:
 * comments it wrote (the factory's own replies) are ignored, like bot comments.
 */
export function parseLinearWebhook(raw: unknown, input: { now: Date; appUserId?: string | null }): LinearWebhookParse {
  if (!raw || typeof raw !== "object") return { ok: false, reason: "invalid" };
  const type = (raw as { type?: unknown }).type;
  if (type !== "AgentSessionEvent" && type !== "Comment") return { ok: false, reason: "ignored" };
  if (!linearTimestampFresh((raw as { webhookTimestamp?: unknown }).webhookTimestamp, input.now)) return { ok: false, reason: "stale" };
  if (type === "AgentSessionEvent") return parseSession(raw);
  return parseComment(raw, input.appUserId ?? null);
}

function parseSession(raw: unknown): LinearWebhookParse {
  const parsed = SessionEventSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "invalid" };
  const event = parsed.data;
  const session = event.agentSession;
  if (!session.issue) return { ok: false, reason: "ignored" };
  const base = { sessionId: session.id, issue: issueOf(session.issue) };
  if (event.action === "created") {
    return {
      ok: true,
      event: {
        eventId: `session:${session.id}:created`, kind: "session.created", organizationId: event.organizationId,
        payload: {
          ...base, commentId: session.comment?.id ?? null, activityId: null, author: authorOf(session.creator),
          body: cut(session.comment?.body, LINEAR_EVENT_LIMITS.body),
        },
      },
    };
  }
  const activity = event.agentActivity;
  if (!activity) return { ok: false, reason: "invalid" };
  const stop = activity.signal === "stop";
  return {
    ok: true,
    event: {
      eventId: `activity:${activity.id}`, kind: stop ? "session.stop" : "session.prompted", organizationId: event.organizationId,
      payload: {
        ...base, commentId: null, activityId: activity.id, author: authorOf(activity.user ?? session.creator),
        body: stop ? "/stop" : cut(activity.content?.body, LINEAR_EVENT_LIMITS.body),
      },
    },
  };
}

function parseComment(raw: unknown, appUserId: string | null): LinearWebhookParse {
  const parsed = CommentEventSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "invalid" };
  const event = parsed.data;
  const comment = event.data;
  if (event.action !== "create" || !comment.issue) return { ok: false, reason: "ignored" };
  // Loops: the factory's own comments (app user) and other bots never come back as messages.
  if (comment.botActor || (appUserId && (comment.userId === appUserId || comment.user?.id === appUserId))) return { ok: false, reason: "ignored" };
  if (!comment.body.trim()) return { ok: false, reason: "ignored" };
  return {
    ok: true,
    event: {
      eventId: `comment:${comment.id}`, kind: "comment.created", organizationId: event.organizationId,
      payload: {
        sessionId: null, commentId: comment.id, activityId: null, issue: issueOf(comment.issue),
        author: authorOf(comment.user), body: cut(comment.body, LINEAR_EVENT_LIMITS.body),
      },
    },
  };
}
