import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Kysely } from "kysely";
import { runDiscoveryMigrations } from "../../../packages/gateway/src/discovery/database.js";
import { appendDiscoveryEvent, listDiscoveryEvents, pruneDiscoveryEvents } from "../../../packages/gateway/src/discovery/events.js";
import { ProgrammeService } from "../../../packages/gateway/src/discovery/programme-service.js";
import { InterviewService } from "../../../packages/gateway/src/discovery/interview-service.js";
import { DiscoveryError } from "../../../packages/gateway/src/discovery/errors.js";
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

  it("assigns a later cursor to an event whose transaction commits later", async () => {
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
    let cursor = 0;
    try {
      await db.transaction().execute(async (trx) => appendDiscoveryEvent(trx, pid, "programme.updated", { n: 2 }, new Date()));
      const early = await listDiscoveryEvents(db, pid, 0);
      expect(early.items.map((e) => e.payload.n)).toEqual([2]);
      cursor = early.cursor;
    } finally {
      releaseFirst();
      await first;
    }
    expect((await listDiscoveryEvents(db, pid, cursor)).items.map((e) => [e.seq, e.payload.n])).toEqual([[2, 1]]);
  });

  it("delivers and prunes committed events while an unrelated writer holds an older transaction", async () => {
    const [db, unrelated] = [connect(), connect()];
    await runDiscoveryMigrations(db);
    const pid = await seedProgramme(db);
    await sql`CREATE TABLE unrelated_writer (id INTEGER)`.execute(db);
    const ready = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const held = unrelated.transaction().execute(async (trx) => {
      await sql`INSERT INTO unrelated_writer VALUES (1)`.execute(trx);
      ready.resolve();
      await release.promise;
    });
    await ready.promise;
    try {
      const now = new Date();
      const old = new Date(now.getTime() - 40 * 24 * 60 * 60 * 1000);
      await db.transaction().execute(async (trx) => appendDiscoveryEvent(trx, pid, "programme.updated", { n: 1 }, old));
      expect((await listDiscoveryEvents(db, pid, 0)).items.map((e) => e.payload.n)).toEqual([1]);
      expect(await pruneDiscoveryEvents(db, now)).toBe(1);
      expect(await listDiscoveryEvents(db, pid, "latest")).toEqual({ items: [], cursor: 1, gap: false });
    } finally {
      release.resolve();
      await held;
    }
  });

  const seedProgramme = async (db: Kysely<any>) => {
    const now = new Date();
    const pid = "dpg_aaaaaaaaaaaaaaaaaaaaaaaaaa";
    await db.insertInto("discovery_programmes").values({ id: pid, owner_id: "o", title: "P", purpose: "", teams: JSON.stringify(["Ops"]), weeks: 4, status: "active", host_kind: "org_computer", host_label: "x", created_by: "o", started_at: now, created_at: now, updated_at: now } as never).execute();
    return pid;
  };

  it("reports the retention gap when a prune commits during a poll", async () => {
    const writer = connect();
    await runDiscoveryMigrations(writer);
    const pid = await seedProgramme(writer);
    const now = new Date();
    const old = new Date(now.getTime() - 40 * 24 * 60 * 60 * 1000);
    await writer.transaction().execute(async (trx) => {
      await appendDiscoveryEvent(trx, pid, "programme.updated", { n: 1 }, old);
      await appendDiscoveryEvent(trx, pid, "programme.updated", { n: 2 }, now);
    });
    expect((await listDiscoveryEvents(writer, pid, 0)).items).toHaveLength(2);

    // Let retention commit after a standalone watermark read, but before reading
    // any page rows. A combined read sees the post-prune state in one snapshot.
    const prune = async () => { expect(await pruneDiscoveryEvents(writer, now)).toBe(1); };
    const { promise: pruned, resolve: done, reject: failed } = Promise.withResolvers<void>();
    const reader = pg.connect(2, async (connection) => {
      const execute = connection.executeQuery.bind(connection);
      connection.executeQuery = async (query) => {
        const readsPage = /order by .*cursor_seq/.test(query.sql);
        const readsWatermark = query.sql.includes("discovery_event_watermarks");
        if (readsPage && readsWatermark) {
          await prune();
        } else if (readsWatermark) {
          const result = await execute(query);
          await prune().then(done, failed);
          return result;
        } else if (readsPage) {
          await pruned;
        }
        return execute(query);
      };
    });
    dbs.push(reader);
    const page = await listDiscoveryEvents(reader, pid, 0);
    expect(page.items.map((event) => event.seq)).toEqual([2]);
    expect(page.gap).toBe(true);
  });

  it("delivers every event when an older transaction inserts after a younger one and commits first", async () => {
    const db = connect();
    await runDiscoveryMigrations(db);
    const pid = await seedProgramme(db);
    const gate = () => { let open!: () => void; const wait = new Promise<void>((r) => { open = r; }); return { open, wait }; };
    const [olderHasXid, youngerInserted, olderMayInsert, youngerMayCommit] = [gate(), gate(), gate(), gate()];
    // The older transaction takes its id first but inserts second.
    const older = db.transaction().execute(async (trx) => {
      await sql`SELECT pg_current_xact_id()`.execute(trx);
      olderHasXid.open();
      await olderMayInsert.wait;
      await appendDiscoveryEvent(trx, pid, "programme.updated", { n: 1 }, new Date());
    });
    await olderHasXid.wait;
    const younger = db.transaction().execute(async (trx) => {
      await appendDiscoveryEvent(trx, pid, "programme.updated", { n: 2 }, new Date());
      youngerInserted.open();
      await youngerMayCommit.wait;
    });
    await youngerInserted.wait;
    olderMayInsert.open();
    await older;
    // The older transaction is committed; the younger one, holding the lower insert position, is still open.
    let early: Awaited<ReturnType<typeof listDiscoveryEvents>>;
    try {
      early = await listDiscoveryEvents(db, pid, 0);
      expect(early.items.map((e) => e.payload.n)).toEqual([1]);
    } finally {
      youngerMayCommit.open();
      await younger;
    }
    const late = await listDiscoveryEvents(db, pid, early.cursor);
    expect(late.items.map((e) => e.payload.n)).toEqual([2]);
    expect(late.items[0]!.seq).toBeGreaterThan(early.cursor);
    expect(late.gap).toBe(false);
    // A reader starting over sees one gapless, ordered numbering.
    expect((await listDiscoveryEvents(db, pid, 0)).items.map((e) => e.seq)).toEqual([1, 2]);
  });

  it("numbers events once when readers race, and reports a gap after pruning", async () => {
    const db = connect();
    await runDiscoveryMigrations(db);
    const pid = await seedProgramme(db);
    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    for (const n of [1, 2, 3]) await db.transaction().execute(async (trx) => appendDiscoveryEvent(trx, pid, "programme.updated", { n }, old));
    for (const n of [4, 5]) await db.transaction().execute(async (trx) => appendDiscoveryEvent(trx, pid, "programme.updated", { n }, new Date()));
    // Six readers race to number the events; they must all see the same, single numbering.
    const pages = await Promise.all([0, 1, 2, 3, 4, 5].map(() => listDiscoveryEvents(db, pid, 0)));
    for (const page of pages) expect(page.items.map((e) => [e.seq, e.payload.n])).toEqual([[1, 1], [2, 2], [3, 3], [4, 4], [5, 5]]);
    expect(await pruneDiscoveryEvents(db, new Date())).toBe(3);
    expect((await listDiscoveryEvents(db, pid, 1)).gap).toBe(true);
    const rest = await listDiscoveryEvents(db, pid, 3);
    expect(rest.gap).toBe(false);
    expect(rest.items.map((e) => e.seq)).toEqual([4, 5]);
    // Events nobody read are still numbered and pruned, and numbering never restarts.
    await db.transaction().execute(async (trx) => appendDiscoveryEvent(trx, pid, "programme.updated", { n: 6 }, old));
    expect(await pruneDiscoveryEvents(db, new Date())).toBe(1);
    await db.transaction().execute(async (trx) => appendDiscoveryEvent(trx, pid, "programme.updated", { n: 7 }, new Date()));
    const after = await listDiscoveryEvents(db, pid, 5);
    expect(after.items.map((e) => e.seq)).toEqual([7]);
    expect(after.gap).toBe(true);
  });

  it("archives, edits and invites at the same time without a deadlock", async () => {
    const db = connect();
    await runDiscoveryMigrations(db);
    const programmes = new ProgrammeService({ db: db as never, ownerId: "owner_1", host: { kind: "creator_computer", label: "x" } });
    const pid = (await programmes.create("owner_1", { title: "P", teams: ["Ops"], weeks: 4 })).programme.id;
    const interviews = new InterviewService({ db: db as never, hostKey: async () => hostKeyFromBytes(randomBytes(32)) });
    const draft = { ...defaultInterviewDraft(["Ops"]), title: "How we pay suppliers", goals: ["Map the steps"], topics: [{ id: "receiving", title: "Receiving invoices", required: true, questions: [] }] };
    const member = (i: number) => ({ kind: "member" as const, actorId: `user_${i}`, displayName: `Person ${i}`, roleLabel: "", teamLabel: "Ops" });
    for (let round = 0; round < 12; round += 1) {
      const created = await interviews.create(pid, "owner_1", draft);
      const live = await interviews.publish(pid, created.id, created.revision);
      const results = await Promise.allSettled([
        interviews.invite(pid, live.id, { people: [member(1), member(2)], message: "", dueAt: null }),
        round % 2 ? interviews.archive(pid, live.id, live.revision) : interviews.update(pid, live.id, live.revision, { ...draft, purpose: "Edited" }),
        interviews.invite(pid, live.id, { people: [member(3)], message: "", dueAt: null }),
      ]);
      // Losing to the archive is a clean refusal; a deadlock would surface as a database error.
      for (const result of results) {
        if (result.status === "rejected") expect(result.reason).toBeInstanceOf(DiscoveryError);
      }
      expect(results[1]!.status).toBe("fulfilled");
    }
  }, 60_000);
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
  /** Invites the member and returns their "I agree, start" body for the card they see now. */
  const agree = async (actor: `member:${string}`) => {
    await runtime.interviews!.invite(pid, iid, { people: [{ kind: "member", actorId: actor.slice(7), displayName: "Member", roleLabel: "", teamLabel: "" }], message: "", dueAt: null });
    const mine = await (await call(`/interviews/${iid}/mine`, { actor })).json();
    return { mode: "text", consent: { decision: "agreed", policyVersion: CONSENT_POLICY_VERSION, cardHash: mine.consentCard.cardHash } };
  };
  const endSession = async (actor: `member:${string}`) => {
    const started = await call(`/interviews/${iid}/sessions`, { method: "POST", actor, body: await agree(actor) });
    expect(started.status).toBe(201);
    const session = await started.json();
    const ended = await app.request(req(`/api/discovery/sessions/${session.id}/end`, { method: "POST", actor, body: { baseRevision: session.revision } }));
    expect(ended.status).toBe(200);
    return await ended.json() as { id: string; revision: number };
  };
  const shareSession = (session: { id: string; revision: number }, actor: `member:${string}`, showName = false) =>
    app.request(req(`/api/discovery/sessions/${session.id}/share`, { method: "POST", actor, body: { baseRevision: session.revision, showName, keepAudio: false } }));

  it("releases a full anonymous cohort exactly once when four members share concurrently", async () => {
    const actors = ["member:cohort_a", "member:cohort_b", "member:cohort_c", "member:cohort_d"] as const;
    const sessions = await Promise.all(actors.map(endSession));
    const results = await Promise.all(sessions.map((session, index) => shareSession(session, actors[index]!)));
    expect(results.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
    const evidence = await (await call(`/interviews/${iid}/transcripts`)).json();
    expect(evidence.items).toHaveLength(3);
    const invitations = await (await call(`/interviews/${iid}/invitations`)).json();
    // The release names nobody: no invitation changes status with the cohort.
    expect(invitations.counts).toMatchObject({ done: 0, in_progress: 4 });
    expect(evidence.aggregate).toEqual({ completed: 0, minimumGroup: 3 });
    const events = await (await call("/events")).json();
    expect(events.items.filter(({ type }: { type: string }) => type === "session.shared")).toHaveLength(1);
  });

  it("rolls back Share when the consent audit insert fails", async () => {
    const actor = "member:audit_rollback";
    const session = await endSession(actor);
    await sql`ALTER TABLE discovery_consents ADD CHECK (decision <> 'shared')`.execute(db);
    const shared = await shareSession(session, actor, true);
    expect(shared.status).toBe(500);
    expect(await shared.json()).toEqual({ error: "server_error" });
    const own = await (await app.request(req(`/api/discovery/sessions/${session.id}`, { actor }))).json();
    expect(own).toMatchObject({ state: "ended", revision: session.revision });
    const invitations = await (await call(`/interviews/${iid}/invitations`)).json();
    expect(invitations.counts).toMatchObject({ done: 0, in_progress: 1 });
    expect(await db.selectFrom("discovery_consents").select("decision").execute()).toEqual([{ decision: "agreed" }]);
  });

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
    const body = await agree("member:late");
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const archive = db.transaction().execute(async (trx) => {
      await sql`UPDATE discovery_interviews SET status = 'archived' WHERE id = ${iid}`.execute(trx);
      await held;
    });
    await new Promise((r) => setTimeout(r, 100));
    const started = call(`/interviews/${iid}/sessions`, { method: "POST", actor: "member:late", body });
    await new Promise((r) => setTimeout(r, 200));
    release();
    await archive;
    expect((await started).status).toBe(400);
    expect(await db.selectFrom("discovery_interview_sessions").selectAll().execute()).toEqual([]);
  });

  it("refuses an organiser edit that waits behind start and keeps the accepted duration", async () => {
    const interview = await runtime.interviews!.get(pid, iid);
    const short = await runtime.interviews!.update(pid, iid, interview.revision, { ...interview.draft, interviewer: { ...interview.draft.interviewer, maxMinutes: 5 } });
    const actor = "member:deadline";
    const agreed = await agree(actor);
    const locked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const respondent = pg.connect(1, async (connection) => {
      const execute = connection.executeQuery.bind(connection);
      connection.executeQuery = async (query) => {
        const result = await execute(query);
        if (query.sql.includes("SELECT status, draft FROM discovery_interviews")) {
          locked.resolve();
          await release.promise;
        }
        return result;
      };
    });
    let clock = new Date();
    const sessions = new SessionService({ db: respondent as never, interviews: runtime.interviews!, now: () => clock });
    const started = sessions.start(pid, iid, { actorId: "deadline", displayName: "Member" }, agreed.consent);
    try {
      let edited: Promise<unknown>;
      try {
        await Promise.race([locked.promise, started.then(() => { throw new Error("expected the start lock"); })]);
        edited = runtime.interviews!.update(pid, iid, short.revision, { ...short.draft, interviewer: { ...short.draft.interviewer, maxMinutes: 30 } });
      } finally {
        release.resolve();
      }
      // The edit commits after the session exists, so the respondent-facing freeze refuses it.
      const [session, refused] = await Promise.all([started, edited.then(() => null, (error: unknown) => error)]);
      expect(refused).toMatchObject({ code: "invalid_request" });
      clock = new Date(Date.parse(session.startedAt!) + 8 * 60_000);
      const late = await sessions.answer(session.id, "deadline", session.revision, "After the agreed deadline");
      expect(late.state).toBe("ended");
      expect(late.maxMinutes).toBe(5);
      expect(late.segments.filter((segment) => segment.speaker === "respondent")).toEqual([]);
    } finally {
      await Promise.allSettled([started]);
      await respondent.destroy();
    }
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
    const begin = await call(`/interviews/${iid}/sessions`, { method: "POST", actor: "member:sweep", body: await agree("member:sweep") });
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

  it("keeps one unspent reminder dispatch pending even when a retry waits past five minutes", async () => {
    await agree("member:reminder");
    const [invitation] = (await runtime.interviews!.invitations(pid, iid)).items;
    const other = pg.connect(1);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let deliveries = 0;
    let clock = new Date(Date.now() + 2 * 86_400_000);
    const options = {
      now: () => clock,
      hostKey: async () => hostKeyFromBytes(randomBytes(32)),
      inbox: { push: async () => {
        deliveries += 1;
        if (deliveries === 1) {
          entered.resolve();
          await release.promise;
        }
      } },
    };
    const organizer = new InterviewService({ ...options, db: db as never });
    const duplicate = new InterviewService({ ...options, db: other as never });
    const first = organizer.remind(pid, iid, [invitation!.id]);
    try {
      await Promise.race([entered.promise, first.then(() => { throw new Error("expected a pending delivery"); })]);
      expect((await duplicate.invitations(pid, iid)).items[0]).toMatchObject({ remindCount: 0, lastRemindedAt: null });
      expect(await duplicate.remind(pid, iid, [invitation!.id])).toMatchObject({ reminded: [], delivered: 0 });
      clock = new Date(clock.getTime() + 6 * 60_000);
      expect(await duplicate.remind(pid, iid, [invitation!.id])).toMatchObject({ reminded: [], delivered: 0 });
      expect(deliveries).toBe(1);
    } finally {
      release.resolve();
      await first;
      await other.destroy();
    }
    expect(await first).toMatchObject({ reminded: [invitation!.id], delivered: 1 });
    expect((await organizer.invitations(pid, iid)).items[0]!.remindCount).toBe(1);
  });

  it("never leaves a started interview with a declined invitation", async () => {
    const actors = ["member:a1", "member:a2", "member:a3", "member:a4"] as const;
    await Promise.all(actors.map(async (actor) => {
      const body = await agree(actor);
      const [started, declined] = await Promise.all([
        call(`/interviews/${iid}/sessions`, { method: "POST", actor, body }),
        call(`/interviews/${iid}/decline`, { method: "POST", actor, body: { policyVersion: CONSENT_POLICY_VERSION, cardHash: body.consent.cardHash } }),
      ]);
      // Decline then start is allowed ("Answer in writing instead"); neither may fail with a server error.
      expect(started.status).toBe(201);
      expect([200, 400]).toContain(declined.status);
    }));
    const rows = await sql<{ status: string; live: string }>`SELECT i.status, count(s.id) AS live FROM discovery_invitations i LEFT JOIN discovery_interview_sessions s ON s.invitation_id = i.id AND s.state <> 'deleted' GROUP BY i.id, i.status`.execute(db);
    for (const row of rows.rows) expect(row.status === "declined" && Number(row.live) > 0).toBe(false);
  });

  it("leaves no transcript behind when a delete races the last answer", async () => {
    const begin = await call(`/interviews/${iid}/sessions`, { method: "POST", actor: "member:jo", body: await agree("member:jo") });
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
