import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Kysely } from "kysely";
import { runDiscoveryMigrations } from "../../../packages/gateway/src/discovery/database.js";
import { appendDiscoveryEvent, listDiscoveryEvents } from "../../../packages/gateway/src/discovery/events.js";
import { ProgrammeService } from "../../../packages/gateway/src/discovery/programme-service.js";
import { PROGRAMME_LIMITS } from "../../../packages/contracts/src/discovery/index.js";
import { createPostgresSchema, POSTGRES_URL } from "./postgres-helpers.js";


describe.skipIf(!POSTGRES_URL)("Discover on real PostgreSQL: concurrency", () => {
  let pg: Awaited<ReturnType<typeof createPostgresSchema>>;
  let dbs: Kysely<any>[];
  beforeEach(async () => { pg = await createPostgresSchema(); dbs = []; });
  afterEach(async () => { await pg.destroy(...dbs); });
  const connect = () => { const db = pg.connect(); dbs.push(db); return db; };

  it("lets two gateways migrate a fresh database at the same time", async () => {
    const [a, b] = [connect(), connect()];
    const results = await Promise.all([runDiscoveryMigrations(a), runDiscoveryMigrations(b)]);
    expect([...results[0], ...results[1]].sort((x, y) => x - y)).toEqual((await a.selectFrom("discovery_schema_migrations").select("version").orderBy("version").execute()).map((r) => r.version));
  });

  it("holds the per-owner programme cap under concurrent creates", async () => {
    const db = connect();
    const limits = PROGRAMME_LIMITS as { programmesPerOwnerMax: number };
    const saved = limits.programmesPerOwnerMax;
    limits.programmesPerOwnerMax = 2;
    try {
      await runDiscoveryMigrations(db);
      const programmes = new ProgrammeService({ db: db as never, ownerId: "owner_1", host: { kind: "creator_computer", label: "x" } });
      const results = await Promise.allSettled([0, 1, 2, 3].map(() => programmes.create("owner_1", { title: "P", teams: ["Ops"], weeks: 4 })));
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
      expect(Number((await db.selectFrom("discovery_programmes").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow()).n)).toBe(2);
    } finally {
      limits.programmesPerOwnerMax = saved;
    }
  });

  it("never lets a cursor pass an event whose transaction commits later", async () => {
    const db = connect();
    await runDiscoveryMigrations(db);
    const now = new Date();
    await db.insertInto("discovery_programmes").values({ id: "dpg_aaaaaaaaaaaaaaaaaaaaaaaaaa", owner_id: "o", title: "P", purpose: "", teams: JSON.stringify(["Ops"]), weeks: 4, status: "active", host_kind: "org_computer", host_label: "x", created_by: "o", started_at: now, created_at: now, updated_at: now } as never).execute();
    const pid = "dpg_aaaaaaaaaaaaaaaaaaaaaaaaaa";
    let releaseFirst!: () => void;
    const held = new Promise<void>((r) => { releaseFirst = r; });
    let inserted!: () => void;
    const firstInserted = new Promise<void>((r) => { inserted = r; });
    const first = db.transaction().execute(async (trx) => {
      await appendDiscoveryEvent(trx, pid, "programme.updated", { n: 1 }, new Date());
      inserted();
      await held;
    });
    await firstInserted;
    // A later writer is not blocked (no lock to deadlock on) and commits first.
    await db.transaction().execute(async (trx) => appendDiscoveryEvent(trx, pid, "programme.updated", { n: 2 }, new Date()));
    const early = await listDiscoveryEvents(db, pid, 0);
    expect(early.items).toEqual([]);
    expect(early.cursor).toBe(0);
    releaseFirst();
    await first;
    expect((await listDiscoveryEvents(db, pid, early.cursor)).items.map((e) => e.payload.n)).toEqual([1, 2]);
  });
});
