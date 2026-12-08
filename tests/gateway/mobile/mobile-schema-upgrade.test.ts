import { Kysely, sql } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../../packages/gateway/src/notifications/schema.js";
import { createActionTokenStore } from "../../../packages/gateway/src/mobile/action-tokens.js";
import { MOBILE_MIGRATIONS, bootstrapMobileDatabase, type MobileDatabase } from "../../../packages/gateway/src/mobile/schema.js";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";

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
    const { applied } = await bootstrapMobileDatabase(db);
    expect(applied).toEqual(MOBILE_MIGRATIONS.filter((m) => m.version > 1).map((m) => m.version));
    expect(applied.length).toBeGreaterThan(0);
    const store = createActionTokenStore({ db, now: () => 1_000 });
    const approval = { approvalId: "apr_1", revision: 1, actionDigest: "d".repeat(64), sessionGeneration: "gen-3" };
    const minted = await store.mint({ ownerId: "u", deviceTokenHash: "e".repeat(64), approval, allowed: ["approve", "deny"], expiresAt: 60_000 });
    await expect(store.claim(minted!.tokenHash, "approve")).resolves.toMatchObject({ kind: "claimed" });
    await expect(store.consume(minted!.tokenHash, { result: "applied" })).resolves.toBe(true);
    await expect(store.claim(minted!.tokenHash, "approve")).resolves.toEqual({ kind: "settled", result: { result: "applied" } });
  });
});
