import { sql, type Kysely, type Transaction } from "kysely";
import type { RabbitLook } from "@matrix-os/contracts/rabbits";

export interface RabbitProfileRow {
  owner_id: string;
  rabbit_id: string;
  handle: string;
  is_matrix_rabbit: boolean;
  career: string;
  look: RabbitLook;
  home_computer_id: string | null;
  paused_until: string | Date | null;
  scope: "personal" | "org";
  revision: number | string;
  created_at: string | Date;
  updated_at: string | Date;
  archived_at: string | Date | null;
}

export interface RabbitTaskSignals {
  rabbitId: string;
  working: boolean;
  needsBlocking: boolean;
  lastTaskFailed: boolean;
}

export interface NewRabbitProfile {
  rabbitId: string;
  handle: string;
  isMatrixRabbit: boolean;
  career: string;
  look: RabbitLook;
  at: string;
}

type Db = Kysely<unknown> | Transaction<unknown>;

export interface GalleryCursor { matrix: boolean; createdAt: string; rabbitId: string }

const PROFILE_COLUMNS = sql`owner_id, rabbit_id, handle, is_matrix_rabbit, career, look, home_computer_id, paused_until, scope, revision, created_at, updated_at, archived_at`;

/** SQL for rabbit profiles. Every statement is owner-scoped. */
export class RabbitRepository {
  constructor(private readonly db: Kysely<unknown>) {}

  transaction<T>(work: (trx: Transaction<unknown>) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(work);
  }

  async allProfiles(db: Db, ownerId: string): Promise<RabbitProfileRow[]> {
    const result = await sql<RabbitProfileRow>`SELECT ${PROFILE_COLUMNS} FROM rabbit_profiles WHERE owner_id = ${ownerId} LIMIT 1000`.execute(db);
    return result.rows;
  }

  async insertProfile(db: Db, ownerId: string, profile: NewRabbitProfile): Promise<void> {
    await sql`
      INSERT INTO rabbit_profiles (owner_id, rabbit_id, handle, is_matrix_rabbit, career, look, created_at, updated_at)
      VALUES (${ownerId}, ${profile.rabbitId}, ${profile.handle}, ${profile.isMatrixRabbit}, ${profile.career},
        ${JSON.stringify(profile.look)}::jsonb, ${profile.at}, ${profile.at})
      ON CONFLICT (owner_id, rabbit_id) DO NOTHING
    `.execute(db);
  }

  async setArchived(db: Db, ownerId: string, rabbitId: string, archivedAt: string | null, handle?: string): Promise<void> {
    await sql`
      UPDATE rabbit_profiles SET archived_at = ${archivedAt}, handle = COALESCE(${handle ?? null}, handle),
        revision = revision + 1, updated_at = ${archivedAt ?? new Date().toISOString()}
      WHERE owner_id = ${ownerId} AND rabbit_id = ${rabbitId} AND NOT is_matrix_rabbit
    `.execute(db);
  }

  /** Gallery order: "The rabbit" first, then oldest first; keyset pagination. */
  async page(ownerId: string, input: { limit: number; after?: GalleryCursor; matrixOnly: boolean }): Promise<RabbitProfileRow[]> {
    const after = input.after;
    const result = await sql<RabbitProfileRow>`
      SELECT ${PROFILE_COLUMNS} FROM rabbit_profiles
      WHERE owner_id = ${ownerId} AND archived_at IS NULL
        ${input.matrixOnly ? sql`AND is_matrix_rabbit` : sql``}
        ${after ? sql`AND ((is_matrix_rabbit = false AND ${after.matrix}) OR
          (is_matrix_rabbit = ${after.matrix} AND (created_at, rabbit_id) > (${after.createdAt}::timestamptz, ${after.rabbitId})))` : sql``}
      ORDER BY is_matrix_rabbit DESC, created_at ASC, rabbit_id ASC
      LIMIT ${input.limit}
    `.execute(this.db);
    return result.rows;
  }

  async get(ownerId: string, rabbitId: string): Promise<RabbitProfileRow | null> {
    const result = await sql<RabbitProfileRow>`
      SELECT ${PROFILE_COLUMNS} FROM rabbit_profiles WHERE owner_id = ${ownerId} AND rabbit_id = ${rabbitId} AND archived_at IS NULL
    `.execute(this.db);
    return result.rows[0] ?? null;
  }

  async byHandle(ownerId: string, handle: string): Promise<RabbitProfileRow | null> {
    const result = await sql<RabbitProfileRow>`
      SELECT ${PROFILE_COLUMNS} FROM rabbit_profiles WHERE owner_id = ${ownerId} AND handle = ${handle} AND archived_at IS NULL
    `.execute(this.db);
    return result.rows[0] ?? null;
  }

  /** Raw status signals from the single-writer task state machine (FR-17). */
  async taskSignals(ownerId: string, rabbitIds: readonly string[]): Promise<Map<string, RabbitTaskSignals>> {
    const signals = new Map<string, RabbitTaskSignals>();
    if (rabbitIds.length === 0) return signals;
    const ids = sql.join(rabbitIds.map((id) => sql`${id}`));
    const open = await sql<{ bot_id: string; working: boolean; blocked: boolean }>`
      SELECT bot_id,
        bool_or(status IN ('queued', 'running', 'waiting_capacity')) AS working,
        bool_or(status IN ('blocked', 'waiting_person')) AS blocked
      FROM bot_tasks
      WHERE owner_id = ${ownerId} AND bot_id IN (${ids}) AND status NOT IN ('completed', 'failed', 'cancelled')
      GROUP BY bot_id
    `.execute(this.db);
    const last = await sql<{ bot_id: string; status: string }>`
      SELECT DISTINCT ON (bot_id) bot_id, status FROM bot_tasks
      WHERE owner_id = ${ownerId} AND bot_id IN (${ids}) AND status IN ('completed', 'failed', 'cancelled')
      ORDER BY bot_id, updated_at DESC, task_id DESC
    `.execute(this.db);
    for (const id of rabbitIds) signals.set(id, { rabbitId: id, working: false, needsBlocking: false, lastTaskFailed: false });
    for (const row of open.rows) Object.assign(signals.get(row.bot_id)!, { working: row.working, needsBlocking: row.blocked });
    for (const row of last.rows) {
      const entry = signals.get(row.bot_id)!;
      entry.lastTaskFailed = row.status === "failed" && !entry.working && !entry.needsBlocking;
    }
    return signals;
  }
}
