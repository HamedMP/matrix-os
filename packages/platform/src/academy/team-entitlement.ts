import type { Kysely } from 'kysely';
import type { PlatformDatabase } from '../db.js';

/** Use this internal read after the Academy operation verifies the current organization administrator. */
export function createAcademyTeamsEntitlementReader(
  db: Kysely<PlatformDatabase>,
  now: () => Date = () => new Date(),
): (orgId: string) => Promise<boolean> {
  return async (orgId) => {
    const active = db.selectFrom('academy_org_settings').select('org_id')
      .where('org_id', '=', orgId)
      .where('entitlement', '=', 'academy_teams')
      .where('enabled', '=', true)
      .where('revoked_at', 'is', null)
      .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', now())]));
    // A caller admitting an assignment supplies its transaction, so an operator
    // revoke cannot update this grant between the decision and the assignment commit.
    const row = await (db.isTransaction ? active.forShare() : active).executeTakeFirst();
    return row !== undefined;
  };
}
