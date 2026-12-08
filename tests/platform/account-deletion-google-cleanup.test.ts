import pg from "pg";
import { describe,expect,it,vi } from 'vitest';
import { Kysely,PostgresDialect,sql } from 'kysely';
import { createTestPlatformDb,destroyTestPlatformDb } from './native-platform-db-test-helper.js';
import { createGoogleDataRepository } from '../../packages/gateway/src/google-data/repository.js';
import { createGoogleRequestLedger } from '../../packages/gateway/src/google-data/runtime/request-ledger.js';
import { eraseOwnerPlatformData } from '../../packages/platform/src/account-deletion/cleanup-data.js';
import { profileInput,consentInput,now } from '../gateway/google-data/fixtures.js';
describe('confirmed runtime deletion and Google metadata erasure',()=>{
 it('erases owned Google registry and pending delivery metadata only after existing runtime cleanup gates',async()=>{
  const {db}=await createTestPlatformDb();try{
   const repo=createGoogleDataRepository(db.executor,{now:()=>now});await repo.migrate();
   const owned=await repo.reviewProfile(profileInput(),0);await repo.recordConsent(consentInput(owned.id),0);await repo.revokeAccount('owner-one',consentInput(owned.id).googleAccountId);
   const other=await repo.reviewProfile({...profileInput(),ownerId:'other-owner'},0);
   // App-grant revisions name their owner, so deletion erases them with the rest of the Google metadata.
   const ledger=createGoogleRequestLedger(db.executor);await ledger.migrate();
   for(const ownerId of ['owner-one','other-owner'])await ledger.appGrantCurrent({ownerId,appId:'mail',grantSource:'77777777-7777-4777-8777-777777777777',grantRevision:1});
   // Recorded Gmail sends name their owner too.
   await ledger.claimSendAttempt('1'.repeat(64),'owner-one');await ledger.claimSendAttempt('2'.repeat(64),'other-owner');
   await eraseOwnerPlatformData(db,'owner-one');
   expect((await sql`SELECT owner_id FROM gmail_send_attempts`.execute(db.executor)).rows).toEqual([{owner_id:'other-owner'}]);
   expect((await sql`SELECT owner_id FROM google_app_grant_revisions`.execute(db.executor)).rows).toEqual([{owner_id:'other-owner'}]);
   expect((await sql`SELECT id FROM google_data_profiles WHERE owner_id='owner-one'`.execute(db.executor)).rows).toEqual([]);
   expect((await sql`SELECT id FROM google_data_purge_commands WHERE owner_id='owner-one'`.execute(db.executor)).rows).toEqual([]);
   expect((await sql`SELECT id FROM google_data_profiles WHERE id=${other.id}`.execute(db.executor)).rows).toHaveLength(1);
   // A report that passed authentication before the purge arrives after it: the erased owner's row stays gone.
   const late={appId:'mail',grantSource:'88888888-8888-4888-8888-888888888888',grantRevision:2};
   expect.soft(await ledger.appGrantCurrent({...late,ownerId:'owner-one'})).toBe(false);
   expect.soft(await ledger.appGrantCurrent({...late,ownerId:'other-owner'})).toBe(true);
   expect((await sql`SELECT owner_id FROM google_app_grant_revisions WHERE owner_id='owner-one'`.execute(db.executor)).rows).toEqual([]);
   // The tombstone holds a digest, never the owner id.
   expect(JSON.stringify((await sql`SELECT * FROM google_erased_owners`.execute(db.executor)).rows)).not.toContain('owner-one');
  }finally{await destroyTestPlatformDb(db);}
 });
});

it.runIf(Boolean(process.env.MATRIX_PLATFORM_FIXTURE_POSTGRES_URL))("fences a report in flight while the owner purge commits", async () => {
 const {db} = await createTestPlatformDb();
 let pool: pg.Pool | undefined;
 try {
  const ledger = createGoogleRequestLedger(db.executor); await ledger.migrate();
  const name = (await sql<{name: string}>`SELECT current_database() AS name`.execute(db.executor)).rows[0]!.name;
  const url = new URL(process.env.MATRIX_PLATFORM_FIXTURE_POSTGRES_URL!); url.pathname = `/${name}`;
  // The report runs on its own connection, as another platform instance would.
  pool = new pg.Pool({connectionString: url.href, max: 2, connectionTimeoutMillis: 2000});
  const reporter = createGoogleRequestLedger(new Kysely<unknown>({dialect: new PostgresDialect({pool})}));
  const original = db.transaction.bind(db);
  let late: Promise<boolean> | undefined;
  vi.spyOn(db, "transaction").mockImplementation(work => original(async trx => {
   const result = await work(trx);
   // Every purge statement has run and nothing is committed yet.
   late = reporter.appGrantCurrent({ownerId: "owner-one", appId: "mail", grantSource: "88888888-8888-4888-8888-888888888888", grantRevision: 1});
   await new Promise(resolve => setTimeout(resolve, 300));
   return result;
  }));
  await eraseOwnerPlatformData(db, "owner-one");
  expect.soft(await late).toBe(false);
  expect((await sql`SELECT owner_id FROM google_app_grant_revisions`.execute(db.executor)).rows).toEqual([]);
  await reporter.close();
 } finally { vi.restoreAllMocks(); await pool?.end(); await destroyTestPlatformDb(db); }
});

it.runIf(Boolean(process.env.MATRIX_PLATFORM_FIXTURE_POSTGRES_URL))("serializes Google erasure with the real expiry sweep lock", async () => {
 const {db} = await createTestPlatformDb();
 let blocker: pg.Client | undefined;
 try {
  const repo = createGoogleDataRepository(db.executor, {now: () => now}); await repo.migrate();
  const owned = await repo.reviewProfile(profileInput(), 0); await repo.recordConsent(consentInput(owned.id), 0);
  const name = (await sql<{name: string}>`SELECT current_database() AS name`.execute(db.executor)).rows[0]!.name;
  const url = new URL(process.env.MATRIX_PLATFORM_FIXTURE_POSTGRES_URL!); url.pathname = `/${name}`;
  blocker = new pg.Client({connectionString: url.href, connectionTimeoutMillis: 2000, query_timeout: 5000});
  await blocker.connect(); await blocker.query("BEGIN"); await blocker.query("SELECT pg_advisory_xact_lock(5510356)");
  let attempted = false;
  const original = db.transaction.bind(db);
  const spy = vi.spyOn(db, "transaction").mockImplementation(work => original(trx => work({...trx, executor: trx.executor.withPlugin({transformQuery(args) { if (JSON.stringify(args.node).includes("pg_advisory_xact_lock(5510356)")) attempted = true; return args.node; }, async transformResult(args) {return args.result;}})})));
  let finished = false;
  const erasing = eraseOwnerPlatformData(db, "owner-one").finally(() => { finished = true; });
  try {
   await vi.waitFor(() => expect(attempted).toBe(true));
   expect(finished).toBe(false);
   expect((await blocker.query("SELECT id FROM google_data_profiles WHERE owner_id='owner-one'")).rows).toHaveLength(1);
  } finally { await blocker.query("ROLLBACK"); await erasing; spy.mockRestore(); }
  expect((await sql`SELECT id FROM google_data_purge_commands WHERE owner_id='owner-one'`.execute(db.executor)).rows).toEqual([]);
 } finally { await blocker?.end(); await destroyTestPlatformDb(db); }
});
