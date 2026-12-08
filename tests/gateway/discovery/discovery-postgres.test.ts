import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Kysely } from "kysely";
import { runDiscoveryMigrations } from "../../../packages/gateway/src/discovery/database.js";
import { appendDiscoveryEvent, listDiscoveryEvents } from "../../../packages/gateway/src/discovery/events.js";
import { ProgrammeService } from "../../../packages/gateway/src/discovery/programme-service.js";
import { SessionService } from "../../../packages/gateway/src/discovery/session-service.js";
import { createPostgresSchema, POSTGRES_URL, sql } from "./postgres-helpers.js";
import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { CONSENT_POLICY_VERSION, defaultInterviewDraft, PROGRAMME_LIMITS } from "../../../packages/contracts/src/discovery/index.js";
import { hostKeyFromBytes } from "../../../packages/gateway/src/discovery/host-key.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { headerActor, programmeBody, req, staticGate } from "./helpers.js";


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

  it("refuses a start that waits behind an archive which commits first", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const archive = db.transaction().execute(async (trx) => {
      await sql`UPDATE discovery_interviews SET status = 'archived' WHERE id = ${iid}`.execute(trx);
      await held;
    });
    await new Promise((r) => setTimeout(r, 100));
    const started = call(`/interviews/${iid}/sessions`, { method: "POST", actor: "member:late", body: { mode: "text", consent: { decision: "agreed", policyVersion: CONSENT_POLICY_VERSION } } });
    await new Promise((r) => setTimeout(r, 200));
    release();
    await archive;
    expect((await started).status).toBe(400);
    expect(await db.selectFrom("discovery_interview_sessions").selectAll().execute()).toEqual([]);
  });

  it("returns the saved due date east of UTC (pg reads DATE as local midnight)", async () => {
    const tz = process.env.TZ;
    process.env.TZ = "Asia/Tokyo";
    try {
      await call(`/interviews/${iid}/invitations`, { method: "POST", body: { people: [{ kind: "external", email: "d@acme.example", displayName: "D", roleLabel: "", teamLabel: "Finance" }], dueAt: "2026-12-20" } });
      const list = await (await call(`/interviews/${iid}/invitations`)).json();
      expect(list.items[0].dueAt).toBe("2026-12-20");
    } finally {
      process.env.TZ = tz;
    }
  });

  it("keeps a session whose resume commits while the expiry sweep is running", async () => {
    const begin = await call(`/interviews/${iid}/sessions`, { method: "POST", actor: "member:sweep", body: { mode: "text", consent: { decision: "agreed", policyVersion: CONSENT_POLICY_VERSION } } });
    const session = await begin.json();
    await sql`UPDATE discovery_interview_sessions SET last_active_at = now() - interval '40 days' WHERE id = ${session.id}`.execute(db);
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const resume = db.transaction().execute(async (trx) => {
      await sql`UPDATE discovery_interview_sessions SET last_active_at = now() WHERE id = ${session.id}`.execute(trx);
      await held;
    });
    await new Promise((r) => setTimeout(r, 100));
    const sweeper = new SessionService({ db: db as never, interviews: runtime.interviews! });
    const sweep = sweeper.sweepExpired(new Date());
    await new Promise((r) => setTimeout(r, 200));
    release();
    await resume;
    expect(await sweep).toBe(0);
    expect((await db.selectFrom("discovery_interview_sessions").select("state").where("id", "=", session.id).executeTakeFirstOrThrow()).state).toBe("active");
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

describe.skipIf(!POSTGRES_URL)("Discover on real PostgreSQL: questionnaire invitations and reminders", () => {
  let pg: Awaited<ReturnType<typeof createPostgresSchema>>;
  let db: Kysely<any>;
  let runtime: DiscoveryRuntime;
  let app: Hono;
  let pid: string;
  let qid: string;
  const questionnaireDraft = { title: "Pulse", intro: "", team: "Finance", questions: [{ id: "days", prompt: "Days?", required: true, type: "number" }] };
  const people = ["a", "b", "c"].map((id) => ({ kind: "member", actorId: id, displayName: id, roleLabel: "", teamLabel: "Finance" }));

  beforeEach(async () => {
    pg = await createPostgresSchema();
    db = pg.connect(8);
    runtime = await startDiscovery({ kysely: db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, hostKey: hostKeyFromBytes(randomBytes(32)), workerIntervalMs: 0 });
    app = new Hono().route("/api/discovery", runtime.routes);
    pid = (await runtime.programmes!.create("owner_1", programmeBody)).programme.id;
    const created = await (await call("/questionnaires", { method: "POST", body: { draft: questionnaireDraft } })).json();
    qid = (await (await call(`/questionnaires/${created.id}`, { method: "PUT", body: { baseRevision: created.revision, draft: questionnaireDraft, status: "published" } })).json()).id;
  });
  afterEach(async () => { await runtime.close(); await pg.destroy(db); });
  const call = (path: string, init: Parameters<typeof req>[1] = {}) => app.request(req(`/api/discovery/programmes/${pid}${path}`, init));

  it("invites each person once when the same batch arrives several times at once", async () => {
    const results = await Promise.all([0, 1, 2, 3].map(() => call(`/questionnaires/${qid}/invitations`, { method: "POST", body: { people: [...people, { kind: "external", email: "maya@vendor.example", roleLabel: "", teamLabel: "" }] } })));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    const bodies = await Promise.all(results.map((r) => r.json()));
    expect(bodies.reduce((sum, b) => sum + b.added, 0)).toBe(4);
    expect(Number((await db.selectFrom("discovery_questionnaire_invitations").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow()).n)).toBe(4);
    expect(Number((await db.selectFrom("discovery_participants").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow()).n)).toBe(4);
  });

  it("reminds each person once when Remind is clicked several times at once", async () => {
    await call(`/questionnaires/${qid}/invitations`, { method: "POST", body: { people } });
    await sql`UPDATE discovery_questionnaire_invitations SET invited_at = now() - interval '25 hours'`.execute(db);
    const ids = (await db.selectFrom("discovery_questionnaire_invitations").select("id").execute()).map((r) => r.id as string);
    const results = await Promise.all([0, 1, 2, 3, 4].map(async () => (await call(`/questionnaires/${qid}/invitations/remind`, { method: "POST", body: { invitationIds: ids } })).json()));
    expect(results.flatMap((r) => r.reminded).sort()).toEqual([...ids].sort());
    expect(results.flatMap((r) => r.skipped).every((s: { reason: string }) => s.reason === "too_soon")).toBe(true);
    expect((await db.selectFrom("discovery_questionnaire_invitations").select("remind_count").execute()).map((r) => r.remind_count)).toEqual([1, 1, 1]);
  });

  it("does not remind someone whose submit commits first", async () => {
    await call(`/questionnaires/${qid}/invitations`, { method: "POST", body: { people: people.slice(0, 1) } });
    await sql`UPDATE discovery_questionnaire_invitations SET invited_at = now() - interval '25 hours'`.execute(db);
    const [{ id }] = await db.selectFrom("discovery_questionnaire_invitations").select("id").execute() as [{ id: string }];
    await call(`/questionnaires/${qid}/answers`, { method: "PUT", actor: "member:a", body: { questionId: "days", answer: { kind: "number", value: 3 } } });
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const submit = db.transaction().execute(async (trx) => {
      // What submit does: lock the response row, then mark it submitted.
      await sql`SELECT id FROM discovery_questionnaire_responses FOR UPDATE`.execute(trx);
      await sql`UPDATE discovery_questionnaire_responses SET submitted_at = now()`.execute(trx);
      await held;
    });
    await new Promise((r) => setTimeout(r, 100));
    const remind = call(`/questionnaires/${qid}/invitations/remind`, { method: "POST", body: { invitationIds: [id] } });
    await new Promise((r) => setTimeout(r, 200));
    release();
    await submit;
    expect(await (await remind).json()).toEqual({ reminded: [], skipped: [{ id, reason: "not_open" }], delivered: 0, notDelivered: 0 });
  });
});
