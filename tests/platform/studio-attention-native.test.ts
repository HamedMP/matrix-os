// WS-15 P1 on a19f8df91a: the per-owner item cap and undo-event limit are owner-wide, so writers on different items
// must serialize per owner. PGlite has one SQL session and the shared native fixture pools one connection, so this
// suite makes its own throwaway database on the disposable native server (MATRIX_PLATFORM_FIXTURE_POSTGRES_URL, the
// same literal-loopback admin database rule as the fixture helper) and writes over 8 pooled connections.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import type { AttentionItemRef } from "@matrix-os/contracts/studio";
import { migrateStudioAttention } from "../../packages/platform/src/studio-attention/migration.js";
import { createStudioAttentionRepository, type StudioAttentionDatabase } from "../../packages/platform/src/studio-attention/repository.js";

const url = process.env.MATRIX_PLATFORM_FIXTURE_POSTGRES_URL;
function adminUrl(value: string): URL {
  const parsed = new URL(value);
  if (!["postgres:", "postgresql:"].includes(parsed.protocol) || !["127.0.0.1", "[::1]"].includes(parsed.hostname)
    || parsed.pathname !== "/matrix_ci_platform_fixture_admin" || parsed.search || parsed.hash) {
    throw new Error("native attention suite requires the literal-loopback disposable admin database");
  }
  return parsed;
}

let admin: pg.Pool | undefined;
let db: Kysely<StudioAttentionDatabase> | undefined;
let name: string | undefined;

beforeAll(async () => {
  if (!url) return;
  admin = new pg.Pool({ connectionString: adminUrl(url).href, max: 1 });
});
afterEach(async () => {
  await db?.destroy();
  db = undefined;
  if (name) await admin!.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  name = undefined;
});
afterAll(async () => { await admin?.end(); });

async function freshDb(): Promise<Kysely<StudioAttentionDatabase>> {
  name = `matrix_attention_native_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  await admin!.query(`CREATE DATABASE "${name}"`);
  const target = adminUrl(url!);
  target.pathname = `/${name}`;
  db = new Kysely<StudioAttentionDatabase>({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: target.href, max: 8 }) }) });
  await migrateStudioAttention(db as never);
  return db;
}

const chat = (id: string): AttentionItemRef => ({ kind: "chat", computerId: "local", chatId: id });
const count = async (table: "studio_attention_items" | "studio_attention_events", owner: string) =>
  Number((await sql<{ n: string }>`SELECT count(*) AS n FROM ${sql.table(table)} WHERE owner = ${owner}`.execute(db!)).rows[0]!.n);

describe.skipIf(!url)("studio attention owner-wide bounds on native PostgreSQL", () => {
  it("keeps the item cap exact when writers on different items race", async () => {
    const repo = createStudioAttentionRepository(await freshDb(), { maxItems: 3 });
    await repo.set("user_alice", { item: chat("seed-1"), action: { type: "archive" } });
    await repo.set("user_alice", { item: chat("seed-2"), action: { type: "archive" } });
    for (let round = 0; round < 5; round += 1) {
      await sql`DELETE FROM studio_attention_items WHERE owner = 'user_alice' AND item_key NOT IN ('chat|local|seed-1', 'chat|local|seed-2')`.execute(db!);
      const results = await Promise.all(Array.from({ length: 8 }, (_, i) => repo.set("user_alice", { item: chat(`r${round}-${i}`), action: { type: "archive" } })));
      expect(results.filter((result) => result.status === "committed")).toHaveLength(1);
      expect(await count("studio_attention_items", "user_alice")).toBe(3);
    }
  });

  it("keeps undo events within the owner limit when writers on different items race", async () => {
    const repo = createStudioAttentionRepository(await freshDb(), { eventLimit: 3 });
    for (let round = 0; round < 5; round += 1) {
      const results = await Promise.all(Array.from({ length: 8 }, (_, i) => repo.set("user_alice", { item: chat(`e${round}-${i}`), action: { type: "archive" } })));
      expect(results.every((result) => result.status === "committed")).toBe(true);
      expect(await count("studio_attention_events", "user_alice")).toBeLessThanOrEqual(3);
    }
  });

  it("does not hold one owner's writers behind another owner's", async () => {
    const repo = createStudioAttentionRepository(await freshDb(), { maxItems: 1 });
    const results = await Promise.all(["user_a", "user_b", "user_c", "user_d"].map((owner) => repo.set(owner, { item: chat("only"), action: { type: "archive" } })));
    expect(results.every((result) => result.status === "committed")).toBe(true);
  });
});
