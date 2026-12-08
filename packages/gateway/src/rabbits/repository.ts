import { sql, type Kysely, type Transaction } from "kysely";
import {
  RABBIT_COMPUTER_ID_PATTERN, RABBIT_EMPLOYEE_REQUIREMENTS, RABBIT_WORK_IDENTITY_FIELDS, type RabbitLook, type RabbitWorkIdentity,
} from "@matrix-os/contracts/rabbits";
import { RABBIT_DETAIL_COLUMNS, type RabbitDetailRow } from "./profile-repository.js";
import { MANAGED_CUSTOM_HATCH_PREFIX } from "../bots/custom-creation-authority.js";

export interface RabbitProfileRow {
  owner_id: string;
  rabbit_id: string;
  handle: string;
  is_matrix_rabbit: boolean;
  career: string;
  role: string | null;
  work_identity: RabbitWorkIdentity | null;
  look: RabbitLook;
  home_computer_id: string | null;
  home_dedicated: boolean;
  paused_until: string | Date | null;
  daily_budget_micro_usd: string | number | null;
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
  /** Raw inputs for deriveRabbitNeeds (pending interactions, grants, blocked reasons). */
  questions: { blocking: number; nonBlocking: number };
  approvals: number;
  accountRequests: number;
  grants: { usable: number; total: number; expiringWithin24h: number };
  blockedReasons: string[];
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

const PROFILE_COLUMNS = sql`owner_id, rabbit_id, handle, is_matrix_rabbit, career, role, work_identity, look,
  home_computer_id, home_dedicated, paused_until, daily_budget_micro_usd, scope, revision, created_at, updated_at, archived_at`;

function validWorkIdentity(field: keyof typeof RABBIT_WORK_IDENTITY_FIELDS) {
  const { max, pattern } = RABBIT_WORK_IDENTITY_FIELDS[field];
  const value = sql`(work_identity ->> ${field}::text)`;
  return sql`COALESCE(jsonb_typeof(work_identity -> ${field}::text) = 'string'
    AND char_length(${value}) <= ${max} AND ${value} COLLATE "C" ~ ${pattern.source}, false)`;
}

const WORK_FIELD_PRESENT = {
  role: sql`NULLIF(role, '') IS NOT NULL`,
  email: validWorkIdentity("email"),
  slack: validWorkIdentity("slack"),
  dedicatedComputer: sql`NOT is_matrix_rabbit AND home_dedicated
    AND COALESCE(home_computer_id COLLATE "C" ~ ${RABBIT_COMPUTER_ID_PATTERN.source}, false)`,
};
const EMPLOYEE_PREDICATE = sql.join(
  RABBIT_EMPLOYEE_REQUIREMENTS.map((group) => sql`(${sql.join(group.map((field) => WORK_FIELD_PRESENT[field]), sql` OR `)})`),
  sql` AND `,
);

const LIVE_ORG_EMPLOYEE = sql`scope = 'org' AND archived_at IS NULL AND (${EMPLOYEE_PREDICATE})`;

/** SQL for rabbit profiles, scoped to the record owner or to an authorized organization. */
export class RabbitRepository {
  constructor(private readonly db: Kysely<unknown>) {}

  transaction<T>(work: (trx: Transaction<unknown>) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(work);
  }

  async allProfiles(db: Db, ownerId: string): Promise<RabbitProfileRow[]> {
    const result = await sql<RabbitProfileRow>`SELECT ${PROFILE_COLUMNS} FROM rabbit_profiles WHERE owner_id = ${ownerId} LIMIT 1000`.execute(db);
    return result.rows;
  }

  /** The file can exist after an interrupted Hatch. Only its atomic activation publishes a profile. */
  async unfinishedHatchIds(ownerId: string, rabbitIds: readonly string[], db: Db = this.db): Promise<string[]> {
    if (!rabbitIds.length) return [];
    const result = await sql<{ bot_id: string }>`
      SELECT bot_id FROM bot_operations WHERE owner_id = ${ownerId}
        AND bot_id IN (${sql.join(rabbitIds)}) AND status <> 'active'
        AND left(client_request_id, ${MANAGED_CUSTOM_HATCH_PREFIX.length}) = ${MANAGED_CUSTOM_HATCH_PREFIX}
    `.execute(db);
    return result.rows.map((row) => row.bot_id);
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
  async page(ownerId: string, input: { limit: number; after?: GalleryCursor; matrixOnly: boolean; employee?: boolean }): Promise<RabbitProfileRow[]> {
    const after = input.after;
    const result = await sql<RabbitProfileRow>`
      SELECT ${PROFILE_COLUMNS} FROM rabbit_profiles
      WHERE owner_id = ${ownerId} AND scope = 'personal' AND archived_at IS NULL
        ${input.matrixOnly ? sql`AND is_matrix_rabbit` : sql``}
        ${input.employee === undefined ? sql`` : sql`AND (${EMPLOYEE_PREDICATE}) = ${input.employee}`}
        ${after ? sql`AND ((is_matrix_rabbit = false AND ${after.matrix}) OR
          (is_matrix_rabbit = ${after.matrix} AND (created_at, rabbit_id) > (${after.createdAt}::timestamptz, ${after.rabbitId})))` : sql``}
      ORDER BY is_matrix_rabbit DESC, created_at ASC, rabbit_id ASC
      LIMIT ${input.limit}
    `.execute(this.db);
    return result.rows;
  }

  async pageOrganizationEmployees(organizationId: string, input: { limit: number; after?: GalleryCursor }): Promise<RabbitProfileRow[]> {
    const after = input.after;
    const result = await sql<RabbitProfileRow>`
      SELECT ${PROFILE_COLUMNS} FROM rabbit_profiles
      WHERE organization_id = ${organizationId} AND ${LIVE_ORG_EMPLOYEE}
        ${after ? sql`AND (created_at, rabbit_id) > (${after.createdAt}::timestamptz, ${after.rabbitId})` : sql``}
      ORDER BY created_at, rabbit_id LIMIT ${input.limit}
    `.execute(this.db);
    return result.rows;
  }

  async organizationEmployee(organizationId: string, rabbitId: string): Promise<(RabbitProfileRow & RabbitDetailRow) | null> {
    const result = await sql<RabbitProfileRow & RabbitDetailRow>`
      SELECT ${PROFILE_COLUMNS}, ${RABBIT_DETAIL_COLUMNS} FROM rabbit_profiles
      WHERE organization_id = ${organizationId} AND rabbit_id = ${rabbitId} AND ${LIVE_ORG_EMPLOYEE}
    `.execute(this.db);
    return result.rows[0] ?? null;
  }

  async get(ownerId: string, rabbitId: string): Promise<RabbitProfileRow | null> {
    const result = await sql<RabbitProfileRow>`
      SELECT ${PROFILE_COLUMNS} FROM rabbit_profiles
      WHERE owner_id = ${ownerId} AND rabbit_id = ${rabbitId} AND scope = 'personal' AND archived_at IS NULL
    `.execute(this.db);
    return result.rows[0] ?? null;
  }

  async byHandle(ownerId: string, handle: string): Promise<RabbitProfileRow | null> {
    const result = await sql<RabbitProfileRow>`
      SELECT ${PROFILE_COLUMNS} FROM rabbit_profiles
      WHERE owner_id = ${ownerId} AND handle = ${handle} AND scope = 'personal' AND archived_at IS NULL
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
    const at = new Date().toISOString();
    const interactions = await sql<{ bot_id: string; blocking_q: string | number; open_q: string | number; approvals: string | number; accounts: string | number }>`
      SELECT bot_id,
        count(*) FILTER (WHERE kind = 'question' AND blocking) AS blocking_q,
        count(*) FILTER (WHERE kind = 'question' AND NOT blocking) AS open_q,
        count(*) FILTER (WHERE kind = 'approval') AS approvals,
        count(*) FILTER (WHERE kind IN ('account_choice', 'connect_request')) AS accounts
      FROM bot_interactions
      WHERE owner_id = ${ownerId} AND bot_id IN (${ids}) AND status = 'pending' AND expires_at > ${at}
      GROUP BY bot_id
    `.execute(this.db);
    const grants = await sql<{ bot_id: string; total: string | number; usable: string | number; expiring: string | number }>`
      SELECT bot_id, count(*) AS total,
        count(*) FILTER (WHERE expires_at IS NULL OR expires_at > ${at}) AS usable,
        count(*) FILTER (WHERE expires_at > ${at} AND expires_at <= ${at}::timestamptz + interval '24 hours') AS expiring
      FROM bot_grants WHERE owner_id = ${ownerId} AND bot_id IN (${ids}) AND revoked_at IS NULL
      GROUP BY bot_id
    `.execute(this.db);
    const blocked = await sql<{ bot_id: string; blocked_reason: string }>`
      SELECT DISTINCT bot_id, blocked_reason FROM bot_tasks
      WHERE owner_id = ${ownerId} AND bot_id IN (${ids}) AND status = 'blocked' AND blocked_reason IS NOT NULL
    `.execute(this.db);
    for (const id of rabbitIds) {
      signals.set(id, { rabbitId: id, working: false, needsBlocking: false, lastTaskFailed: false, questions: { blocking: 0, nonBlocking: 0 },
        approvals: 0, accountRequests: 0, grants: { usable: 0, total: 0, expiringWithin24h: 0 }, blockedReasons: [] });
    }
    for (const row of interactions.rows) Object.assign(signals.get(row.bot_id)!, {
      questions: { blocking: Number(row.blocking_q), nonBlocking: Number(row.open_q) }, approvals: Number(row.approvals), accountRequests: Number(row.accounts) });
    for (const row of grants.rows) signals.get(row.bot_id)!.grants = { total: Number(row.total), usable: Number(row.usable), expiringWithin24h: Number(row.expiring) };
    for (const row of blocked.rows) signals.get(row.bot_id)!.blockedReasons.push(row.blocked_reason);
    for (const row of open.rows) Object.assign(signals.get(row.bot_id)!, { working: row.working, needsBlocking: row.blocked });
    for (const row of last.rows) {
      const entry = signals.get(row.bot_id)!;
      entry.lastTaskFailed = row.status === "failed" && !entry.working && !entry.needsBlocking;
    }
    return signals;
  }
}
