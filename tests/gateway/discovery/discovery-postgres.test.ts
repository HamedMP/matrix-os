import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Kysely } from "kysely";
import { runDiscoveryMigrations } from "../../../packages/gateway/src/discovery/database.js";
import { appendDiscoveryEvent, listDiscoveryEvents } from "../../../packages/gateway/src/discovery/events.js";
import { createPostgresSchema, POSTGRES_URL } from "./postgres-helpers.js";

const settledWithin = async (promise: Promise<unknown>, ms: number) => Promise.race([promise.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);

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

  it("commits a programme's events in seq order, so a cursor never passes a later commit", async () => {
    const db = connect();
    await runDiscoveryMigrations(db);
    const now = new Date();
    await db.insertInto("discovery_programmes").values({ id: "dpg_aaaaaaaaaaaaaaaaaaaaaaaaaa", owner_id: "o", title: "P", purpose: "", teams: JSON.stringify(["Ops"]), weeks: 4, status: "active", host_kind: "org_computer", host_label: "x", created_by: "o", started_at: now, created_at: now, updated_at: now } as never).execute();
    const pid = "dpg_aaaaaaaaaaaaaaaaaaaaaaaaaa";
    let releaseFirst!: () => void;
    const held = new Promise<void>((r) => { releaseFirst = r; });
    const first = db.transaction().execute(async (trx) => {
      await appendDiscoveryEvent(trx, pid, "programme.updated", { n: 1 }, new Date());
      await held;
    });
    await new Promise((r) => setTimeout(r, 100));
    const second = db.transaction().execute(async (trx) => appendDiscoveryEvent(trx, pid, "programme.updated", { n: 2 }, new Date()));
    expect(await settledWithin(second, 300)).toBe(false);
    expect((await listDiscoveryEvents(db, pid, 0)).items).toEqual([]);
    releaseFirst();
    await Promise.all([first, second]);
    expect((await listDiscoveryEvents(db, pid, 0)).items.map((e) => e.payload.n)).toEqual([1, 2]);
  });
});
