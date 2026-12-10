/**
 * Defaults for new share links (spec 2789 R-27, frame 18.14): 24 h expiry and
 * sign-in required until the user changes them. One row per user; writes are
 * revision-checked (`ON CONFLICT ... WHERE revision = :base`).
 */
import type { ShareLinkDefaults } from "@matrix-os/contracts";
import { sql, type Kysely } from "kysely";
import type { TeamOrgDatabase } from "./database.js";
import { TeamOrgError } from "./http.js";

export const DEFAULT_SHARE_LINK_SETTINGS: ShareLinkDefaults = { expiry: "24h", requireSignIn: true, revision: 0 };

export async function readShareLinkDefaults(db: Kysely<TeamOrgDatabase>, actorId: string): Promise<ShareLinkDefaults> {
  const row = await db.selectFrom("share_link_defaults").selectAll().where("actor_id", "=", actorId).executeTakeFirst();
  return row ? { expiry: row.expiry, requireSignIn: row.require_sign_in, revision: Number(row.revision) } : DEFAULT_SHARE_LINK_SETTINGS;
}

export async function writeShareLinkDefaults(db: Kysely<TeamOrgDatabase>, actorId: string, input: ShareLinkDefaults): Promise<ShareLinkDefaults> {
  const row = await db.insertInto("share_link_defaults")
    .values({ actor_id: actorId, expiry: input.expiry, require_sign_in: input.requireSignIn, revision: 1 })
    .onConflict((conflict) => conflict.column("actor_id")
      .doUpdateSet({ expiry: input.expiry, require_sign_in: input.requireSignIn, revision: sql`share_link_defaults.revision + 1` })
      .where("share_link_defaults.revision", "=", input.revision))
    .returningAll()
    .executeTakeFirst();
  // A first write must start from revision 0; anything else that matched no row lost a race.
  if (!row || (input.revision === 0 && Number(row.revision) !== 1)) throw new TeamOrgError("conflict", "Changed elsewhere");
  return { expiry: row.expiry, requireSignIn: row.require_sign_in, revision: Number(row.revision) };
}
