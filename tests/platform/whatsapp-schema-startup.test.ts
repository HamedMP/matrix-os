import { Kysely, sql } from 'kysely';
import { KyselyPGlite } from 'kysely-pglite';
import { describe, expect, it } from 'vitest';
import { createPlatformDb } from '../../packages/platform/src/db.js';
import type { PlatformDatabase } from '../../packages/platform/src/db.js';
import { runPlatformMigration } from '../../packages/platform/src/migration-runner.js';
import { migratePlatformSchema } from '../../packages/platform/src/database/migrate.js';
import { PLATFORM_SCHEMA_REVISION } from '../../packages/platform/src/database/migration-revision.js';
import { runPlatformStartupMigrations } from '../../packages/platform/src/database/run-migrations.js';
import { SITES_SCHEMA_REVISION } from '../../packages/platform/src/sites/migration.js';
import { FUNDED_CONSERVATIVE_FENCE_REVISION } from '../../packages/platform/src/database/funded-conservative-fence-revision.js';
import { FUNDED_PROBE_CACHE_REVISION } from '../../packages/platform/src/database/funded-probe-cache-revision.js';
import { FUNDED_PRICING_REVIEW_REVISION } from '../../packages/platform/src/database/funded-pricing-review-revision.js';
import { WHATSAPP_SCHEMA_REVISION } from '../../packages/platform/src/database/whatsapp-migration-revision.js';
import { GOOGLE_TRACKING_REVISION } from '../../packages/platform/src/billing/google-tracking-revision.js';
import { OWNED_MACHINES_SCHEMA_REVISION } from '../../packages/platform/src/owned-machines/migration.js';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { MESSAGING_V2_SCHEMA_REVISION } from '../../packages/platform/src/database/messaging-v2-migration-revision.js';
import { MATRIX_STORE_SCHEMA_REVISION } from '../../packages/platform/src/store/migration-revision.js';
import { RABBIT_TEMPLATE_SCHEMA_REVISION } from '../../packages/platform/src/store/rabbit-template-migration-revision.js';
import { ACADEMY_SCHEMA_REVISION } from '../../packages/platform/src/academy/migration-revision.js';
import { COMPUTER_IDENTITIES_SCHEMA_REVISION } from '../../packages/platform/src/computer-identities/migration.js';
import { STUDIO_ATTENTION_SCHEMA_REVISION } from '../../packages/platform/src/studio-attention/migration.js';
import { STUDIO_RAIL_SCHEMA_REVISION } from '../../packages/platform/src/studio-rail/migration.js';
import { STUDIO_UI_SCHEMA_REVISION } from '../../packages/platform/src/studio-ui/migration.js';

describe('WhatsApp schema startup', () => {
  it('upgrades existing public sites to explicit public access without changing their publication state',async()=>{
    const instance=await KyselyPGlite.create();
    const db=new Kysely<PlatformDatabase>({dialect:instance.dialect});
    try{
      await runPlatformMigration(db,async trx=>{
        await sql`CREATE TABLE public_sites (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, machine_id TEXT NOT NULL,
          app_slug TEXT NOT NULL,title TEXT NOT NULL,description TEXT NOT NULL,slug TEXT,revision INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL,active_version TEXT,created_at TEXT NOT NULL,UNIQUE(owner_id,machine_id,app_slug))`.execute(trx);
        await sql`CREATE TABLE public_site_versions (id TEXT PRIMARY KEY,site_id TEXT NOT NULL REFERENCES public_sites(id) ON DELETE CASCADE,created_at TEXT NOT NULL,config JSONB NOT NULL,files JSONB NOT NULL)`.execute(trx);
        await sql`CREATE TABLE public_site_aliases (slug TEXT PRIMARY KEY,site_id TEXT REFERENCES public_sites(id) ON DELETE SET NULL)`.execute(trx);
        await sql`INSERT INTO public_sites (id,owner_id,machine_id,app_slug,title,description,revision,status,created_at)
          VALUES ('11111111-1111-4111-8111-111111111111','user_existing','machine-existing','launch','Launch','',3,'published','2026-11-01')`.execute(trx);
      },{scope:'sites',revision:{generation:1,fingerprint:'public-app-sites-v1'}});
      await runPlatformStartupMigrations(db);
      expect((await sql`SELECT id,status,access_mode FROM public_sites`.execute(db)).rows).toEqual([{id:'11111111-1111-4111-8111-111111111111',status:'published',access_mode:'public'}]);
      expect((await sql<{name:string}>`SELECT to_regclass('public_site_access_links')::text AS name`.execute(db)).rows).toEqual([{name:'public_site_access_links'}]);
    }finally{await db.destroy();}
  });
  it.each([8, 9, 10])('upgrades deployed core generation %s without overwriting owner data or additive columns', async (generation) => {
    const instance = await KyselyPGlite.create();
    const db = new Kysely<PlatformDatabase>({ dialect: instance.dialect });
    try {
      await runPlatformMigration(db, async (trx) => {
        await migratePlatformSchema(trx);
        await sql`ALTER TABLE ai_runtime_credentials ADD COLUMN IF NOT EXISTS request_class TEXT NOT NULL
          DEFAULT 'interactive' CHECK (request_class IN ('interactive', 'background'))`.execute(trx);
        await sql`ALTER TABLE ai_runtime_credentials ADD COLUMN preview_extension TEXT NOT NULL
          DEFAULT 'retained-preview'`.execute(trx);
        await sql`INSERT INTO user_machines (machine_id, clerk_user_id, handle, provisioned_at)
          VALUES ('retained-machine', 'retained-owner', 'retained-owner', '2026-10-01')`.execute(trx);
        await sql`INSERT INTO ai_runtime_credentials
          (token_id, token_hash, owner_id, machine_id, runtime_slot, audience, scope, issued_at, expires_at, request_class)
          VALUES ('retained-credential', ${'a'.repeat(64)}, 'retained-owner', 'retained-machine', 'primary',
            'matrix-funded-relay', 'ai:invoke', '2026-10-01', '2026-11-01', 'background')`.execute(trx);
      }, { revision: { generation, fingerprint: 'preview-core' } });
      await runPlatformStartupMigrations(db);
      const retained = await sql<{ owner: string; request_class: string; preview_extension: string }>`
        SELECT machine.clerk_user_id AS owner, credential.request_class, credential.preview_extension
        FROM user_machines machine JOIN ai_runtime_credentials credential USING (machine_id)
        WHERE machine.machine_id = 'retained-machine'
      `.execute(db);
      expect(retained.rows).toEqual([{ owner: 'retained-owner', request_class: 'background', preview_extension: 'retained-preview' }]);
      const core = await sql<{ generation: number; fingerprint: string }>`
        SELECT generation, fingerprint FROM platform_schema_revisions WHERE scope = 'core'
      `.execute(db);
      expect(PLATFORM_SCHEMA_REVISION.generation).toBeGreaterThan(generation);
      expect(core.rows).toEqual([PLATFORM_SCHEMA_REVISION]);
      const tables = await sql<{ name: string }>`SELECT to_regclass('whatsapp_connections')::text AS name`.execute(db);
      expect(tables.rows[0]?.name).toBe('whatsapp_connections');
    } finally { await db.destroy(); }
  });
  it('executes channel DDL only once on a fresh database and skips it on restart', async () => {
    const instance = await KyselyPGlite.create();
    let channelCreates = 0;
    const db = new Kysely<PlatformDatabase>({
      dialect: instance.dialect,
      log: (event) => {
        if (event.level === 'query' && event.query.sql.includes('CREATE TABLE IF NOT EXISTS whatsapp_connections')) channelCreates++;
      },
    });
    try {
      await runPlatformStartupMigrations(db);
      expect(channelCreates).toBe(1);
      const revisions = await sql<{ scope: string; generation: number; fingerprint: string }>`
        SELECT scope, generation, fingerprint FROM platform_schema_revisions ORDER BY scope
      `.execute(db);
      expect(revisions.rows).toEqual([
        { scope: 'academy', ...ACADEMY_SCHEMA_REVISION },
        { scope: 'api-token-revocations', generation: 1, fingerprint: 'api-token-revocation-jobs-v1' },
        { scope: 'billing-google-purchases', ...GOOGLE_TRACKING_REVISION },
        { scope: 'computer-identities', ...COMPUTER_IDENTITIES_SCHEMA_REVISION },
        { scope: 'core', ...PLATFORM_SCHEMA_REVISION },
        { scope: 'discovery-public', generation: 1, fingerprint: 'discovery-public-links-v1' },
        { scope: 'funded-conservative-fence', ...FUNDED_CONSERVATIVE_FENCE_REVISION },
        { scope: 'funded-pricing-review', ...FUNDED_PRICING_REVIEW_REVISION },
        { scope: 'funded-probe-cache', ...FUNDED_PROBE_CACHE_REVISION },
        { scope: 'matrix-store', ...MATRIX_STORE_SCHEMA_REVISION },
        { scope: 'matrix-store-rabbit-templates', ...RABBIT_TEMPLATE_SCHEMA_REVISION },
        { scope: 'messaging-v2', ...MESSAGING_V2_SCHEMA_REVISION },
        { scope: 'owned-machines', ...OWNED_MACHINES_SCHEMA_REVISION },
        { scope: 'platform-external-actions', generation: 1, fingerprint: 'platform-external-action-log-v1' },
        { scope: 'preview-pairs', generation: 5, fingerprint: 'collaboration-preview-pair-publisher-v5' },
        { scope: 'sites', ...SITES_SCHEMA_REVISION },
        { scope: 'sites-social', generation: 1, fingerprint: 'public-app-sites-social-previews-v1' },
        { scope: 'studio-attention', ...STUDIO_ATTENTION_SCHEMA_REVISION },
        { scope: 'studio-rail', ...STUDIO_RAIL_SCHEMA_REVISION },
        { scope: 'studio-ui', ...STUDIO_UI_SCHEMA_REVISION },
        { scope: 'whatsapp', ...WHATSAPP_SCHEMA_REVISION },
      ]);
      await runPlatformStartupMigrations(db);
      expect(channelCreates).toBe(1);
    } finally { await db.destroy(); }
  });
  it('creates required channel tables even when a newer core revision already exists', async () => {
    const instance = await KyselyPGlite.create();
    // A deployed newer core has its existing tables, including the checkout
    // table referenced by the independently versioned billing migration.
    await migratePlatformSchema(new Kysely<PlatformDatabase>({ dialect: instance.dialect }));
    await instance.client.exec(`CREATE TABLE platform_schema_revisions (
      scope TEXT PRIMARY KEY, generation INTEGER NOT NULL,
      fingerprint TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    const newerGeneration = PLATFORM_SCHEMA_REVISION.generation + 1;
    await instance.client.query('INSERT INTO platform_schema_revisions (scope, generation, fingerprint) VALUES ($1, $2, $3)',
      ['core', newerGeneration, 'newer-core']);
    const db = createPlatformDb({ dialect: instance.dialect });
    try {
      await db.ready;
      const tables = await sql<{ connections: string | null; challenges: string | null; jobs: string | null }>`
        SELECT to_regclass('whatsapp_connections')::text AS connections,
          to_regclass('whatsapp_link_challenges')::text AS challenges,
          to_regclass('whatsapp_jobs')::text AS jobs
      `.execute(db.kysely);
      expect(tables.rows[0]).toEqual({ connections: 'whatsapp_connections', challenges: 'whatsapp_link_challenges', jobs: 'whatsapp_jobs' });
      const revision = await sql<{ generation: number; fingerprint: string }>`
        SELECT generation, fingerprint FROM platform_schema_revisions WHERE scope = 'core'
      `.execute(db.kysely);
      expect(revision.rows[0]).toEqual({ generation: newerGeneration, fingerprint: 'newer-core' });
      const channel = await sql<{ generation: number; fingerprint: string }>`
        SELECT generation, fingerprint FROM platform_schema_revisions WHERE scope = 'whatsapp'
      `.execute(db.kysely);
      expect(channel.rows[0]).toEqual(WHATSAPP_SCHEMA_REVISION);
      await runPlatformStartupMigrations(db.kysely);
      const indexes = await sql<{ count: number }>`SELECT count(*)::int AS count FROM pg_indexes
        WHERE indexname LIKE 'idx_whatsapp_%'`.execute(db.kysely);
      expect(indexes.rows[0]?.count).toBe(5);
    } finally { await db.destroy(); }
  });
  it('pins the channel revision to the exact reviewed migration source', async () => {
    const source = await readFile('packages/platform/src/database/migrations/whatsapp.ts');
    expect(WHATSAPP_SCHEMA_REVISION.generation).toBeGreaterThan(0);
    expect(WHATSAPP_SCHEMA_REVISION.fingerprint).toBe(createHash('sha256').update(source).digest('hex'));
  });
});
