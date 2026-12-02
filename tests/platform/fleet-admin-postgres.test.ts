import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import { bootstrapFleetAppBuild, bootstrapFleetOwner } from '../../packages/platform/src/fleet-admin/store.js';
import { createScopedPlatformDbs, freeTierPostgresUrl, type ScopedPlatformDbs } from './free-tier-postgres-helper.js';

/**
 * Spec 2731 §3 (ENG-623) on real PostgreSQL with independent connections, so
 * the bootstrap lock is exercised across platform instances. Fault detected:
 * two instances each seeing "no owner yet" and both creating an owner (or
 * both approving a first build). Without the advisory lock the check-then-
 * insert interleaves across pools and this test sees more than one winner.
 */
describe.skipIf(!freeTierPostgresUrl)('fleet admin bootstrap across real connections', () => {
  let scoped: ScopedPlatformDbs;
  beforeAll(async () => { scoped = await createScopedPlatformDbs('fleet_admin', 4); });
  afterAll(async () => { await scoped?.close(); });

  it('lets exactly one concurrent owner bootstrap win across independent pools', async () => {
    const pools = scoped.pools as PlatformDB[];
    const outcomes = await Promise.all(Array.from({ length: 24 }, (_, i) =>
      bootstrapFleetOwner(pools[i % pools.length]!, { clerkUserId: `user_race${i}`, now: new Date() })));
    expect(outcomes.filter((o) => o === 'created')).toHaveLength(1);
    const owners = await pools[0]!.executor.selectFrom('fleet_admin_grants').select('clerk_user_id')
      .where('role', '=', 'owner').where('revoked_at', 'is', null).execute();
    expect(owners).toHaveLength(1);
    const audits = await pools[0]!.executor.selectFrom('fleet_admin_actions').select('action_id')
      .where('type', '=', 'staff.bootstrap_owner').execute();
    expect(audits).toHaveLength(1);
  });

  it('approves exactly one first build across independent pools', async () => {
    const pools = scoped.pools as PlatformDB[];
    const outcomes = await Promise.all(Array.from({ length: 24 }, (_, i) =>
      bootstrapFleetAppBuild(pools[i % pools.length]!, {
        ownerClerkUserId: 'user_owner1', appId: `app-${i}`, buildId: i.toString(16).padStart(64, '0'), now: new Date(),
      })));
    expect(outcomes.filter((o) => o === 'created')).toHaveLength(1);
  });
});
