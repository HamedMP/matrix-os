import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { sql } from 'kysely';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lockAppStoreOwner } from '../../packages/platform/src/app-store/store.js';
import { createPlatformDb, lockUserMachineProvisioning, type PlatformDB } from '../../packages/platform/src/db.js';
import { resolveEffectiveBillingEntitlement } from '../../packages/platform/src/runtime-entitlement.js';
import { createAppStoreBuildWorld, OWNER, type AppStoreBuildWorld } from './app-store-build-world.js';

/**
 * Racing builds of an App Store computer on actual PostgreSQL (spec 2796).
 * The app retries the build after a purchase, and two platform instances can
 * take those retries at once; the unique (owner, slot) index lets the second
 * converge on the first, so exactly one machine is built. (An App Store plan
 * pays for its owner's primary slot only, so no App Store race spans two
 * slots; the one-computer cap is checked in customer-vps.test.ts.) The region
 * the app chooses can be stored while a build runs: a held lock forces each
 * order. The platform runs on its own connection pool, as in production: a
 * single connection would make every request wait its turn, and nothing would
 * race. Each test gets a database of its own: the world buys the same
 * transaction every time, and the lock counts below are per database.
 * Faults detected: a second computer (and a second server) for one
 * purchase, and a computer built anywhere but the region chosen, or with
 * another region's server type, when the region and the build race.
 */

describe.skipIf(!process.env.MATRIX_TEST_POSTGRES_URL)('App Store builds on actual PostgreSQL', () => {
  let admin: pg.Pool | undefined;
  let databaseName: string | undefined;
  let opened: PlatformDB | undefined;
  let db: PlatformDB;
  let world: AppStoreBuildWorld;

  beforeEach(async () => {
    const url = new URL(process.env.MATRIX_TEST_POSTGRES_URL!);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !url.pathname.includes('test')) {
      throw new Error('Disposable loopback test PostgreSQL required');
    }
    admin = new pg.Pool({ connectionString: url.href, max: 1 });
    databaseName = `appstore_builds_${randomUUID().replaceAll('-', '')}`;
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = `/${databaseName}`;
    opened = db = createPlatformDb(url.href);
    await db.ready;
    world = await createAppStoreBuildWorld(db);
  });
  afterEach(async () => {
    const [pool, name, platform] = [admin, databaseName, opened];
    [admin, databaseName, opened] = [undefined, undefined, undefined];
    try {
      await platform?.destroy();
      // A plain DROP refuses a database that still has connections, so a leaked one fails the test.
      if (name) await pool?.query(`DROP DATABASE "${name}"`);
    } finally {
      await pool?.end();
    }
  });

  /** Holds one of the owner's locks in its own transaction until released. */
  async function holdLock(take: (trx: PlatformDB) => Promise<void>) {
    let release = () => {};
    const released = new Promise<void>((resolve) => { release = resolve; });
    let taken = () => {};
    const isTaken = new Promise<void>((resolve) => { taken = resolve; });
    const held = db.transaction(async (trx) => {
      await take(trx);
      taken();
      await released;
    });
    await isTaken;
    return async () => { release(); await held; };
  }

  /** Waits until `count` connections are queued behind advisory locks in this database. */
  async function waiting(count: number) {
    await vi.waitFor(async () => {
      const { rows } = await sql<{ waiting: number }>`
        SELECT count(*)::int AS waiting FROM pg_locks
        WHERE locktype = 'advisory' AND NOT granted
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
      `.execute(db.executor);
      expect(rows[0]!.waiting).toBe(count);
    }, { timeout: 10_000, interval: 20 });
  }

  async function builtIn() {
    const entitlement = await resolveEffectiveBillingEntitlement(db, OWNER, world.clock, 'primary', world.env);
    return { machines: await world.machines(), serverType: entitlement?.defaultServerType };
  }

  it('starts one computer when two platform instances retry at once', async () => {
    await world.buyStarter('region_ash');
    const [first, second] = [world.platformInstance(), world.platformInstance()];

    const answers = await Promise.all([world.retry(first.journeyRoutes), world.retry(second.journeyRoutes)]);

    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    expect(await world.machines()).toHaveLength(1);
    expect(await db.executor.selectFrom('provisioning_jobs').select('job_id').execute()).toHaveLength(1);
  });

  /**
   * A build that raced the region choice: built in the chosen region with
   * that region's size, or refused for want of a region (building nothing)
   * and built there by the app's next retry, which is not held back.
   */
  async function settlesInChosenRegion(journeyRoutes: Hono, build: Awaited<ReturnType<AppStoreBuildWorld['retry']>>) {
    if (build.status !== 200) {
      expect(build).toMatchObject({ status: 409, body: { error: 'region_required' } });
      expect(await world.machines()).toEqual([]);
      expect((await world.retry(journeyRoutes)).status).toBe(200);
    }
    // Hillsboro's Starter size, read with the region.
    expect(await builtIn()).toMatchObject({ machines: [{ location: 'hil', serverType: 'cpx21' }], serverType: 'cpx21' });
  }

  it('builds in the region chosen when the choice comes while a build is under way', async () => {
    const { journeyRoutes } = world.platformInstance();
    expect((await world.buyStarter(null)).body.status).toBe('active');
    // The build starts and waits on the owner's provisioning lock; the choice queues behind the build.
    const release = await holdLock((trx) => lockUserMachineProvisioning(trx, OWNER));
    const build = world.retry(journeyRoutes);
    await waiting(1);
    const choice = world.post('/app-store/region', { regionSlug: 'region_hil' });
    await waiting(2);
    await release();

    const [built, chosen] = await Promise.all([build, choice]);
    expect(chosen).toMatchObject({ status: 200, body: { regionSlug: 'region_hil' } });
    await settlesInChosenRegion(journeyRoutes, built);
  });

  it('builds in the region chosen when the build comes while the choice is under way', async () => {
    const { journeyRoutes } = world.platformInstance();
    expect((await world.buyStarter(null)).body.status).toBe('active');
    // The choice starts and waits on the owner's App Store lock; the build runs meanwhile.
    const release = await holdLock((trx) => lockAppStoreOwner(trx, OWNER));
    const choice = world.post('/app-store/region', { regionSlug: 'region_hil' });
    await waiting(1);
    const built = await world.retry(journeyRoutes);
    await release();

    expect(await choice).toMatchObject({ status: 200, body: { regionSlug: 'region_hil' } });
    await settlesInChosenRegion(journeyRoutes, built);
  });
});
