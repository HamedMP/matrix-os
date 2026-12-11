import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createActionTokenStore, createDeviceStore } from "../../../packages/gateway/src/mobile/action-tokens.js";
import { sha256Hex } from "../../../packages/gateway/src/mobile/device-proof.js";
import { bootstrapMobileDatabase, type MobileDatabase } from "../../../packages/gateway/src/mobile/schema.js";
import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../../packages/gateway/src/notifications/schema.js";

const databaseUrl = process.env.MATRIX_TEST_POSTGRES_URL;
const pushToken = "ExponentPushToken[claim-lock-test]";
const tokenHash = sha256Hex(pushToken);
const oldSecret = Buffer.alloc(32, 1);
const newSecret = Buffer.alloc(32, 2);

// The in-process PGlite suite cannot exercise independent PostgreSQL row locks.
describe.skipIf(!databaseUrl)("mobile push races across independent PostgreSQL connections", () => {
  let admin: pg.Pool;
  let writer: pg.Pool;
  let db: Kysely<MobileDatabase>;
  let schema: string;
  let applicationPid: number;

  beforeEach(async () => {
    schema = `mobile_actions_${randomUUID().replaceAll("-", "")}`;
    admin = new pg.Pool({ connectionString: databaseUrl, max: 1 });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    const config = {
      connectionString: databaseUrl,
      max: 1,
      options: `-c search_path=${schema} -c statement_timeout=5000`,
    };
    writer = new pg.Pool(config);
    db = new Kysely({ dialect: new PostgresDialect({ pool: new pg.Pool(config) }) });
    applicationPid = (await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(db)).rows[0]!.pid;
    await bootstrapNotificationDatabase(db as unknown as Kysely<NotificationDatabase>);
    await bootstrapMobileDatabase(db);
    await db.insertInto("notification_push_tokens").values({
      token: pushToken, owner_id: "old-owner", platform: "ios", created_at: new Date(), last_seen_at: new Date(),
    }).execute();
    expect(await saveOldGrant()).toBe("saved");
  });

  afterEach(async () => {
    await writer?.end();
    await db?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin?.end();
  });

  function saveOldGrant() {
    return createDeviceStore({ db }).upsert({
      ownerId: "old-owner", tokenHash, capabilities: ["actions_v1"], deviceSecret: oldSecret, appBuild: "1",
    });
  }

  async function saveReplacementGrant(connection: pg.PoolClient) {
    await connection.query(`UPDATE mobile_device_capabilities
      SET owner_id = delivery.owner_id, device_secret = $1, registration_generation = delivery.registration_generation
      FROM notification_push_tokens AS delivery
      WHERE delivery.token = $2 AND mobile_device_capabilities.token_hash = $3`, [newSecret, pushToken, tokenHash]);
  }

  async function completeOverlap<T>(write: (connection: pg.PoolClient) => Promise<void>, operation: () => Promise<T>) {
    const connection = await writer.connect();
    let committed = false;
    try {
      await connection.query("BEGIN");
      await write(connection);
      let completed = false;
      const result = Promise.allSettled([operation()]).finally(() => { completed = true; });
      // Wait until the operation has either finished or reached the writer's lock.
      const deadline = Date.now() + 2_000;
      let blocked = false;
      while (!completed && !blocked && Date.now() < deadline) {
        const state = await admin.query<{ blocked: boolean }>(
          "SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked", [applicationPid],
        );
        blocked = state.rows[0]!.blocked;
        if (!completed && !blocked) await delay(10);
      }
      const observed = completed || blocked;
      await connection.query("COMMIT");
      committed = true;
      const [settled] = await result;
      if (settled.status === "rejected") throw settled.reason;
      expect(observed).toBe(true);
      return { outcome: settled.value, blocked };
    } finally {
      try {
        if (!committed) await connection.query("ROLLBACK");
      } finally {
        connection.release();
      }
    }
  }

  it("orders an approval claim behind a pending device revocation", async () => {
    const tokens = createActionTokenStore({ db });
    const minted = await tokens.mint({
      ownerId: "old-owner", deviceTokenHash: tokenHash,
      approval: { approvalId: "approval", revision: 1, actionDigest: "a".repeat(64), sessionGeneration: "session" },
      allowed: ["approve"], expiresAt: Date.now() + 60_000,
    });
    expect(minted).not.toBeNull();

    const { outcome, blocked } = await completeOverlap(async (connection) => {
      await connection.query("DELETE FROM notification_push_tokens WHERE token = $1", [pushToken]);
    }, () => tokens.claim(minted!.tokenHash, "approve", oldSecret));

    expect(outcome).toEqual({ kind: "unregistered" });
    expect(blocked).toBe(true);
    await expect(tokens.lookup(minted!.tokenHash)).resolves.toMatchObject({ claimedDecision: null });
  });

  it("preserves the new owner's capabilities when the prior owner tries to update them", async () => {
    const { outcome } = await completeOverlap(async (connection) => {
      await connection.query("UPDATE notification_push_tokens SET owner_id = 'new-owner' WHERE token = $1", [pushToken]);
      await saveReplacementGrant(connection);
    }, saveOldGrant);

    expect(outcome).toBe("unknown_token");
    await expect(createDeviceStore({ db }).get(tokenHash)).resolves.toMatchObject({ ownerId: "new-owner", deviceSecret: newSecret });
  });

  it("keeps a fresh grant when registration and capability refresh overlap the orphan sweep", async () => {
    await db.deleteFrom("notification_push_tokens").where("token", "=", pushToken).execute();
    const devices = createDeviceStore({ db });
    const { outcome } = await completeOverlap(async (connection) => {
      await connection.query("INSERT INTO notification_push_tokens (token, owner_id, platform) VALUES ($1, 'old-owner', 'ios')", [pushToken]);
      await saveReplacementGrant(connection);
    }, devices.sweepOrphans);

    expect(outcome).toBe(0);
    await expect(devices.get(tokenHash)).resolves.toMatchObject({ deviceSecret: newSecret });
  });
});
