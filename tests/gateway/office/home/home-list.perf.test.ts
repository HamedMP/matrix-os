/**
 * Performance budget (spec 2788 §10): the home list answers 50 items in under
 * 150 ms at p95 over 500 rows on Postgres, `stat` reconciliation included.
 * Runs on a real Postgres when MATRIX_TEST_POSTGRES_URL is set (PGlite otherwise,
 * which is slower, so the budget is asserted only on Postgres).
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import { createTestPGlite } from "../../../helpers/pglite-test-helper.js";
import { bootstrapOfficeHomeDatabase, type OfficeHomeDatabase } from "../../../../packages/gateway/src/office/home/database.js";
import { OfficeHomeRepository } from "../../../../packages/gateway/src/office/home/repository.js";
import { OfficeHomeService } from "../../../../packages/gateway/src/office/home/service.js";

const url = process.env.MATRIX_TEST_POSTGRES_URL;
/** This suite's own schema, so it never shares tables with the race suite. */
const SCHEMA = "ws10_office_home_perf";
const OWNER = "perf_owner";
let db: Kysely<OfficeHomeDatabase>;
let home: string;
let service: OfficeHomeService;

beforeAll(async () => {
  if (url) {
    const setup = new pg.Client({ connectionString: url });
    await setup.connect();
    await setup.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);
    await setup.end();
  }
  db = url
    ? new Kysely<OfficeHomeDatabase>({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: url, max: 4, options: `-c search_path=${SCHEMA}` }) }) })
    : new Kysely<OfficeHomeDatabase>({ dialect: (await createTestPGlite()).dialect });
  if (url) {
    await sql`DROP TABLE IF EXISTS office_home_items`.execute(db);
    await sql`DROP TABLE IF EXISTS office_home_schema_migrations`.execute(db);
  }
  await bootstrapOfficeHomeDatabase(db);
  home = await mkdtemp(join(tmpdir(), "office-perf-"));
  await mkdir(join(home, "docs"));
  const repository = new OfficeHomeRepository(db);
  const entries = Array.from({ length: 500 }, (_, i) => ({ path: `docs/f-${String(i).padStart(3, "0")}.docx`, openedAt: new Date(Date.UTC(2026, 10, 1) + i * 60_000).toISOString() }));
  await Promise.all(entries.slice(-50).map((entry) => writeFile(join(home, entry.path), "x")));
  for (let i = 0; i < entries.length; i += 100) await repository.import(OWNER, "docs", entries.slice(i, i + 100));
  service = new OfficeHomeService({ homePath: home, repository });
}, 60_000);

afterAll(async () => { await db.destroy(); await rm(home, { recursive: true, force: true }); });

describe("office home list budget (§10)", () => {
  // Fault: the list or its stat reconciliation regresses past the 150 ms p95 budget.
  it("lists 50 of 500 rows within budget", async () => {
    const samples: number[] = [];
    for (let i = 0; i < 20; i++) {
      const start = performance.now();
      const reply = await service.list(OWNER, { app: "docs", view: "recent", limit: 50 });
      samples.push(performance.now() - start);
      expect(reply.items).toHaveLength(50);
    }
    samples.sort((a, b) => a - b);
    const p95 = samples[Math.ceil(samples.length * 0.95) - 1]!;
    if (url) expect(p95).toBeLessThan(150);
    else expect(p95).toBeLessThan(2_000);
  });
});
