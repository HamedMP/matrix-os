/**
 * Retention for Team data (spec 2789 §7 and the resource table; codex #4128 round 3, P2).
 *
 * - A deleted team stays as a tombstone for 30 days, then its row is removed (its member rows
 *   went with the delete; invites that name it already skip teams that are not live).
 * - `organization_audit` entries are kept 400 days.
 *
 * Each call removes at most one batch per table, oldest first, so a backlog never becomes one
 * long delete. The sweeper calls it on every tick; both deletes are safe to repeat.
 */
import type { Kysely } from "kysely";
import type { TeamOrgDatabase } from "./database.js";

const DAY_MS = 24 * 60 * 60_000;
export const GROUP_TOMBSTONE_RETENTION_MS = 30 * DAY_MS;
export const ORG_AUDIT_RETENTION_MS = 400 * DAY_MS;
export const RETENTION_PURGE_BATCH = 500;

export async function purgeTeamRetention(db: Kysely<TeamOrgDatabase>, options: { now: Date; limit?: number }): Promise<{ groups: number; audit: number }> {
  const limit = Math.min(Math.max(options.limit ?? RETENTION_PURGE_BATCH, 1), RETENTION_PURGE_BATCH);
  const groups = await db.deleteFrom("organization_groups")
    .where("group_id", "in", (eb) => eb.selectFrom("organization_groups").select("group_id")
      .where("deleted_at", "<", new Date(options.now.getTime() - GROUP_TOMBSTONE_RETENTION_MS))
      .orderBy("deleted_at").limit(limit))
    .returning("group_id").execute();
  const audit = await db.deleteFrom("organization_audit")
    .where("entry_id", "in", (eb) => eb.selectFrom("organization_audit").select("entry_id")
      .where("created_at", "<", new Date(options.now.getTime() - ORG_AUDIT_RETENTION_MS))
      .orderBy("created_at").limit(limit))
    .returning("entry_id").execute();
  return { groups: groups.length, audit: audit.length };
}
