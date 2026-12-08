/**
 * FDE engagements (spec 2789 R-40, R-41; layer D1). An engagement starts when an
 * FDE accepts an `fde` invite (recorded in the same transaction that marks the
 * join), labels the FDE "(FDE, <home org>)" in the member list, and lists the
 * customer orgs in the FDE's switcher.
 */
import type { FdeEngagement } from "@matrix-os/contracts";
import { sql, type Kysely, type Transaction } from "kysely";
import type { FdeFleetDatabase } from "./database.js";

export class FdeEngagements {
  constructor(private readonly db: Kysely<FdeFleetDatabase>) {}

  /** Idempotent: a replayed accept keeps the existing engagement. Runs inside the join transaction. */
  static async recordJoin(trx: Kysely<FdeFleetDatabase> | Transaction<FdeFleetDatabase>, input: { organizationId: string; fdeActorId: string }): Promise<void> {
    const home = await trx.selectFrom("organization_memberships").select("organization_id")
      .where("actor_id", "=", input.fdeActorId).where("state", "=", "active").where("organization_id", "!=", input.organizationId)
      .where("quarantined", "=", false)
      .orderBy(sql`CASE WHEN role = 'org:admin' THEN 0 ELSE 1 END`).orderBy("organization_id")
      .limit(1).executeTakeFirst();
    await trx.insertInto("organization_fde_engagements")
      .values({ organization_id: input.organizationId, fde_actor_id: input.fdeActorId, home_organization_id: home?.organization_id ?? null, state: "active" })
      .onConflict((conflict) => conflict.columns(["organization_id", "fde_actor_id"]).doUpdateSet({ state: "active", revision: sql`organization_fde_engagements.revision + 1` })
        .where("organization_fde_engagements.state", "in", ["invited", "ended"]))
      .execute();
  }

  async listCustomers(fdeActorId: string): Promise<FdeEngagement[]> {
    const rows = await this.db.selectFrom("organization_fde_engagements as e")
      .innerJoin("organizations as o", "o.organization_id", "e.organization_id")
      .leftJoin("organizations as h", "h.organization_id", "e.home_organization_id")
      .select(["e.organization_id", "e.state", "o.name", "h.name as home_name", "e.home_organization_id"])
      .where("e.fde_actor_id", "=", fdeActorId).where("e.state", "in", ["invited", "active", "readonly"]).where("o.lifecycle", "=", "active")
      .where(({ not, exists, selectFrom }) => not(exists(
        selectFrom("organization_memberships as m").select("m.actor_id")
          .whereRef("m.organization_id", "=", "e.organization_id").whereRef("m.actor_id", "=", "e.fde_actor_id")
          .where("m.quarantined", "=", true),
      )))
      .orderBy("o.name").limit(100)
      .execute();
    // Org computers arrive with the org host and batch layers (B3, D3); until then the count is the true 0.
    return rows.map((row) => ({
      organizationId: row.organization_id,
      organizationName: row.name,
      state: row.state === "ended" ? "readonly" : row.state,
      ...(row.home_name ? { homeOrganizationName: row.home_name } : {}),
      ...(row.home_organization_id ? { homeOrganizationId: row.home_organization_id } : {}),
      computerCount: 0,
    }));
  }

  /** FDE labels for roster rows: actor -> home org name (or null for "FDE" alone). */
  async labels(organizationId: string, actorIds: readonly string[]): Promise<Map<string, string | null>> {
    if (actorIds.length === 0) return new Map();
    const rows = await this.db.selectFrom("organization_fde_engagements as e")
      .leftJoin("organizations as h", "h.organization_id", "e.home_organization_id")
      .select(["e.fde_actor_id", "h.name as home_name"])
      .where("e.organization_id", "=", organizationId).where("e.fde_actor_id", "in", [...actorIds]).where("e.state", "in", ["active", "readonly"])
      .execute();
    return new Map(rows.map((row) => [row.fde_actor_id, row.home_name ?? null]));
  }
}
