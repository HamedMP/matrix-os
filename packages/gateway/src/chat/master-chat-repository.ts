import { createHash, randomUUID } from "node:crypto";
import { sql } from "kysely";
import { ChatMasterScopeSchema, masterChatTitle, splitMasterScope, type ChatMasterScope } from "@matrix-os/contracts";
import { ChatConflictError, ChatNotFoundError } from "./errors.js";
import type { ChatOwner, ChatRecord } from "./records.js";
import type { ChatRepository } from "./repository.js";

const MAX_MASTERS = 200;

/** The owner and scope Ensure serializes on. It never doubles as a create-request key, which clients also choose. */
function masterLockKey(owner: ChatOwner, scope: ChatMasterScope): string {
  return createHash("sha256").update(`${owner.type}\0${owner.ownerId}\0${scope}`).digest("hex");
}

export interface MasterChat { scope: ChatMasterScope; record: ChatRecord }

/**
 * Exactly one master chat per owner and scope (R11). Ensure is idempotent and never adopts a chat it did not create
 * for the scope: it serializes on the owner and scope, returns the scope's chat if one exists, and otherwise claims a
 * fresh chat id for the scope in one insert. Every concurrent caller reads the same claimed id and creates (or finds)
 * that chat under a request key derived from it, which no client knows before the chat exists. The partial unique
 * index on the scope backs this up.
 */
export class MasterChatRepository {
  constructor(private readonly chats: ChatRepository) {}

  async ensure(owner: ChatOwner, scopeInput: string): Promise<MasterChat> {
    const scope = ChatMasterScopeSchema.parse(scopeInput);
    const chatId = await this.chats.withTransaction(async (scoped) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext('chat_master_scope'), hashtext(${masterLockKey(owner, scope)}))`.execute(scoped.kysely);
      const existing = await sql<{ id: string }>`SELECT id FROM chats
        WHERE owner_type=${owner.type} AND owner_id=${owner.ownerId} AND master_scope=${scope}`.execute(scoped.kysely);
      if (existing.rows[0]) return existing.rows[0].id;
      // A fresh id per incarnation: a recreated master never matches the deletion receipt of the one before.
      const nonce = randomUUID().replaceAll("-", "");
      const claim = await sql<{ chat_id: string }>`INSERT INTO chat_master_claims (owner_type, owner_id, master_scope, chat_id)
        VALUES (${owner.type}, ${owner.ownerId}, ${scope}, ${`chat_master_${nonce}`})
        ON CONFLICT (owner_type, owner_id, master_scope) DO UPDATE SET chat_id = chat_master_claims.chat_id
        RETURNING chat_id`.execute(scoped.kysely);
      const id = claim.rows[0]!.chat_id;
      // A project's master chat belongs to that project, so turns get its default folder.
      const [kind, ref] = splitMasterScope(scope);
      const created = await scoped.create(owner, { id, clientRequestId: `req_${id}`,
        title: masterChatTitle(scope), ...(kind === "project" && ref ? { projectId: ref } : {}) });
      if (created.chat.id !== id) throw new ChatConflictError(id, created.chat.revision);
      const scopedRow = await sql`UPDATE chats SET master_scope=${scope}
        WHERE id=${id} AND (master_scope IS NULL OR master_scope=${scope}) RETURNING id`.execute(scoped.kysely);
      if (scopedRow.rows.length !== 1) throw new ChatConflictError(id, created.chat.revision);
      return id;
    });
    const record = await this.chats.get(owner, chatId);
    if (!record) throw new ChatNotFoundError(chatId);
    return { scope, record };
  }

  async list(owner: ChatOwner): Promise<MasterChat[]> {
    const rows = await sql<{ id: string; master_scope: string }>`SELECT id, master_scope FROM chats
      WHERE owner_type=${owner.type} AND owner_id=${owner.ownerId} AND master_scope IS NOT NULL
      ORDER BY created_at ASC LIMIT ${MAX_MASTERS}`.execute(this.chats.kysely);
    const masters: MasterChat[] = [];
    for (const row of rows.rows) {
      const record = await this.chats.get(owner, row.id);
      const scope = ChatMasterScopeSchema.safeParse(row.master_scope);
      if (record && scope.success) masters.push({ scope: scope.data, record });
    }
    return masters;
  }

  /** R11 / WS-14 `resolveDefaultMatrixChat`: the owner's global master chat, created on first use. */
  resolveDefault(owner: ChatOwner): Promise<MasterChat> {
    return this.ensure(owner, "global");
  }
}
