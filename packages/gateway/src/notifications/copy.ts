import { z } from "zod/v4";
import { CanonicalChatIdSchema, NotificationRuntimeIdentitySchema, ThreadIdSchema, type NotificationPreferences } from "@matrix-os/contracts";
import type { NotificationEvent, NotificationWork } from "./repository.js";
import type { NotificationDismissal } from "./dismissal-worker.js";

export const AttentionPushSchema = z.object({
  id: z.uuid(), ownerId: z.string().min(1).max(128), kind: z.enum(["approval", "question", "reply_finished", "run_failed"]),
  title: z.string().max(80), body: z.string().max(180),
  target: z.discriminatedUnion("type", [
    z.object({ type: z.literal("chat"), chatId: CanonicalChatIdSchema }).strict(),
    z.object({ type: z.literal("thread"), threadId: ThreadIdSchema }).strict(),
    /** Spec 2782 INB-10: an agent inbox item; `approvalId` lets WS-17 offer Approve/Deny. */
    z.object({ type: z.literal("agent_item"), itemId: z.uuid(), approvalId: z.uuid().optional() }).strict(),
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
};

export function attentionPush(event: NotificationEvent, request: NotificationWork, preferences: NotificationPreferences): AttentionPush {
  const preview = preferences.content.showPreview && (event.kind === "question" || event.kind === "reply_finished")
    ? safeTitle(request.preview) : undefined;
  return AttentionPushSchema.parse({ id: event.id, ownerId: event.owner_id, kind: event.kind, title: "Matrix OS",
    // Approval producers may include command/query arguments in their display title.
    body: preview ?? genericCopy[event.kind],
    target: event.source === "agents" && event.agent_item_id
      ? { type: "agent_item", itemId: event.agent_item_id, ...("approvalId" in request && request.approvalId ? { approvalId: request.approvalId } : {}) }
      : event.thread_id === null ? { type: "chat", chatId: event.chat_id } : { type: "thread", threadId: event.thread_id },
    sound: preferences.content.sound,
    timeSensitive: event.urgency === "high" && preferences.content.timeSensitive, expiresAt: request.expiresAt.toISOString(),
  });
}
