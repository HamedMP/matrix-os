// WS-15 P1 (section 89): at 127 identities, two PostgreSQL sessions writing first choices for different computers
// must not both commit, or the 128-row list hides a choice the owner was told was saved. Needs real PostgreSQL (two
// connections); PGlite serializes everything. Run with MATRIX_TEST_POSTGRES_URL (DEVBUILD.md throwaway databases).
import { randomBytes } from "node:crypto";
import pg from "pg";
import { Kysely, PostgresDialect, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_COMPUTER_IDENTITIES } from "@matrix-os/contracts/studio";
import { migrateComputerIdentities } from "../../packages/platform/src/computer-identities/migration.js";
import { createComputerIdentityRepository, type ComputerIdentityDatabase } from "../../packages/platform/src/computer-identities/repository.js";

const url = process.env.MATRIX_TEST_POSTGRES_URL;
const ROUNDS = 25;
// Every connection works in a schema of its own run, so the test never touches the database's default schema.
const schema = `cid_race_${randomBytes(6).toString("hex")}`;

describe.skipIf(!url)("computer identity cap on real PostgreSQL (two connections)", () => {
  const connections: Kysely<ComputerIdentityDatabase>[] = [];
  let admin: Kysely<unknown>;
  beforeAll(async () => {
    admin = new Kysely<unknown>({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: url, max: 1 }) }) });
    await sql`CREATE SCHEMA ${sql.id(schema)}`.execute(admin);
    // pg merges fields parsed from the URL over the config object, so the schema goes in the URL itself (replacing
    // any options the supplied URL carries) and is checked on every connection before anything runs (WS-15).
    const scoped = new URL(url!);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    for (let i = 0; i < 2; i++) {
      connections.push(new Kysely<ComputerIdentityDatabase>({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: scoped.href, max: 1 }) }) }));
    }
    for (const db of connections) {
      const current = (await sql<{ schema: string }>`SELECT current_schema() AS schema`.execute(db)).rows[0]?.schema;
      if (current !== schema) throw new Error("race fixture is not isolated in its own schema");
    }
    await migrateComputerIdentities(connections[0]! as never);
  });
  afterAll(async () => {
    for (const db of connections) await db.destroy();
    await sql`DROP SCHEMA IF EXISTS ${sql.id(schema)} CASCADE`.execute(admin);
    await admin.destroy();
  });

  it("commits one of two racing first choices at the cap, refuses the other, and lists every committed one", async () => {
    const [a, b] = connections.map((db) => createComputerIdentityRepository(db));
    for (let round = 0; round < ROUNDS; round++) {
      const owner = `user_race_${round}`;
      await sql`INSERT INTO computer_identities (owner, computer_id, color, emoji, icon, revision, updated_at)
        SELECT ${owner}, 'ssh:m' || i, 'slate', '🐇', NULL, 1, now() FROM generate_series(1, ${MAX_COMPUTER_IDENTITIES - 1}) AS i`.execute(connections[0]!);
      const results = await Promise.all([
        a!.set(owner, { computerId: "computer:primary", identity: { color: "cyan", emoji: "🦊" }, baseRevision: 0 }),
        b!.set(owner, { computerId: "node:84a35041-c77f-4272-887c-bda44724ae09", identity: { color: "pink", emoji: "🐙" }, baseRevision: 0 }),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual(["committed", "limit"]);
      const listed = await a!.list(owner);
      expect(listed).toHaveLength(MAX_COMPUTER_IDENTITIES);
      const committed = results.flatMap((result) => result.status === "committed" ? [result.state.computerId] : []);
      for (const computerId of committed) expect(listed.some((record) => record.computerId === computerId)).toBe(true);
    }
  });
});
