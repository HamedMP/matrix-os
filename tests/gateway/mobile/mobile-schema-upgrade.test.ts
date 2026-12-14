import { Kysely, sql } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../../packages/gateway/src/notifications/schema.js";
import { createActionTokenStore, createDeviceStore } from "../../../packages/gateway/src/mobile/action-tokens.js";
import { sha256Hex } from "../../../packages/gateway/src/mobile/device-proof.js";
import { MOBILE_MIGRATIONS, bootstrapMobileDatabase, type MobileDatabase } from "../../../packages/gateway/src/mobile/schema.js";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";

const SECRET = Buffer.alloc(32, 7);

/** The first published shape of migration 1, before any later column. */
const ORIGINAL_V1 = [
  sql`CREATE TABLE mobile_schema_migrations (version INTEGER PRIMARY KEY CHECK (version > 0), name TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  sql`CREATE TABLE mobile_device_capabilities (
    token_hash TEXT PRIMARY KEY, owner_id TEXT NOT NULL, capabilities TEXT[] NOT NULL, device_secret BYTEA NOT NULL, app_build TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  sql`CREATE TABLE mobile_action_tokens (
    token_hash TEXT PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    owner_id TEXT NOT NULL, device_token_hash TEXT NOT NULL, approval_id TEXT NOT NULL,
    approval_revision INTEGER NOT NULL CHECK (approval_revision >= 0),
    action_digest TEXT NOT NULL,
    session_generation INTEGER NOT NULL CHECK (session_generation >= 0),
    allowed TEXT[] NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
    claimed_decision TEXT NULL CHECK (claimed_decision IN ('approve', 'deny')),
    claimed_at TIMESTAMPTZ NULL, consumed_at TIMESTAMPTZ NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  sql`INSERT INTO mobile_schema_migrations (version, name) VALUES (1, 'push_action_tokens')`,
];

describe("mobile schema upgrades a database that ran the first migration (Greptile #4134)", () => {
  let db: Kysely<MobileDatabase> | null = null;
  afterEach(async () => { await db?.destroy(); db = null; });

  it("applies every later migration, and tokens then mint, claim and consume with an outcome", async () => {
    const pglite = await createTestPGlite();
    db = new Kysely<MobileDatabase>({ dialect: pglite.dialect });
    await bootstrapNotificationDatabase(db as unknown as Kysely<NotificationDatabase>);
    for (const statement of ORIGINAL_V1) await statement.execute(db);
    // A device with a live registration, and a token an older bundle minted for it.
    const device = sha256Hex("ExponentPushToken[upgrade]");
    await db.insertInto("notification_push_tokens").values({ token: "ExponentPushToken[upgrade]", owner_id: "u", platform: "ios", created_at: new Date(500), last_seen_at: new Date(500) }).execute();
    await sql`INSERT INTO mobile_action_tokens (token_hash, owner_id, device_token_hash, approval_id, approval_revision, action_digest, session_generation, allowed, expires_at)
      VALUES (${"a".repeat(64)}, 'u', ${device}, 'apr_0', 1, ${"d".repeat(64)}, 1, ARRAY['approve','deny'], ${new Date(60_000)})`.execute(db);
    const { applied } = await bootstrapMobileDatabase(db);
    expect(applied).toEqual(MOBILE_MIGRATIONS.filter((m) => m.version > 1).map((m) => m.version));
    expect(applied.length).toBeGreaterThan(0);
    const store = createActionTokenStore({ db, now: () => 1_000 });
    // That token is bound to no registration, so it never claims (Codex run 2 P0-3).
    await expect(store.claim("a".repeat(64), "approve", SECRET)).resolves.toEqual({ kind: "unregistered" });
    expect(await createDeviceStore({ db }).upsert({ ownerId: "u", tokenHash: device, capabilities: ["actions_v1"], deviceSecret: SECRET, appBuild: "1" })).toBe("saved");
    const approval = { approvalId: "apr_1", revision: 1, actionDigest: "d".repeat(64), sessionGeneration: "gen-3" };
    const minted = await store.mint({ ownerId: "u", deviceTokenHash: device, approval, allowed: ["approve", "deny"], expiresAt: 60_000 });
    await expect(store.claim(minted!.tokenHash, "approve", SECRET)).resolves.toMatchObject({ kind: "claimed" });
    await expect(store.consume(minted!.tokenHash, { result: "applied" })).resolves.toBe(true);
    await expect(store.claim(minted!.tokenHash, "approve", SECRET)).resolves.toEqual({ kind: "settled", result: { result: "applied" } });
  });

  it("requires a fresh capability sync after upgrading timestamp-bound actions", async () => {
    const pglite = await createTestPGlite();
    db = new Kysely<MobileDatabase>({ dialect: pglite.dialect });
    await bootstrapNotificationDatabase(db as unknown as Kysely<NotificationDatabase>);
    for (const statement of ORIGINAL_V1) await statement.execute(db);
    await db.transaction().execute(async (trx) => {
      for (const migration of MOBILE_MIGRATIONS.filter(({ version }) => version > 1 && version <= 4)) {
        await migration.up(trx);
        await trx.insertInto("mobile_schema_migrations").values({ version: migration.version, name: migration.name }).execute();
      }
    });
    const push = "ExponentPushToken[timestamp-binding]";
    const device = sha256Hex(push);
    const created = new Date(500);
    await db.insertInto("notification_push_tokens").values({ token: push, owner_id: "u", platform: "ios", created_at: created, last_seen_at: created }).execute();
    await sql`INSERT INTO mobile_device_capabilities (token_hash, owner_id, capabilities, device_secret, app_build)
      VALUES (${device}, 'u', ARRAY['actions_v1'], ${SECRET}, '1')`.execute(db);
    const old = "b".repeat(64);
    await sql`INSERT INTO mobile_action_tokens (token_hash, owner_id, device_token_hash, approval_id, approval_revision,
      action_digest, session_generation, allowed, expires_at, registration_created_at)
      VALUES (${old}, 'u', ${device}, 'apr_0', 1, ${"d".repeat(64)}, 'generation', ARRAY['approve'], ${new Date(60_000)}, ${created})`.execute(db);

    await bootstrapMobileDatabase(db);
    const store = createActionTokenStore({ db, now: () => 1_000 });
    const mint = () => store.mint({
      ownerId: "u", deviceTokenHash: device,
      approval: { approvalId: "apr_1", revision: 1, actionDigest: "d".repeat(64), sessionGeneration: "generation" },
      allowed: ["approve"], expiresAt: 60_000,
    });

    await expect(store.claim(old, "approve", SECRET)).resolves.toEqual({ kind: "unregistered" });
    await expect(mint()).resolves.toBeNull();
    expect(await createDeviceStore({ db }).upsert({ ownerId: "u", tokenHash: device, capabilities: ["actions_v1"], deviceSecret: SECRET, appBuild: "1" })).toBe("saved");
    const fresh = await mint();
    expect(fresh).not.toBeNull();
    await expect(store.claim(fresh!.tokenHash, "approve", SECRET)).resolves.toMatchObject({ kind: "claimed" });
  });
});
