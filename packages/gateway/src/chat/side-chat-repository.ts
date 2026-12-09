import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import { boundedProvenanceTransaction } from "../google-data/provenance/transaction.js";
import { hasGoogleContextMarker, lockGoogleContexts } from "../google-data/runtime/contexts-schema.js";
import { z } from "zod/v4";
import { CanonicalChatIdSchema, CanonicalChatRequestIdSchema, CanonicalOwnerScopeSchema } from "@matrix-os/contracts";
import type { ChatDatabase } from "./database.js";
import type { ChatOwner } from "./records.js";
import { messageSearchText, toMessage, visibleChatMessagePredicate } from "./records.js";
import { redactAssistantCredentials } from "./safe-activity-projection.js";

export const SideChatTextSchema = z.string().trim().min(1).max(8_000);
export type SideChatMessage = { seq: number; role: "user" | "assistant"; content: string; createdAt: string };
export type SideChatSnapshot = { threadId: string | null; messages: SideChatMessage[]; forkedFrom?: { seq: number; turn: number } };
export class SideChatNotFoundError extends Error { constructor() { super("Side chat not found"); this.name = "SideChatNotFoundError"; } }
export class SideChatBusyError extends Error { constructor() { super("Side chat is busy"); this.name = "SideChatBusyError"; } }

function asIso(value: string | Date): string { return new Date(value).toISOString(); }

/** Owner-scoped side transcript. It is separate from canonical Chat navigation and execution. */
export class SideChatRepository {
  constructor(private readonly db: Kysely<ChatDatabase>) {}

  private async ownedChat(ownerInput: ChatOwner, chatIdInput: string) {
    const owner = CanonicalOwnerScopeSchema.parse(ownerInput);
    const chatId = CanonicalChatIdSchema.parse(chatIdInput);
    const chat = await this.db.selectFrom("chats").select("id")
      .where("id", "=", chatId).where("owner_type", "=", owner.type).where("owner_id", "=", owner.ownerId)
      .executeTakeFirst();
    if (!chat) throw new SideChatNotFoundError();
    return { owner, chatId };
  }

  private withOrdinaryParent<T>(owner: ChatOwner, chatId: string, work: (tx: Transaction<ChatDatabase>) => Promise<T>) {
    return boundedProvenanceTransaction(this.db, async tx => {
      await lockGoogleContexts(tx);
      if (await hasGoogleContextMarker(tx, owner.ownerId, chatId)) throw new SideChatNotFoundError();
      return work(tx);
    });
  }

  /**
   * `forkedFromMessageId`: a message id anchors the side chat at that message, `null` anchors it at the whole
   * chat, and leaving it out keeps the current anchor.
   */
  async create(ownerInput: ChatOwner, chatIdInput: string, options: { forkedFromMessageId?: string | null } = {}): Promise<SideChatSnapshot> {
    const { owner, chatId } = await this.ownedChat(ownerInput, chatIdInput);
    await this.withOrdinaryParent(owner, chatId, async tx => {
      // WS-5 A5: "Fork side chat" cuts the main chat context at a committed, visible message of this chat.
      const forkedFromSeq = options.forkedFromMessageId == null ? null : await (async () => {
        const row = await sql<{ seq: string }>`SELECT seq::text AS seq FROM chat_messages
          WHERE chat_id=${chatId} AND id=${options.forkedFromMessageId} AND state='committed' AND rewound_by IS NULL`.execute(tx);
        if (!row.rows[0]) throw new SideChatNotFoundError();
        return Number(row.rows[0].seq);
      })();
      await tx.insertInto("chat_side_threads").values({
        id: `side_${randomUUID().replaceAll("-", "")}`, chat_id: chatId,
        owner_type: owner.type, owner_id: owner.ownerId, active_request_id: null, busy_until: null,
        created_at: new Date(), updated_at: new Date(),
      }).onConflict(oc => oc.column("chat_id").doNothing()).execute();
      if (options.forkedFromMessageId !== undefined) {
        // Each anchor has its own side conversation: moving the anchor selects another one and deletes nothing.
        // Refused while an answer is in flight, so a late answer cannot land under an anchor it was not written for.
        const moved = await sql<{ id: string; busy: boolean }>`UPDATE chat_side_threads SET forked_from_seq=${forkedFromSeq}, updated_at=now()
          WHERE chat_id=${chatId} AND forked_from_seq IS DISTINCT FROM ${forkedFromSeq}
          RETURNING id, (busy_until IS NOT NULL AND busy_until > now()) AS busy`.execute(tx);
        if (moved.rows[0]?.busy) throw new SideChatBusyError();
      }
    });
    return this.read(owner, chatId);
  }

  /** Only the messages asked under the thread's current anchor. */
  private currentAnchor(threadId: string) {
    return sql<boolean>`chat_side_messages.forked_from_seq IS NOT DISTINCT FROM
      (SELECT t.forked_from_seq FROM chat_side_threads t WHERE t.id = ${threadId})`;
  }

  /** The fork point and its user-turn number ("forked from turn N"), or undefined for a whole-chat side chat. */
  private async forkPoint(tx: Transaction<ChatDatabase>, chatId: string): Promise<{ seq: number; turn: number } | undefined> {
    const row = await sql<{ seq: string | null; turn: string }>`SELECT t.forked_from_seq::text AS seq,
        (SELECT count(*) FROM chat_messages m WHERE m.chat_id = t.chat_id AND m.role = 'user' AND m.state = 'committed'
          AND m.rewound_by IS NULL AND m.seq <= t.forked_from_seq)::text AS turn
      FROM chat_side_threads t WHERE t.chat_id = ${chatId}`.execute(tx);
    const value = row.rows[0];
    if (!value?.seq) return undefined;
    return { seq: Number(value.seq), turn: Math.max(1, Number(value.turn)) };
  }

  async read(ownerInput: ChatOwner, chatIdInput: string): Promise<SideChatSnapshot> {
    const { owner, chatId } = await this.ownedChat(ownerInput, chatIdInput);
    return boundedProvenanceTransaction(this.db, async tx => {
      await lockGoogleContexts(tx);
      const marker = await hasGoogleContextMarker(tx, owner.ownerId, chatId)
        ? (await sql<{ cutoff: string }>`SELECT ordinary_side_answer_seq::text AS cutoff FROM google_context_markers
            WHERE owner_id=${owner.ownerId} AND chat_id=${chatId}`.execute(tx)).rows[0] ?? { cutoff: "0" }
        : undefined;
      const thread = await tx.selectFrom("chat_side_threads").select("id")
        .where("chat_id", "=", chatId).where("owner_type", "=", owner.type).where("owner_id", "=", owner.ownerId)
        .executeTakeFirst();
      if (!thread) return { threadId: null, messages: [] };
      const forkedFrom = await this.forkPoint(tx, chatId);
      const rows = await tx.selectFrom("chat_side_messages")
        .select(["seq", "role", "content", "created_at"])
        .where("thread_id", "=", thread.id).where(this.currentAnchor(thread.id)).$if(marker !== undefined, query => query.where(
          sql<boolean>`(role='user' OR seq<=${marker!.cutoff}::bigint)`))
        .orderBy("seq", "desc").limit(200).execute();
      return { threadId: thread.id, messages: rows.reverse().map(row => ({
        seq: Number(row.seq), role: row.role, content: row.content, createdAt: asIso(row.created_at),
      })), ...(forkedFrom ? { forkedFrom } : {}) };
    });
  }

  async ask(ownerInput: ChatOwner, chatIdInput: string, requestInput: { clientRequestId: string; text: string },
    generate: (prompt: string, signal: AbortSignal) => Promise<{ text: string }>): Promise<SideChatSnapshot> {
    const { owner, chatId } = await this.ownedChat(ownerInput, chatIdInput);
    const request = { clientRequestId: CanonicalChatRequestIdSchema.parse(requestInput.clientRequestId), text: SideChatTextSchema.parse(requestInput.text) };
    const thread = await this.withOrdinaryParent(owner, chatId, tx => tx.selectFrom("chat_side_threads").select("id")
      .where("chat_id", "=", chatId).where("owner_type", "=", owner.type).where("owner_id", "=", owner.ownerId)
      .executeTakeFirst());
    if (!thread) throw new SideChatNotFoundError();
    const prior = await this.db.selectFrom("chat_side_messages").select("seq")
      .where("thread_id", "=", thread.id).where("client_request_id", "=", request.clientRequestId)
      .where("role", "=", "assistant").executeTakeFirst();
    if (prior) return this.read(owner, chatId);
    const locked = await this.db.updateTable("chat_side_threads")
      .set({ active_request_id: request.clientRequestId, busy_until: new Date(Date.now() + 120_000), updated_at: new Date() })
      .where("id", "=", thread.id).where(eb => eb.or([eb("busy_until", "is", null), eb("busy_until", "<", new Date())]))
      .returning("id").executeTakeFirst();
    if (!locked) throw new SideChatBusyError();
    try {
      // A retry may have read before the first request committed, then acquired
      // this lease after it completed. Check again before a paid model call.
      const completed = await this.db.selectFrom("chat_side_messages").select("seq")
        .where("thread_id", "=", thread.id).where("client_request_id", "=", request.clientRequestId)
        .where("role", "=", "assistant").executeTakeFirst();
      if (completed) return this.read(owner, chatId);
      // Capture only unmarked history while the provenance fence is held.
      const { mainRows, sideRows } = await this.withOrdinaryParent(owner, chatId, async tx => {
        const forkedFrom = await this.forkPoint(tx, chatId);
        const mainRows = await tx.selectFrom("chat_messages").selectAll().where("chat_id", "=", chatId)
          .where("state", "=", "committed").where("role", "in", ["user", "assistant"])
          .where(visibleChatMessagePredicate())
          .$if(forkedFrom !== undefined, query => query.where("seq", "<=", forkedFrom!.seq))
          .orderBy("seq", "desc").limit(50).execute();
        const sideRows = await tx.selectFrom("chat_side_messages").select(["role", "content"])
          .where("thread_id", "=", thread.id).where(this.currentAnchor(thread.id)).orderBy("seq", "desc").limit(40).execute();
        return { mainRows, sideRows };
      });
      const main = mainRows.reverse().map(row => {
        const content = messageSearchText(toMessage(row)).slice(0, 2_000);
        return `${row.role}: ${row.role === "assistant" ? redactAssistantCredentials(content) : content}`;
      });
      const side = sideRows.reverse().map(row => `${row.role}: ${row.content.slice(0, 2_000)}`);
      const prompt = [
        "You are a read-only side chat. Answer the user's question using the supplied main chat and side chat context. Never claim to have edited files or sent messages to the main chat.",
        "Main chat (latest committed messages):", main.join("\n\n").slice(-32_000),
        "Side chat:", side.join("\n\n").slice(-16_000),
        `user: ${request.text}`,
      ].join("\n\n");
      const generated = await generate(prompt, AbortSignal.timeout(90_000));
      const answer = z.string().min(1).max(64_000).parse(generated.text);
      await this.withOrdinaryParent(owner, chatId, async trx => {
        const current = await trx.selectFrom("chat_side_threads").select("active_request_id")
          .where("id", "=", thread.id).forUpdate().executeTakeFirst();
        if (current?.active_request_id !== request.clientRequestId) throw new SideChatBusyError();
        const latest = await trx.selectFrom("chat_side_messages").select("seq")
          .where("thread_id", "=", thread.id).orderBy("seq", "desc").limit(1).executeTakeFirst();
        const seq = Number(latest?.seq ?? 0) + 1;
        // The thread row is locked and the anchor cannot move while this request holds the lease.
        const anchor = sql<string | null>`(SELECT t.forked_from_seq FROM chat_side_threads t WHERE t.id = ${thread.id})`;
        await trx.insertInto("chat_side_messages").values([
          { thread_id: thread.id, seq, role: "user", content: request.text, client_request_id: request.clientRequestId, created_at: new Date(), forked_from_seq: anchor },
          { thread_id: thread.id, seq: seq + 1, role: "assistant", content: answer, client_request_id: request.clientRequestId, created_at: new Date(), forked_from_seq: anchor },
        ]).execute();
        await trx.updateTable("chat_side_threads").set({ active_request_id: null, busy_until: null, updated_at: new Date() })
          .where("id", "=", thread.id).execute();
      });
      return this.read(owner, chatId);
    } finally {
      // A failed provider call must not strand the side chat until lease expiry.
      await this.db.updateTable("chat_side_threads").set({ active_request_id: null, busy_until: null })
        .where("id", "=", thread.id).where("active_request_id", "=", request.clientRequestId).execute();
    }
  }
}
