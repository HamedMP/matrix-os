import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import { CanonicalChatMessageSchema } from "@matrix-os/contracts";
import type { GuardianVpsMessage } from "@matrix-os/contracts/onboarding-guardian";
import type { ChatDatabase } from "../chat/database.js";
import type { ChatRepository } from "../chat/repository.js";
import { jsonb, messageSearchText, type ChatOwner } from "../chat/records.js";
import { createNotificationRepository } from "../notifications/repository.js";
import { guardianTipNotification } from "../notifications/guardian-source.js";
import type { NotificationDatabase } from "../notifications/schema.js";
import type { GuardianLocalState, GuardianLocalStateDatabase } from "./local-state.js";

/**
 * Appends one Guardian tip to the owner's "Matrix Guardian" chat (spec 2711),
 * following the server-originated append in `chat/routine-receipt-repository.ts`.
 * The mirror check, the chat append, the notification and the counter bump
 * commit together or not at all.
 */

export const GUARDIAN_THREAD_TITLE = "Matrix Guardian";

export type GuardianDeliveryResult = "delivered" | "duplicate" | "refused";

type ThreadServices = Pick<ChatRepository, "withServerMessageAppend">;

/** The platform message ID maps to one chat message ID, so a retried delivery is found, never appended twice. */
export function guardianChatMessageId(guardianMessageId: string): string {
  return `msg_guardian_${guardianMessageId.slice("gmsg_".length)}`;
}

async function activeThread(trx: Transaction<ChatDatabase>, ownerId: string, chatId: string | null) {
  if (!chatId) return undefined;
  return trx.selectFrom("chats").select(["id", "revision"]).where("id", "=", chatId)
    .where("owner_type", "=", "personal").where("owner_id", "=", ownerId).where("lifecycle", "=", "active")
    .where("collaboration", "is", null).forNoKeyUpdate().executeTakeFirst();
}

export async function appendGuardianTip(input: {
  chats: ThreadServices;
  state: GuardianLocalState;
  ownerId: string;
  message: GuardianVpsMessage;
  now: Date;
}): Promise<GuardianDeliveryResult> {
  const owner: ChatOwner = { type: "personal", ownerId: input.ownerId };
  const messageId = guardianChatMessageId(input.message.id);
  return input.chats.withServerMessageAppend(async (executor, chats, publish) => {
    const trx = executor as Transaction<ChatDatabase>;
    const stateTrx = trx as unknown as Transaction<GuardianLocalStateDatabase>;
    await input.state.lockForDelivery(stateTrx);
    const existing = await trx.selectFrom("chat_messages").select("id").where("id", "=", messageId).executeTakeFirst();
    if (existing) return "duplicate";
    const slot = await input.state.reserveSlot(stateTrx, input.now);
    if (!slot) return "refused";

    let thread = await activeThread(trx, input.ownerId, slot.threadId);
    if (!thread) {
      // An archived or deleted Guardian chat is replaced, never revived.
      const suffix = randomUUID().replaceAll("-", "");
      const created = await chats.create(owner, {
        id: `chat_guardian_${suffix}`, clientRequestId: `req_guardian_${suffix}`, title: GUARDIAN_THREAD_TITLE,
      });
      await input.state.setThread(stateTrx, created.chat.id);
      thread = await activeThread(trx, input.ownerId, created.chat.id);
      if (!thread) throw new Error("Guardian thread unavailable");
    }

    const createdAt = input.now.toISOString();
    const latest = await trx.selectFrom("chat_messages").select((eb) => eb.fn.max<number>("seq").as("seq"))
      .where("chat_id", "=", thread.id).executeTakeFirst();
    const message = CanonicalChatMessageSchema.parse({
      id: messageId, chatId: thread.id, seq: Number(latest?.seq ?? 0) + 1, role: "assistant", state: "committed",
      purpose: "assistant", parts: [{ type: "text", text: input.message.text }], createdAt,
    });
    await trx.insertInto("chat_messages").values({
      id: message.id, chat_id: message.chatId, seq: message.seq, role: "assistant", purpose: "assistant", state: "committed",
      actor_id: null, run_id: null, turn_id: null, parts: jsonb(message.parts),
      byte_count: Buffer.byteLength(JSON.stringify(message)), search_text: messageSearchText(message), created_at: createdAt,
    }).execute();
    const revision = Number(thread.revision) + 1;
    await trx.updateTable("chats").set({
      revision, message_count: sql<number>`message_count+1`, last_message_preview: input.message.text.slice(0, 280),
      activity_at: createdAt, updated_at: createdAt,
    }).where("id", "=", thread.id).execute();
    await publish(owner, revision, message);
    await createNotificationRepository(trx as unknown as Kysely<NotificationDatabase>, input.ownerId).insert(
      guardianTipNotification({
        messageId: message.id, guardianMessageId: input.message.id, chatId: thread.id, messageSeq: message.seq,
        createdAt: input.now,
      }),
    );
    return "delivered";
  });
}
