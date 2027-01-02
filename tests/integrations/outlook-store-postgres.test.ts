import { randomUUID } from "node:crypto";
import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import { describe, expect, it, vi } from "vitest";
import { createPlatformDb } from "../../packages/gateway/src/platform-db.js";

const databaseUrl = process.env.MATRIX_TEST_POSTGRES_URL;
const service = "microsoft_outlook";

function latch() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { release, wait };
}

describe.skipIf(!databaseUrl)("Matrix Outlook persistence on pooled PostgreSQL", () => {
  it.each(["reconnect", "disconnect"] as const)("serializes concurrent reconnect and disconnect when %s arrives first", async first => {
    if (!databaseUrl || !/(?:^|_)test(?:_|$)/.test(new URL(databaseUrl).pathname.slice(1))) {
      throw new Error("A dedicated Outlook test database is required");
    }
    const schema = `outlook_${randomUUID().replaceAll("-", "")}`;
    const admin = new Kysely<Record<string, never>>({ dialect: new PostgresDialect({
      pool: new pg.Pool({ connectionString: databaseUrl, max: 2, statement_timeout: 7_000 }),
    }) });
    const dialect = (name: string) => new PostgresDialect({ pool: new pg.Pool({
      connectionString: databaseUrl, max: 1, application_name: `${schema}_${name}`,
      options: `-c search_path=${schema} -c statement_timeout=7000`,
    }) });
    const reconnectDb = createPlatformDb({ dialect: dialect("reconnect") });
    const disconnectDb = createPlatformDb({ dialect: dialect("disconnect") });
    try {
      await sql`CREATE SCHEMA ${sql.id(schema)}`.execute(admin);
      await reconnectDb.migrate();
      await reconnectDb.outlook.migrate();
      const owner = await reconnectDb.createUser({
        clerkId: "user_owner", handle: "owner", displayName: "Owner",
        email: "owner@example.com", containerId: "owner-machine",
      });
      const input = {
        userId: owner.id, service, account: { id: "microsoft-user", email: "owner@example.com" },
        scopes: ["User.Read", "Mail.ReadWrite"], encrypt: () => "initial",
      } as const;
      const existing = await reconnectDb.outlook.link(input);
      const reconnect = () => reconnectDb.outlook.link({ ...input, encrypt: () => "new-authorization", replace: {
        connectionId: existing.id, expectedProviderRef: existing.pipedream_account_id,
        graphAccountId: input.account.id,
      } });
      const disconnect = () => disconnectDb.outlook.disconnect(owner.id, existing.id);
      const operations = { reconnect, disconnect };
      const second = first === "reconnect" ? "disconnect" : "reconnect";
      const held = latch();
      const releaseOwner = latch();
      const holder = admin.transaction().execute(async tx => {
        await sql`SELECT id FROM ${sql.id(schema, "users")} WHERE id = ${owner.id} FOR UPDATE`.execute(tx);
        held.release();
        await releaseOwner.wait;
      });
      const pending: Array<Promise<PromiseSettledResult<unknown>[]>> = [];
      try {
        await Promise.race([held.wait, holder]);
        for (const operation of [first, second]) {
          pending.push(Promise.allSettled([operations[operation]()]));
          await vi.waitFor(async () => {
            const result = await sql`SELECT pid FROM pg_stat_activity
              WHERE application_name = ${`${schema}_${operation}`}
                AND wait_event_type = 'Lock' AND query LIKE '%"users"%'`.execute(admin);
            expect(result.rows).toHaveLength(1);
          }, { timeout: 2_000, interval: 20 });
        }
        releaseOwner.release();
        await holder;
        const [[firstResult], [secondResult]] = await Promise.all(pending);
        if (first === "reconnect") {
          expect(firstResult).toMatchObject({ status: "fulfilled", value: { id: existing.id } });
          expect(secondResult).toEqual({ status: "fulfilled", value: true });
        } else {
          expect(firstResult).toEqual({ status: "fulfilled", value: true });
          expect(secondResult).toMatchObject({ status: "rejected", reason: { code: "consent_required" } });
        }
        await expect(reconnectDb.getConnectedService(existing.id)).resolves.toMatchObject({ status: "revoked" });
        const result = await sql<{ count: number }>`SELECT count(*)::int AS count
          FROM ${sql.id(schema, "matrix_outlook_grants")} WHERE user_id = ${owner.id}`.execute(admin);
        expect(result.rows).toEqual([{ count: 0 }]);
      } finally {
        releaseOwner.release();
        await Promise.allSettled([holder, ...pending]);
      }
    } finally {
      try {
        await Promise.all([reconnectDb.destroy(), disconnectDb.destroy()]);
        await sql`DROP SCHEMA IF EXISTS ${sql.id(schema)} CASCADE`.execute(admin);
      } finally {
        await admin.destroy();
      }
    }
  }, 15_000);
});
