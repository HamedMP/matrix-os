import { createHash, randomUUID } from "node:crypto";
import { sql } from "kysely";
import { ChatMasterScopeSchema, masterChatTitle, splitMasterScope, type ChatMasterScope } from "@matrix-os/contracts";
import { ChatNotFoundError } from "./errors.js";
import type { ChatOwner, ChatRecord } from "./records.js";
import type { ChatRepository } from "./repository.js";

const MAX_MASTERS = 200;

/** Deterministic per owner and scope, so concurrent ensures converge on one create request. */
function masterKey(owner: ChatOwner, scope: ChatMasterScope): string {
  return createHash("sha256").update(`${owner.type}\0${owner.ownerId}\0${scope}`).digest("hex").slice(0, 40);
}

export interface MasterChat { scope: ChatMasterScope; record: ChatRecord }

/**
 * Exactly one master chat per owner and scope (R11). Ensure is idempotent: the chat insert is
 * `ON CONFLICT DO NOTHING` on the owner's create-request key, and the scope column is set in the same
 * transaction under the partial unique index, so two concurrent callers return the same row.
 */
export class MasterChatRepository {
  constructor(private readonly chats: ChatRepository) {}

  async ensure(owner: ChatOwner, scopeInput: string): Promise<MasterChat> {
    const scope = ChatMasterScopeSchema.parse(scopeInput);
    const key = masterKey(owner, scope);
    const chatId = await this.chats.withTransaction(async (scoped) => {
      const existing = await sql<{ id: string }>`SELECT id FROM chats
        WHERE owner_type=${owner.type} AND owner_id=${owner.ownerId} AND master_scope=${scope}`.execute(scoped.kysely);
      if (existing.rows[0]) return existing.rows[0].id;
      // A project's master chat belongs to that project, so turns get its default folder.
      const [kind, ref] = splitMasterScope(scope);
      // The request key coordinates concurrent ensures. Each new incarnation needs its own deletion identity.
      const created = await scoped.create(owner, { id: `chat_master_${randomUUID().replaceAll("-", "")}`, clientRequestId: `req_master_${key}`, title: masterChatTitle(scope),
        ...(kind === "project" && ref ? { projectId: ref } : {}) });
      await sql`UPDATE chats SET master_scope=${scope} WHERE id=${created.chat.id} AND master_scope IS NULL`.execute(scoped.kysely);
      return created.chat.id;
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
