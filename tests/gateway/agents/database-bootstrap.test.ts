import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AGENTS_MIGRATIONS, bootstrapAgentsDatabase, type AgentsMigration } from "../../../packages/gateway/src/agents/database.js";
import { createAgentsTestDb } from "./support.js";

describe("agents database bootstrap", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  beforeEach(async () => { fixture = await createAgentsTestDb(); });
  afterEach(async () => { await fixture.close(); });

  it("applies each version once and is a no-op the second time", async () => {
    const first = await bootstrapAgentsDatabase(fixture.db);
    expect(first.applied).toEqual(AGENTS_MIGRATIONS.map((m) => m.version));
    const ledger = await fixture.db.selectFrom("agents_schema_migrations").select("version").execute();
    expect(ledger.map((row) => row.version)).toEqual(AGENTS_MIGRATIONS.map((m) => m.version));
    expect((await bootstrapAgentsDatabase(fixture.db)).applied).toEqual([]);
  });

  it("applies every missing version in order when the ledger has gaps (stacks land out of order)", async () => {
    const ran: number[] = [];
    const fake = (version: number): AgentsMigration => ({
      version, name: `fake_v${version}`,
      async up(trx) {
        ran.push(version);
        await sql`SELECT 1`.execute(trx);
      },
    });
    // A bundle that already applied v1 and v6 (race, Stack B) must still apply v2..v5.
    await bootstrapAgentsDatabase(fixture.db, [AGENTS_MIGRATIONS[0]!, fake(6)]);
    ran.length = 0;
    const result = await bootstrapAgentsDatabase(fixture.db, [AGENTS_MIGRATIONS[0]!, fake(5), fake(3), fake(6), fake(2), fake(4)]);
    expect(result.applied).toEqual([2, 3, 4, 5]);
    expect(ran).toEqual([2, 3, 4, 5]);
  });

  it("leaves the tables usable for an older bundle that only knows v1", async () => {
    await bootstrapAgentsDatabase(fixture.db);
    await bootstrapAgentsDatabase(fixture.db, [AGENTS_MIGRATIONS[0]!]);
    const count = await fixture.db.selectFrom("agent_inbox_items").select(sql<string>`count(*)`.as("n")).executeTakeFirstOrThrow();
    expect(Number(count.n)).toBe(0);
  });
});
