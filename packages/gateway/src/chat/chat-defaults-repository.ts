import { sql, type Kysely, type QueryExecutorProvider } from "kysely";
import {
  CHAT_DEFAULTS_MAX_PROJECTS, ChatDefaultSelectionSchema, ChatDefaultsProjectIdSchema, ChatProjectDefaultSchema,
  type ChatDefaults, type ChatDefaultSelection, type ChatProjectDefault, type ChatProjectDefaultSource, type UpdateChatDefaultRequest,
} from "@matrix-os/contracts";
import type { ChatOwner } from "./records.js";
import { ws5GateEnabled } from "./ws5-gates.js";

/**
 * Owner-scoped Chat defaults (WS-5, D61). `chat_default_records` holds the owner's revision and New chats default;
 * `chat_project_defaults` holds per-project entries. Every write takes the owner row's lock through the revision
 * UPDATE, so writes for one owner are serialized and the revision covers the whole record.
 */
export async function bootstrapChatDefaults<Database>(db: Kysely<Database>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS chat_default_records (
      owner_type TEXT NOT NULL CHECK (owner_type IN ('personal', 'organization')),
      owner_id TEXT NOT NULL,
      revision BIGINT NOT NULL DEFAULT 0 CHECK (revision >= 0),
      new_chat JSONB CHECK (new_chat IS NULL OR octet_length(new_chat::text) <= 16384),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (owner_type, owner_id)
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS chat_project_defaults (
      owner_type TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      selection JSONB NOT NULL CHECK (octet_length(selection::text) <= 16384),
      source TEXT NOT NULL CHECK (source IN ('setting', 'recall')),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (owner_type, owner_id, project_id),
      FOREIGN KEY (owner_type, owner_id) REFERENCES chat_default_records(owner_type, owner_id) ON DELETE CASCADE
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_chat_project_defaults_recall
    ON chat_project_defaults(owner_type, owner_id, updated_at, project_id) WHERE source = 'recall'`.execute(db);
}

export class ChatDefaultsConflictError extends Error {
  constructor(readonly currentRevision: number) { super("Chat defaults conflict"); this.name = "ChatDefaultsConflictError"; }
}

/** Every project entry is a Settings value, so none can be evicted for a new one. */
export class ChatDefaultsLimitError extends Error {
  constructor() { super("Chat defaults limit"); this.name = "ChatDefaultsLimitError"; }
}

const json = (value: unknown) => sql`${JSON.stringify(value)}::jsonb`;

async function ensureRecord(db: QueryExecutorProvider, owner: ChatOwner): Promise<void> {
  await sql`INSERT INTO chat_default_records (owner_type, owner_id) VALUES (${owner.type}, ${owner.ownerId})
    ON CONFLICT (owner_type, owner_id) DO NOTHING`.execute(db);
}

/** Optimistic concurrency in the write itself: only the row still at `baseRevision` moves on. */
async function claimRevision(db: QueryExecutorProvider, owner: ChatOwner, baseRevision: number, newChat?: ChatDefaultSelection | null) {
  await ensureRecord(db, owner);
  const claimed = await sql<{ revision: string }>`UPDATE chat_default_records
    SET revision = revision + 1, updated_at = now()${newChat === undefined ? sql`` : sql`, new_chat = ${newChat === null ? null : json(newChat)}`}
    WHERE owner_type = ${owner.type} AND owner_id = ${owner.ownerId} AND revision = ${baseRevision}
    RETURNING revision`.execute(db);
  if (claimed.rows[0]) return;
  const current = await sql<{ revision: string }>`SELECT revision FROM chat_default_records
    WHERE owner_type = ${owner.type} AND owner_id = ${owner.ownerId}`.execute(db);
  throw new ChatDefaultsConflictError(Number(current.rows[0]?.revision ?? 0));
}

/**
 * Make room for a new project entry by evicting the oldest recalls. False when the owner is at the cap and too few
 * recalls remain: Settings values are never evicted. The caller holds the owner row lock.
 */
async function makeRoom(db: QueryExecutorProvider, owner: ChatOwner, projectId: string): Promise<boolean> {
  const existing = await sql`SELECT 1 FROM chat_project_defaults
    WHERE owner_type = ${owner.type} AND owner_id = ${owner.ownerId} AND project_id = ${projectId}`.execute(db);
  if (existing.rows.length > 0) return true;
  const counted = await sql<{ count: number }>`SELECT count(*)::int AS count FROM chat_project_defaults
    WHERE owner_type = ${owner.type} AND owner_id = ${owner.ownerId}`.execute(db);
  const excess = (counted.rows[0]?.count ?? 0) - CHAT_DEFAULTS_MAX_PROJECTS + 1;
  if (excess <= 0) return true;
  const evicted = await sql`DELETE FROM chat_project_defaults
    WHERE owner_type = ${owner.type} AND owner_id = ${owner.ownerId} AND project_id IN (
      SELECT project_id FROM chat_project_defaults
      WHERE owner_type = ${owner.type} AND owner_id = ${owner.ownerId} AND source = 'recall'
      ORDER BY updated_at ASC, project_id ASC LIMIT ${excess})
    RETURNING project_id`.execute(db);
  return evicted.rows.length >= excess;
}

async function upsertProject(db: QueryExecutorProvider, owner: ChatOwner, projectId: string,
  selection: ChatDefaultSelection, source: ChatProjectDefaultSource): Promise<void> {
  await sql`INSERT INTO chat_project_defaults (owner_type, owner_id, project_id, selection, source)
    VALUES (${owner.type}, ${owner.ownerId}, ${projectId}, ${json(selection)}, ${source})
    ON CONFLICT (owner_type, owner_id, project_id) DO UPDATE
      SET selection = EXCLUDED.selection, source = EXCLUDED.source, updated_at = now()`.execute(db);
}

export interface ProjectRecallInput {
  chatId: string;
  turnId: string;
  projectId: string | null;
  selection: unknown;
  interactionMode: string;
  permissionMode: string;
}

/**
 * First-turn recall. Runs inside the turn-admission transaction, after the turn row is written: when this is the
 * chat's first turn in a project without a Settings value, the chat's selection becomes the project's recall. It
 * never touches the chat. A savepoint keeps a failed recall from failing the turn while staying atomic with it.
 */
export async function recordProjectRecall(db: QueryExecutorProvider, owner: ChatOwner, input: ProjectRecallInput,
  env: Readonly<Record<string, string | undefined>> = process.env): Promise<void> {
  if (!input.projectId || !ws5GateEnabled("studio_v2_chat", env)) return;
  const projectId = ChatDefaultsProjectIdSchema.safeParse(input.projectId);
  const selection = ChatDefaultSelectionSchema.safeParse({
    ...(typeof input.selection === "object" && input.selection !== null ? input.selection : {}),
    interactionMode: input.interactionMode, permissionMode: input.permissionMode,
  });
  if (!projectId.success || !selection.success) return;
  const earlier = await sql`SELECT 1 FROM chat_turns WHERE chat_id = ${input.chatId} AND id <> ${input.turnId} LIMIT 1`.execute(db);
  if (earlier.rows.length > 0) return;
  await sql`SAVEPOINT chat_defaults_recall`.execute(db);
  try {
    await ensureRecord(db, owner);
    await sql`SELECT revision FROM chat_default_records
      WHERE owner_type = ${owner.type} AND owner_id = ${owner.ownerId} FOR UPDATE`.execute(db);
    const current = await sql<{ source: string }>`SELECT source FROM chat_project_defaults
      WHERE owner_type = ${owner.type} AND owner_id = ${owner.ownerId} AND project_id = ${projectId.data}`.execute(db);
    if (current.rows[0]?.source !== "setting" && await makeRoom(db, owner, projectId.data)) {
      await upsertProject(db, owner, projectId.data, selection.data, "recall");
      await sql`UPDATE chat_default_records SET revision = revision + 1, updated_at = now()
        WHERE owner_type = ${owner.type} AND owner_id = ${owner.ownerId}`.execute(db);
    }
    await sql`RELEASE SAVEPOINT chat_defaults_recall`.execute(db);
  } catch (error: unknown) {
    console.warn("[chat/defaults] Project recall skipped:", error instanceof Error ? error.name : "UnknownError");
    await sql`ROLLBACK TO SAVEPOINT chat_defaults_recall`.execute(db);
  }
}

export class ChatDefaultsRepository {
  constructor(private readonly db: Kysely<unknown>) {}

  /** One statement, so the revision and the entries come from one snapshot. Unreadable stored entries are skipped. */
  async get(owner: ChatOwner): Promise<ChatDefaults> {
    return this.read(this.db, owner);
  }

  async setNewChat(owner: ChatOwner, input: UpdateChatDefaultRequest): Promise<ChatDefaults> {
    return this.db.transaction().execute(async (trx) => {
      await claimRevision(trx, owner, input.baseRevision, input.selection);
      return this.read(trx, owner);
    });
  }

  /** The Settings writer for one project: a selection becomes the `setting`, `null` clears any entry. */
  async setProject(owner: ChatOwner, projectId: string, input: UpdateChatDefaultRequest): Promise<ChatDefaults> {
    const id = ChatDefaultsProjectIdSchema.parse(projectId);
    return this.db.transaction().execute(async (trx) => {
      await claimRevision(trx, owner, input.baseRevision);
      if (input.selection === null) {
        await sql`DELETE FROM chat_project_defaults
          WHERE owner_type = ${owner.type} AND owner_id = ${owner.ownerId} AND project_id = ${id}`.execute(trx);
      } else {
        if (!await makeRoom(trx, owner, id)) throw new ChatDefaultsLimitError();
        await upsertProject(trx, owner, id, input.selection, "setting");
      }
      return this.read(trx, owner);
    });
  }

  private async read(db: QueryExecutorProvider, owner: ChatOwner): Promise<ChatDefaults> {
    const result = await sql<{ revision: string; new_chat: unknown; projects: unknown }>`
      SELECT record.revision, record.new_chat, COALESCE((
        SELECT jsonb_agg(jsonb_build_array(entry.project_id, entry.selection, entry.source))
        FROM (SELECT project_id, selection, source FROM chat_project_defaults
          WHERE owner_type = record.owner_type AND owner_id = record.owner_id
          ORDER BY updated_at DESC, project_id LIMIT ${CHAT_DEFAULTS_MAX_PROJECTS}) AS entry
      ), '[]'::jsonb) AS projects
      FROM chat_default_records AS record
      WHERE record.owner_type = ${owner.type} AND record.owner_id = ${owner.ownerId}`.execute(db);
    const row = result.rows[0];
    if (!row) return { revision: 0, newChat: null, projects: {} };
    const newChat = row.new_chat === null ? null : ChatDefaultSelectionSchema.safeParse(row.new_chat);
    const projects: Record<string, ChatProjectDefault> = {};
    for (const entry of Array.isArray(row.projects) ? row.projects as unknown[] : []) {
      if (!Array.isArray(entry)) continue;
      const parsed = ChatProjectDefaultSchema.safeParse({ selection: entry[1], source: entry[2] });
      if (typeof entry[0] === "string" && parsed.success) projects[entry[0]] = parsed.data;
    }
    return { revision: Number(row.revision), newChat: newChat?.success ? newChat.data : null, projects };
  }
}
