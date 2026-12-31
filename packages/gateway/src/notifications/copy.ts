import { createHash } from "node:crypto";
import { z } from "zod/v4";
import {
  CanonicalChatIdSchema, NotificationBadgeSchema, NotificationRuntimeIdentitySchema, ThreadIdSchema, type NotificationPreferences,
} from "@matrix-os/contracts";
import type { NotificationEvent, NotificationWork } from "./repository.js";
import type { NotificationDismissal } from "./dismissal-worker.js";

export const AttentionPushSchema = z.object({
  id: z.uuid(), ownerId: z.string().min(1).max(128), kind: z.enum(["approval", "question", "reply_finished", "run_failed", "guardian_tip"]),
  title: z.string().max(80), body: z.string().max(180),
  target: z.discriminatedUnion("type", [
    z.object({ type: z.literal("chat"), chatId: CanonicalChatIdSchema }).strict(),
    z.object({ type: z.literal("thread"), threadId: ThreadIdSchema }).strict(),
  ]),
  sound: z.boolean(), timeSensitive: z.boolean(), expiresAt: z.iso.datetime(),
}).strict();
export type AttentionPush = z.infer<typeof AttentionPushSchema>;
export const AttentionPhoneDataSchema = NotificationRuntimeIdentitySchema.extend({
  v: z.literal(1), notificationId: z.uuid(), target: AttentionPushSchema.shape.target,
}).strict();
export interface NotificationTransport {
  /** false signals a claim or expiry fence prevented the provider call. */
  send(notification: AttentionPush, canSend: () => Promise<boolean>): Promise<void | false>;
  /** Return only device hashes that need retry after a definitive ticket response. */
  dismiss?(deliveries: readonly NotificationDismissal[]): Promise<readonly string[]>;
}
/** Local capacity deferral is not a failed provider attempt. */
export class NotificationDeferredError extends Error {
  constructor(readonly retryAt: number) { super("Notification delivery deferred"); this.name = "NotificationDeferredError"; }
}
/** The delivery service refused this request for good (relay 4xx other than 429): never retried or sent another way. */
export class NotificationPermanentError extends Error {
  constructor() { super("Notification delivery refused"); this.name = "NotificationPermanentError"; }
}
/**
 * Expo `collapseId` (APNs `apns-collapse-id`, at most 64 bytes) shared by the direct and relay paths:
 * replies collapse per chat or thread, other kinds per event. Longer ids collapse by their SHA-256 hex.
 */
export function attentionCollapseKey(attention: Pick<AttentionPush, "id" | "kind" | "target">): string {
  if (attention.kind !== "reply_finished") return attention.id;
  const key = attention.target.type === "chat" ? attention.target.chatId : attention.target.threadId;
  return key.length <= 64 ? key : createHash("sha256").update(key).digest("hex");
}

/** The largest badge either phone path sends, matching the phone's own badge limit. */
export const MAX_PHONE_BADGE = 9_999;

/** The badge both phone paths send: a non-negative integer, capped at {@link MAX_PHONE_BADGE}. */
export function phoneBadge(badge: number): number {
  return Math.min(NotificationBadgeSchema.parse(badge), MAX_PHONE_BADGE);
}

/** Only an allowlisted request title may leave the VPS. Never tool args, descriptions, or bot previews. */
function safeTitle(value: string | undefined): string | undefined {
  if (!value || /(?:postgres|openai|anthropic|twilio|bearer\s|[\\/]|token\s*[=:]|password\s*[=:]|sk-|ghp_)/i.test(value)) return undefined;
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").replace(/[*_`#<>]/g, "").trim().slice(0, 180) || undefined;
}
const genericCopy: Record<AttentionPush["kind"], string> = {
  approval: "Your agent needs approval",
  question: "Your agent has a question",
  reply_finished: "Your agent finished a reply",
  run_failed: "Your agent couldn't finish a run",
  guardian_tip: "Matrix has a tip to help with setup",
};

export function attentionPush(event: NotificationEvent, request: NotificationWork, preferences: NotificationPreferences): AttentionPush {
  const preview = preferences.content.showPreview && (event.kind === "question" || event.kind === "reply_finished")
    ? safeTitle(request.preview) : undefined;
  return AttentionPushSchema.parse({ id: event.id, ownerId: event.owner_id, kind: event.kind, title: "Matrix OS",
    // Approval producers may include command/query arguments in their display title.
    body: preview ?? genericCopy[event.kind],
    target: event.thread_id === null ? { type: "chat", chatId: event.chat_id } : { type: "thread", threadId: event.thread_id },
    sound: preferences.content.sound,
    timeSensitive: event.urgency === "high" && preferences.content.timeSensitive, expiresAt: request.expiresAt.toISOString(),
  });
}
