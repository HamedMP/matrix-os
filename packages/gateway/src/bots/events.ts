/**
 * Bot state writes and their canonical Chat events commit together (spec
 * 536, contracts/chat-events.md). A write runs inside the chat repository's
 * transaction; events it publishes go to the chat outbox in that same
 * transaction and are delivered only after commit. Payloads carry IDs and
 * allowlisted state only; clients refetch details through authorized reads.
 */
import { sql } from "kysely";
import { hasNonPrivateChatScopeSql } from "../chat/private-routine-authority.js";
import { routineChatOriginForInteraction, type RoutineChatOrigin } from "./routine-chat-origin-map.js";
import type { BotInteractionRecord } from "./repositories/interactions.js";
import type { ChatRepository } from "../chat/repository.js";
import { ownerBotExecutor } from "./instantiation.js";
import { BotStateError, type BotExecutor } from "./repositories/shared.js";

export type BotChatEventType =
  | "bot.created"
  | "interaction.requested"
  | "interaction.resolved"
  | "bot.task.updated"
  | "bot.authority.changed"
  | "bot.memory.remembered";

export interface BotStateTransaction {
  db: BotExecutor;
  /** Supplied only by the source Chat decision service after browser-proof verification. */
  routineOriginDecision?: { sourceChatId: string; interactionId: string };
  /** Queues an event for the owner's chat; it is delivered only if the transaction commits. */
  publish(chatId: string, eventType: BotChatEventType, payload: Record<string, string | number | boolean | null>): Promise<void>;
}

export type BotStateTransactions = <T>(ownerId: string, work: (tx: BotStateTransaction) => Promise<T>) => Promise<T>;

export function createBotStateTransactions(chats: Pick<ChatRepository, "withTransaction">): BotStateTransactions {
  return (ownerId, work) => chats.withTransaction(async (repository) => {
    const db = ownerBotExecutor(repository.kysely);
    const owner = { type: "personal" as const, ownerId };
    return work({
      db,
      async publish(chatId, eventType, payload) {
        // Bot events carry the chat's current revision; they do not change the chat itself.
        const chat = await db.selectFrom("chats").select("revision")
          .where("id", "=", chatId).where("owner_type", "=", "personal").where("owner_id", "=", ownerId)
          .executeTakeFirst();
        if (!chat) throw new BotStateError("not_found");
        await repository.appendOutboxEvent(owner, chatId, Number(chat.revision), eventType, payload);
      },
    });
  });
}

/** Notify the original private Chat using only its own ID. The authorized GET
 * still decides which approval, if any, is visible. */
export async function publishRoutineOriginApprovalChange(
  tx: BotStateTransaction, origin: RoutineChatOrigin | undefined, eventType: "interaction.requested" | "interaction.resolved",
): Promise<void> {
  if (!origin || origin.sourceChatId === origin.canonicalChatId) return;
  const { ownerId, sourceChatId } = origin;
  const source = await tx.db.selectFrom("chats").select("id")
    .where("owner_type", "=", "personal").where("owner_id", "=", ownerId).where("id", "=", sourceChatId)
    .where("lifecycle", "=", "active").where("collaboration", "is", null)
    .where(sql<boolean>`NOT ${hasNonPrivateChatScopeSql(sql.val("personal"), sql.val(ownerId), sql.val(sourceChatId))}`)
    .executeTakeFirst();
  if (source) await tx.publish(sourceChatId, eventType, { chatId: sourceChatId });
}

export async function publishBotInteractionResolved(tx: BotStateTransaction, interaction: BotInteractionRecord): Promise<void> {
  const { chatId, interactionId, status, revision } = interaction;
  await tx.publish(chatId, "interaction.resolved", { interactionId, chatId, status, revision });
  if (interaction.kind === "approval" && interaction.payload.tool === "routine.activate") {
    await publishRoutineOriginApprovalChange(tx, await routineChatOriginForInteraction(tx.db, interaction), "interaction.resolved");
  }
}
