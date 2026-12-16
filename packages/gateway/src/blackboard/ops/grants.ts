/**
 * Risky scopes the owner approved, one row per view and scope in owner
 * Postgres, so the owner is asked once per view and a restart asks nothing
 * again. Rows go with their view when it is purged (`ON DELETE CASCADE`).
 */
import type { Kysely } from "kysely";
import type { AppOsRiskyScope } from "@matrix-os/contracts/app-os";
import type { BlackboardDatabase } from "../tables.js";

export class ViewGrantStore {
  constructor(private readonly db: Kysely<BlackboardDatabase>) {}

  async list(ownerId: string, viewId: string): Promise<string[]> {
    const rows = await this.db
      .selectFrom("blackboard_view_grant")
      .select("scope")
      .where("owner_id", "=", ownerId)
      .where("view_id", "=", viewId)
      .limit(64)
      .execute();
    return rows.map((row) => row.scope);
  }

  /** Idempotent: a second approval of the same scope changes nothing. */
  async add(ownerId: string, viewId: string, scope: AppOsRiskyScope): Promise<void> {
    await this.db
      .insertInto("blackboard_view_grant")
      .values({ owner_id: ownerId, view_id: viewId, scope, granted_at: new Date() })
      .onConflict((conflict) => conflict.columns(["owner_id", "view_id", "scope"]).doNothing())
      .execute();
  }
}
