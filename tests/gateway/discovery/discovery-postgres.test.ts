import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Kysely } from "kysely";
import { runDiscoveryMigrations } from "../../../packages/gateway/src/discovery/database.js";
import { appendDiscoveryEvent, listDiscoveryEvents } from "../../../packages/gateway/src/discovery/events.js";
import { createPostgresSchema, POSTGRES_URL, sql } from "./postgres-helpers.js";
import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { CONSENT_POLICY_VERSION, defaultInterviewDraft } from "../../../packages/contracts/src/discovery/index.js";
import { hostKeyFromBytes } from "../../../packages/gateway/src/discovery/host-key.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { headerActor, programmeBody, req, staticGate } from "./helpers.js";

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

describe.skipIf(!POSTGRES_URL)("Discover on real PostgreSQL: interview and session races", () => {
  let pg: Awaited<ReturnType<typeof createPostgresSchema>>;
  let db: Kysely<any>;
  let runtime: DiscoveryRuntime;
  let app: Hono;
  let pid: string;
  let iid: string;

  beforeEach(async () => {
    pg = await createPostgresSchema();
    db = pg.connect(8);
    runtime = await startDiscovery({ kysely: db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, hostKey: hostKeyFromBytes(randomBytes(32)), mailer: { sendInvite: async () => undefined } });
    app = new Hono().route("/api/discovery", runtime.routes);
    pid = (await runtime.programmes!.create("owner_1", programmeBody)).programme.id;
    const draft = { ...defaultInterviewDraft(["Finance"]), title: "Paying suppliers", goals: ["Map it"], topics: [{ id: "receiving", title: "Receiving", required: true, questions: ["Where does an invoice arrive?", "Who checks it?"] }] };
    iid = (await runtime.interviews!.publish(pid, (await runtime.interviews!.create(pid, "owner_1", draft)).id, 1)).id;
  });
  afterEach(async () => { await runtime.close(); await pg.destroy(db); });
  const call = (path: string, init: Parameters<typeof req>[1] = {}) => app.request(req(`/api/discovery/programmes/${pid}${path}`, init));

  it("refuses invitations that wait behind an archive which commits first", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const archive = db.transaction().execute(async (trx) => {
      await sql`UPDATE discovery_interviews SET status = 'archived' WHERE id = ${iid}`.execute(trx);
      await held;
    });
    await new Promise((r) => setTimeout(r, 100));
    const invite = call(`/interviews/${iid}/invitations`, { method: "POST", body: { people: [{ kind: "external", email: "a@acme.example", displayName: "A", roleLabel: "", teamLabel: "Finance" }] } });
    await new Promise((r) => setTimeout(r, 200));
    release();
    await archive;
    expect((await invite).status).toBe(400);
    expect(await db.selectFrom("discovery_invitations").selectAll().execute()).toEqual([]);
  });

  it("never leaves a started interview with a declined invitation", async () => {
    const actors = ["member:a1", "member:a2", "member:a3", "member:a4"] as const;
    await Promise.all(actors.map(async (actor) => {
      const [started, declined] = await Promise.all([
        call(`/interviews/${iid}/sessions`, { method: "POST", actor, body: { mode: "text", consent: { decision: "agreed", policyVersion: CONSENT_POLICY_VERSION } } }),
        call(`/interviews/${iid}/decline`, { method: "POST", actor, body: { policyVersion: CONSENT_POLICY_VERSION } }),
      ]);
      // Decline then start is allowed ("Answer in writing instead"); neither may fail with a server error.
      expect([started.status, declined.status].every((s) => s < 500)).toBe(true);
    }));
    const rows = await sql<{ status: string; live: string }>`SELECT i.status, count(s.id) AS live FROM discovery_invitations i LEFT JOIN discovery_interview_sessions s ON s.invitation_id = i.id AND s.state <> 'deleted' GROUP BY i.id, i.status`.execute(db);
    for (const row of rows.rows) expect(row.status === "declined" && Number(row.live) > 0).toBe(false);
  });

  it("leaves no transcript behind when a delete races the last answer", async () => {
    const begin = await call(`/interviews/${iid}/sessions`, { method: "POST", actor: "member:jo", body: { mode: "text", consent: { decision: "agreed", policyVersion: CONSENT_POLICY_VERSION } } });
    const session = await begin.json();
    const first = await (await app.request(req(`/api/discovery/sessions/${session.id}/answers`, { method: "POST", actor: "member:jo", body: { baseRevision: session.revision, text: "By email" } }))).json();
    const [answered, deleted] = await Promise.all([
      app.request(req(`/api/discovery/sessions/${session.id}/answers`, { method: "POST", actor: "member:jo", body: { baseRevision: first.revision, text: "The clerk" } })),
      app.request(req(`/api/discovery/sessions/${session.id}`, { method: "DELETE", actor: "member:jo", body: { confirm: "DELETE" } })),
    ]);
    expect(answered.status === 200 || deleted.status === 200).toBe(true);
    if (deleted.status === 200) expect(await db.selectFrom("discovery_transcript_segments").selectAll().where("session_id", "=", session.id).execute()).toEqual([]);
  });
});
