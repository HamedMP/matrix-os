import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { createBrainHarness, type BrainHarness } from "../../gateway/brain/brain-test-support.js";

/**
 * Spec 2785 §10: search server p95 ≤ 300 ms at 100k items on the CI Postgres service, and an edit
 * through the API searchable within 1 s. This lane seeds 20k items into the real index and measures
 * the real HTTP route; on the in-process PGlite fallback it allows 2x (single-threaded WASM).
 */
const ITEMS = 20_000;
const QUERIES = ["passport renewal", "lisbon trip", "pricing", "quarterly report", "birthday gift", "insurance", "plants", "dentist", "zxqv-nothing"];
const realPostgres = Boolean(process.env.MATRIX_TEST_POSTGRES_URL);
const P95_BUDGET_MS = realPostgres ? 300 : 600;

const WORDS = ["passport", "renewal", "lisbon", "trip", "pricing", "report", "quarterly", "birthday", "gift", "insurance", "plants", "dentist", "meeting", "garden", "invoice", "flight", "hotel", "notes", "project", "launch"];

describe("Brain search latency (perf lane)", () => {
  let h: BrainHarness;
  beforeAll(async () => {
    // The seeded rows have no files on disk; without the watcher, reconcile does not remove them.
    h = await createBrainHarness({ watchVault: false });
    await h.request("/notes", { method: "PUT", body: JSON.stringify({ path: "Inbox/Seed.md", content: "seed", baseEtag: null }), headers: { "content-type": "application/json" } });
    const source = await h.db.selectFrom("brain_sources").select("id").executeTakeFirstOrThrow();
    const words = `ARRAY[${WORDS.map((word) => `'${word}'`).join(",")}]`;
    await sql.raw(`INSERT INTO brain_items (source_id, scope_id, external_id, kind, title, body, path, occurred_at, content_hash)
      SELECT '${source.id}', 'user_owner', 'Bulk/n' || g || '.md', 'note',
        'Note ' || g || ' ' || (${words})[1 + g % 20],
        repeat((${words})[1 + (g * 7) % 20] || ' ' || (${words})[1 + (g * 13) % 20] || ' and some ordinary words about the day. ', 12),
        'Bulk/n' || g || '.md', now() - (g || ' minutes')::interval, md5(g::text)
      FROM generate_series(1, ${ITEMS}) g`).execute(h.db);
    await sql`ANALYZE brain_items`.execute(h.db);
  }, 120_000);
  afterAll(async () => { await h?.close(); });

  it(`answers search p95 within ${P95_BUDGET_MS} ms over ${ITEMS.toLocaleString()} items`, async () => {
    const timings: number[] = [];
    let matched = 0;
    for (let round = 0; round < 3; round++) {
      for (const q of QUERIES) {
        const started = performance.now();
        const res = await h.request(`/search?q=${encodeURIComponent(q)}`);
        timings.push(performance.now() - started);
        expect(res.status).toBe(200);
        matched += (await res.json()).groups[0]?.total ?? 0;
      }
    }
    timings.sort((a, b) => a - b);
    const p95 = timings[Math.floor(timings.length * 0.95) - 1]!;
    console.warn(`[perf] brain search p95 ${p95.toFixed(1)} ms over ${timings.length} queries (${realPostgres ? "postgres" : "pglite"})`);
    // Never a vacuous pass: the corpus really matched.
    expect(matched).toBeGreaterThan(0);
    expect(p95).toBeLessThanOrEqual(P95_BUDGET_MS);
  }, 120_000);

  it("makes an API edit searchable within 1 s", async () => {
    const started = performance.now();
    await h.request("/notes", { method: "PUT", body: JSON.stringify({ path: "Inbox/Fresh.md", content: "quixotic aardvark", baseEtag: null }), headers: { "content-type": "application/json" } });
    const res = await (await h.request("/search?q=aardvark")).json();
    expect(res.groups[0]?.total).toBe(1);
    expect(performance.now() - started).toBeLessThan(1_000);
  }, 30_000);
});
