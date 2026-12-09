import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import {
  CanonicalChatIdSchema, CanonicalChatModelSelectionSchema, CanonicalForkChatRequestSchema, FORK_MAX_MESSAGES,
  FORK_MAX_PART_BYTES, forkChatTitle, type CanonicalForkChatRequest,
} from "@matrix-os/contracts";
import { hasGoogleContextMarker, lockGoogleContexts } from "../google-data/runtime/contexts-schema.js";
import type { ChatDatabase } from "./database.js";
import { ChatNotFoundError } from "./errors.js";
import { jsonb, visibleChatMessagePredicate, type ChatOwner, type ChatRecord } from "./records.js";
import type { ChatRepository } from "./repository.js";

export class ChatForkTooLargeError extends Error {
  constructor() { super("Fork too large"); this.name = "ChatForkTooLargeError"; }
}
/** The cut message does not exist, is not committed, or was rewound. */
export class ChatForkTargetError extends Error {
  constructor() { super("Fork target unavailable"); this.name = "ChatForkTargetError"; }
}

/** The parent holds Google-sourced context; a copy would escape its revocation and retention records. */
export class ChatForkGoogleContextError extends Error {
  constructor() { super("Fork unavailable for Google context"); this.name = "ChatForkGoogleContextError"; }
}

export interface ChatForkResult {
  record: ChatRecord;
  parent: { chatId: string; title: string };
  copiedMessages: number;
}

interface SourceMessage {
  id: string; seq: string; role: string; turn_id: string | null; purpose: string; actor_id: string | null;
  parts: unknown; byte_count: number; search_text: string; created_at: string | Date;
}

const newId = (prefix: string) => `${prefix}${randomUUID().replaceAll("-", "")}`;
const iso = (value: string | Date) => new Date(value).toISOString();

/** True when `rewound_by` exists (Stack A2 bootstrap); fork copies only messages that are still visible. */
async function hasRewoundColumn(tx: Transaction<ChatDatabase>): Promise<boolean> {
  const rows = await sql<{ present: boolean }>`SELECT EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_name='chat_messages' AND column_name='rewound_by' AND table_schema=current_schema()) AS present`.execute(tx);
  return rows.rows[0]?.present === true;
}

/**
 * R1: fork a chat at a committed message into a new private chat owned by the caller. One transaction:
 * the parent is only read, never written. Idempotent by the caller's `clientRequestId`. Credentials,
 * runs, run events, approvals and attachments rows are not copied.
 */
export class ChatForkRepository {
  constructor(private readonly chats: ChatRepository) {}

  async fork(forker: ChatOwner, parentChatIdInput: string, requestInput: CanonicalForkChatRequest): Promise<ChatForkResult> {
    const parentChatId = CanonicalChatIdSchema.parse(parentChatIdInput);
    const request = CanonicalForkChatRequestSchema.parse(requestInput);
    const result = await this.chats.withTransaction(async (scoped) => {
      const tx = scoped.kysely as Transaction<ChatDatabase>;
      await sql`SET LOCAL statement_timeout = '5s'`.execute(tx);
      const parent = await sql<{
        id: string; owner_type: ChatOwner["type"]; owner_id: string; project_id: string | null; title: string; current_selection: unknown;
      }>`SELECT c.id, c.owner_type, c.owner_id, c.project_id, c.title, c.current_selection
        FROM chats c WHERE c.id=${parentChatId} AND (
          (c.owner_type=${forker.type} AND c.owner_id=${forker.ownerId})
          OR EXISTS (SELECT 1 FROM chat_members m WHERE m.chat_id=c.id AND m.principal_id=${forker.ownerId}))`.execute(tx);
      const parentRow = parent.rows[0];
      if (!parentRow) throw new ChatNotFoundError(parentChatId);
      await lockGoogleContexts(tx);
      if (await hasGoogleContextMarker(tx, parentRow.owner_id, parentChatId)) throw new ChatForkGoogleContextError();

      // A fork keeps the parent's project and saved worktree when the forker still has access in the same scope.
      const sameOwner = parentRow.owner_type === forker.type && parentRow.owner_id === forker.ownerId;
      const projectId = sameOwner && parentRow.project_id && await scoped.canAccessProject(forker, parentRow.project_id)
        ? parentRow.project_id : undefined;
      const executionDefault = projectId ? await scoped.getExecutionDefault(forker, parentChatId) : null;
      const created = await scoped.create(forker, {
        id: newId("chat_"),
        clientRequestId: request.clientRequestId,
        title: request.title ?? forkChatTitle(parentRow.title),
        ...(projectId ? { projectId } : {}),
        ...(executionDefault ? { defaultWorktreeId: executionDefault.worktreeId } : {}),
      });
      if (created.chat.forkProvenance || created.chat.revision > 0) {
        // A retried request: the first attempt committed the whole fork.
        return { chatId: created.chat.id, copied: Number(created.chat.messageCount ?? 0) };
      }

      const rewoundFilter = (await hasRewoundColumn(tx)) ? sql`AND rewound_by IS NULL` : sql``;
      const cut = await sql<{ seq: string }>`SELECT seq::text AS seq FROM chat_messages
        WHERE chat_id=${parentChatId} AND id=${request.throughMessageId} AND state='committed' ${rewoundFilter}`.execute(tx);
      if (!cut.rows[0]) throw new ChatForkTargetError();
      const totals = await sql<{ count: string; bytes: string }>`SELECT count(*)::text AS count, COALESCE(sum(byte_count),0)::text AS bytes
        FROM chat_messages WHERE chat_id=${parentChatId} AND state='committed' AND seq <= ${cut.rows[0].seq}::bigint
        ${rewoundFilter} AND ${visibleChatMessagePredicate()}`.execute(tx);
      if (Number(totals.rows[0]?.count) > FORK_MAX_MESSAGES || Number(totals.rows[0]?.bytes) > FORK_MAX_PART_BYTES) {
        throw new ChatForkTooLargeError();
      }
      const copied = await this.copyMessages(tx, parentChatId, created.chat.id, cut.rows[0].seq, rewoundFilter, forker);
      const selection = request.selection ?? CanonicalChatModelSelectionSchema.safeParse(parseJsonValue(parentRow.current_selection)).data;
      await sql`UPDATE chats SET
          fork_provenance=${jsonb({ parentChatId, throughMessageId: request.throughMessageId })},
          message_count=${copied.count}, last_message_preview=${copied.preview},
          current_selection=${selection ? jsonb(selection) : null},
          revision=revision+1, updated_at=now()
        WHERE id=${created.chat.id}`.execute(tx);
      await sql`UPDATE chat_user_state SET read_through_seq=${copied.count} WHERE chat_id=${created.chat.id} AND principal_id=${forker.ownerId}`.execute(tx);
      await scoped.appendOutboxEvent(forker, created.chat.id, created.chat.revision + 1, "chat.updated", { forkedFrom: parentChatId });
      return { chatId: created.chat.id, copied: copied.count };
    });
    const record = await this.chats.get(forker, result.chatId);
    if (!record) throw new ChatNotFoundError(result.chatId);
    const parentTitle = record.chat.forkProvenance ? await this.parentTitle(record.chat.forkProvenance.parentChatId) : "";
    return { record, parent: { chatId: parentChatId, title: parentTitle }, copiedMessages: result.copied };
  }

  private async parentTitle(chatId: string): Promise<string> {
    const row = await this.chats.kysely.selectFrom("chats").select("title").where("id", "=", chatId).executeTakeFirst();
    return row?.title ?? "";
  }

  private async copyMessages(tx: Kysely<ChatDatabase>, parentChatId: string, chatId: string, throughSeq: string,
    rewoundFilter: ReturnType<typeof sql>, forker: ChatOwner): Promise<{ count: number; preview: string | null }> {
    const rows = await sql<SourceMessage>`SELECT id, seq::text AS seq, role, turn_id, purpose, actor_id, parts, byte_count, search_text, created_at
      FROM chat_messages WHERE chat_id=${parentChatId} AND state='committed' AND seq <= ${throughSeq}::bigint
      ${rewoundFilter} AND ${visibleChatMessagePredicate()} ORDER BY chat_messages.seq ASC`.execute(tx);
    const turnIds = new Map<string, string>();
    const turns: Array<{ id: string; inputMessageId: string; baseSeq: number; createdAt: string; updatedAt: string }> = [];
    const messages = rows.rows.map((row, index) => {
      const id = newId("msg_");
      const seq = index + 1;
      let turnId: string | null = null;
      if (row.turn_id) {
        const existing = turnIds.get(row.turn_id);
        if (existing) {
          turnId = existing;
          const turn = turns.find((t) => t.id === existing);
          if (turn) turn.updatedAt = iso(row.created_at);
        } else {
          turnId = newId("cturn_");
          turnIds.set(row.turn_id, turnId);
          turns.push({ id: turnId, inputMessageId: id, baseSeq: seq - 1, createdAt: iso(row.created_at), updatedAt: iso(row.created_at) });
        }
      }
      return {
        id, chat_id: chatId, seq, role: row.role, state: "committed", purpose: row.purpose,
        turn_id: turnId, run_id: null, actor_id: row.role === "user" ? (row.actor_id ?? forker.ownerId) : row.actor_id,
        parts: jsonb(parseJsonValue(row.parts)), byte_count: row.byte_count, search_text: row.search_text,
        created_at: iso(row.created_at),
      };
    });
    for (let offset = 0; offset < messages.length; offset += 100) {
      await tx.insertInto("chat_messages").values(messages.slice(offset, offset + 100) as never).execute();
    }
    for (let offset = 0; offset < turns.length; offset += 100) {
      await tx.insertInto("chat_turns").values(turns.slice(offset, offset + 100).map((turn) => ({
        id: turn.id, chat_id: chatId, client_request_id: `req_fork_${turn.id.slice("cturn_".length)}`,
        base_message_seq: turn.baseSeq, input_message_id: turn.inputMessageId, status: "completed" as const,
        created_at: turn.createdAt, updated_at: turn.updatedAt,
      }))).execute();
    }
    const last = rows.rows.at(-1);
    return { count: messages.length, preview: last ? last.search_text.slice(0, 280) || null : null };
  }
}

function parseJsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch (error: unknown) {
    console.warn("[chat/fork] Stored JSON unreadable:", error instanceof Error ? error.name : "UnknownError");
    return undefined;
  }
}
