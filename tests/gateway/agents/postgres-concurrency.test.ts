import { randomUUID } from "node:crypto";
import { Kysely, PostgresDialect, sql, type Transaction } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { RACE_PICK_UNDO_MS } from "@matrix-os/contracts/agents-orchestration";
import { AGENTS_MIGRATIONS, bootstrapAgentsDatabase, type AgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { appendAgentEvent } from "../../../packages/gateway/src/agents/events.js";
import { createInboxService } from "../../../packages/gateway/src/agents/inbox-service.js";
import { createAgentsStreamHub } from "../../../packages/gateway/src/agents/stream-hub.js";
import { OWNER, terminalItem } from "./support.js";

/**
 * Concurrency guards on independent real PostgreSQL connections (PGlite has one
 * session, so it cannot show these). Runs in the Postgres CI lane.
 */
const postgresUrl = process.env.MATRIX_TEST_POSTGRES_URL;
const postgres = postgresUrl ? describe : describe.skip;

postgres("agents on real PostgreSQL connections", () => {
  const schema = `agents_${randomUUID().replaceAll("-", "")}`;
  let admin: pg.Pool;
  let db: Kysely<AgentsDatabase>;
  let other: Kysely<AgentsDatabase>;
  const connect = (application: string) => new Kysely<AgentsDatabase>({ dialect: new PostgresDialect({ pool: new pg.Pool({
    connectionString: postgresUrl, max: 4, application_name: application,
    options: `-c search_path=${schema} -c statement_timeout=5000 -c lock_timeout=4000`,
  }) }) });

  beforeAll(async () => {
    if (!new URL(postgresUrl!).pathname.toLowerCase().includes("test")) throw new Error("A test database is required");
    admin = new pg.Pool({ connectionString: postgresUrl, max: 1 });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    db = connect(`${schema}_a`);
    other = connect(`${schema}_b`);
  });
  afterAll(async () => {
    await Promise.all([db?.destroy(), other?.destroy()]);
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.end();
    }
  });

  it("two gateways bootstrapping together apply each version once", async () => {
    const [first, second] = await Promise.all([bootstrapAgentsDatabase(db), bootstrapAgentsDatabase(other)]);
    expect([...first.applied, ...second.applied].sort()).toEqual(AGENTS_MIGRATIONS.map((m) => m.version).sort());
  });

  it("the same (source, sourceRef) upserted concurrently on two connections leaves one row", async () => {
    const a = createInboxService({ db });
    const b = createInboxService({ db: other });
    await Promise.all([a.upsert(OWNER, terminalItem("w9:race")), b.upsert(OWNER, terminalItem("w9:race", { preview: "other" }))]);
    const rows = await db.selectFrom("agent_inbox_items").select("id").where("source_ref", "=", "w9:race").execute();
    expect(rows).toHaveLength(1);
  });

  it("seq order equals commit order: a later writer waits for an open event transaction", async () => {
    const cursor = await db.transaction().execute((trx) => appendAgentEvent(trx, {
      ownerId: "order", type: "inbox.read", subjectKind: "owner", subjectId: "order", revision: 0,
      payload: { itemIds: [], readAt: new Date().toISOString(), device: "checkpoint" },
    }));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let firstAppended!: () => void;
    const appended = new Promise<void>((resolve) => { firstAppended = resolve; });
    const first = db.transaction().execute(async (trx) => {
      const seq = await appendAgentEvent(trx, { ownerId: "order", type: "inbox.read", subjectKind: "owner", subjectId: "order", revision: 0, payload: { itemIds: [], readAt: new Date().toISOString(), device: "a" } });
      firstAppended();
      await gate;
      return seq;
    });
    await appended;
    let secondDone = false;
    const second = other.transaction().execute((trx) => appendAgentEvent(trx, { ownerId: "order", type: "inbox.read", subjectKind: "owner", subjectId: "order", revision: 0, payload: { itemIds: [], readAt: new Date().toISOString(), device: "b" } }))
      .then((seq) => { secondDone = true; return seq; });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(secondDone).toBe(false);
    const visible = await sql<{ n: string }>`SELECT count(*) AS n FROM agent_events WHERE owner_id='order' AND seq > ${cursor}`.execute(other);
    expect(Number(visible.rows[0]!.n)).toBe(0);
    release();
    const [seqA, seqB] = await Promise.all([first, second]);
    expect(seqB).toBeGreaterThan(seqA);
    const hub = createAgentsStreamHub({ db: other });
    const frames: number[] = [];
    try {
      await hub.subscribe("order", cursor, { send: (frame) => { if (frame.type === "event") frames.push(frame.seq); }, close() {} });
      expect(frames).toEqual([seqA, seqB]);
    } finally {
      hub.shutdown();
    }
  });

  it("two concurrent approval decisions on two connections: one applies, the other is stale", async () => {
    const { createApprovalsService } = await import("../../../packages/gateway/src/agents/approvals-service.js");
    const inboxA = createInboxService({ db });
    const a = createApprovalsService({ db, inbox: inboxA, computerId: "main" });
    const b = createApprovalsService({ db: other, inbox: createInboxService({ db: other }), computerId: "main" });
    const approval = await a.register(OWNER, { workspaceId: "w9", tabId: "t9", title: "Claude Code" }, {
      caller: { sessionName: `matrix-w-${"1".repeat(32)}`, paneId: "1" }, harness: "claude", requestId: "pg-race",
      sessionGeneration: "g", actionSummary: "Bash: git push", actionDigest: "c".repeat(64),
    });
    const base = { actionDigest: "c".repeat(64), sessionGeneration: "g", revision: approval.revision };
    const results = await Promise.allSettled([
      a.decide(OWNER, approval.id, { ...base, decision: "allow_once", clientRequestId: "pg-client-a", device: "mac" }, { kind: "human", via: "studio", device: "mac" }),
      b.decide(OWNER, approval.id, { ...base, decision: "deny", clientRequestId: "pg-client-b", device: "phone" }, { kind: "human", via: "mobile_action", device: "phone" }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ code: "stale_approval" });
    a.close();
    b.close();
  });

  it("A waits on B and B waits on A concurrently on two connections: exactly one edge is stored", async () => {
    const { createWaitGraphService } = await import("../../../packages/gateway/src/agents/wait-graph.js");
    const a = createWaitGraphService({ db, inbox: createInboxService({ db }), computerId: "main" });
    const b = createWaitGraphService({ db: other, inbox: createInboxService({ db: other }), computerId: "main" });
    const party = (id: string) => ({ kind: "node" as const, id: `pg:${id}`, name: id });
    const results = await Promise.allSettled([
      a.register(OWNER, { waiter: party("A"), target: party("B"), reason: "wait" }),
      b.register(OWNER, { waiter: party("B"), target: party("A"), reason: "wait" }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect((results.find((result) => result.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ code: "wait_cycle" });
    expect((await a.get(OWNER)).edges.filter((edge) => edge.waiter.id.startsWith("pg:"))).toHaveLength(1);
  });

  it("refuses a decision when the hook lease expires while the approval row is locked", async () => {
    const { createApprovalsService } = await import("../../../packages/gateway/src/agents/approvals-service.js");
    const owner = "approval-locked-lease";
    const service = createApprovalsService({ db, inbox: createInboxService({ db }), computerId: "main" });
    const approval = await service.register(owner, { workspaceId: "w1", tabId: "t-locked", title: "Claude Code" }, {
      caller: { sessionName: `matrix-w-${"1".repeat(32)}`, paneId: "1" }, harness: "claude",
      requestId: "locked-hook", sessionGeneration: "gen", actionSummary: "Bash: git status", actionDigest: "a".repeat(64),
    });
    const lease = await db.updateTable("agent_approvals").set({ hook_lease_until: sql<Date>`clock_timestamp() + interval '1 second'` })
      .where("id", "=", approval.id).returning("hook_lease_until").executeTakeFirstOrThrow();
    const holder = paused(other, async (trx) => {
      await trx.selectFrom("agent_approvals").select("id").where("id", "=", approval.id).forUpdate().executeTakeFirstOrThrow();
    }, async () => undefined);
    await holder.held;
    const decision = service.decide(owner, approval.id, {
      revision: 1, sessionGeneration: "gen", actionDigest: "a".repeat(64), decision: "allow_once",
      clientRequestId: "locked-decision", device: "studio",
    }, { kind: "human", via: "studio" });
    const outcome = Promise.allSettled([decision]);
    try {
      await vi.waitFor(async () => {
        const blocked = await admin.query("SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock'", [`${schema}_a`]);
        expect(blocked.rowCount).toBe(1);
      });
      await vi.waitFor(async () => {
        const elapsed = await admin.query("SELECT clock_timestamp() >= $1::timestamptz AS elapsed", [lease.hook_lease_until]);
        expect(elapsed.rows[0]?.elapsed).toBe(true);
      }, { timeout: 2_500 });
    } finally {
      holder.release();
      await Promise.all([holder.done, outcome]);
      service.close();
    }
    expect(await outcome).toMatchObject([{ status: "rejected", reason: { code: "stale_approval" } }]);
    expect((await service.get(owner, approval.id)).state).toBe("expired");
  });

  it("two concurrent dismisses on the same revision: exactly one wins", async () => {
    const service = createInboxService({ db });
    const item = (await service.upsert(OWNER, terminalItem("w9:cas")))!;
    const peer = createInboxService({ db: other });
    const results = await Promise.allSettled([
      service.act(OWNER, item.id, { type: "dismiss", baseRevision: item.revision }),
      peer.act(OWNER, item.id, { type: "snooze", baseRevision: item.revision, hours: 24 }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
  });

  /** Resolves `held` once `work` has run, then keeps its transaction open until `release`. */
  function paused<T>(handle: Kysely<AgentsDatabase>, work: (trx: Transaction<AgentsDatabase>) => Promise<void>, after: (trx: Transaction<AgentsDatabase>) => Promise<T>) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reached!: () => void;
    const held = new Promise<void>((resolve) => { reached = resolve; });
    const done = handle.transaction().execute(async (trx) => {
      await work(trx);
      reached();
      await gate;
      return after(trx);
    });
    return { held, release, done };
  }

  it("gives Pick its full undo window after waiting for the race row lock", async () => {
    const { createAgentOrchestrationServices } = await import("../../../packages/gateway/src/agents/services.js");
    const owner = "race-pick-locked";
    let clock = Date.parse("2026-12-08T10:00:00Z");
    const services = await createAgentOrchestrationServices({ db, ownerId: owner, computerId: "main", now: () => new Date(clock), watchdogAutostart: false });
    const raceId = randomUUID();
    const entryId = randomUUID();
    try {
      await db.transaction().execute(async (trx) => {
        await trx.insertInto("agent_races").values({
          id: raceId, owner_id: owner, client_request_id: "locked-pick", project_id: "site", task: "build",
          base_ref: "main", base_commit: null, test_command: null, state: "finished", winner_entry_id: null,
          revision: 1, created_at: new Date(clock), finished_at: new Date(clock),
        }).execute();
        await sql`INSERT INTO agent_race_entries (id, race_id, position, harness, branch, state)
          VALUES (${entryId}, ${raceId}, 0, 'claude', 'race/locked/claude', 'done')`.execute(trx);
      });
      const holder = paused(other, async (trx) => {
        await trx.selectFrom("agent_races").select("id").where("id", "=", raceId).forUpdate().executeTakeFirstOrThrow();
      }, async () => undefined);
      await holder.held;
      const picking = services.races.pick(owner, raceId, { entryId, baseRevision: 1, confirmNoTests: true });
      const outcome = Promise.allSettled([picking]);
      try {
        await vi.waitFor(async () => {
          const blocked = await admin.query("SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock'", [`${schema}_a`]);
          expect(blocked.rowCount).toBe(1);
        });
        clock += RACE_PICK_UNDO_MS + 1_000;
      } finally {
        holder.release();
        await Promise.all([holder.done, outcome]);
      }
      const picked = await picking;
      const row = await db.selectFrom("agent_races").select("undo_until").where("id", "=", raceId).executeTakeFirstOrThrow();
      expect(row.undo_until).toEqual(new Date(clock + RACE_PICK_UNDO_MS));
      await services.races.advance();
      await expect(services.races.unpick(owner, raceId, picked.revision)).resolves.toMatchObject({ state: "finished" });
    } finally {
      await services.close();
    }
  });

  it("admits only one of two concurrent registrations for the last pending slot", async () => {
    const { createApprovalsService, MAX_PENDING_APPROVALS } = await import("../../../packages/gateway/src/agents/approvals-service.js");
    const owner = "approval-cap";
    await sql`INSERT INTO agent_approvals
      (id, owner_id, node_id, workspace_id, tab_id, harness, request_id, session_generation, action_summary,
        action_digest, options, state, revision, hold_until, expires_at, created_at)
      SELECT gen_random_uuid(), ${owner}, 'main:w1:seed:1', 'w1', 'seed', 'claude', n::text, 'gen', 'Bash: git status',
        repeat('a',64), '[{}]'::jsonb, 'pending', 1, now() + interval '2 minutes', now() + interval '30 minutes', now()
      FROM generate_series(1, ${MAX_PENDING_APPROVALS - 1}) AS n`.execute(db);

    const inbox = createInboxService({ db });
    const stage = inbox.stageIn.bind(inbox);
    const inserted = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    vi.spyOn(inbox, "stageIn").mockImplementationOnce(async (...args) => {
      inserted.resolve();
      await finish.promise;
      return stage(...args);
    });
    const a = createApprovalsService({ db, inbox, computerId: "main" });
    const b = createApprovalsService({ db: other, inbox: createInboxService({ db: other }), computerId: "main" });
    const register = (service: typeof a, tabId: string) => service.register(owner, { workspaceId: "w1", tabId, title: "Claude Code" }, {
      caller: { sessionName: `matrix-w-${"1".repeat(32)}`, paneId: "1" }, harness: "claude",
      requestId: "last-slot", sessionGeneration: "gen", actionSummary: "Bash: git status", actionDigest: "a".repeat(64),
    });
    const first = register(a, "first");
    await inserted.promise;
    let settled = false;
    const second = register(b, "second").finally(() => { settled = true; });
    const outcomes = Promise.allSettled([first, second]);
    try {
      await vi.waitFor(async () => {
        const blocked = await admin.query("SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock'", [`${schema}_b`]);
        expect(settled || blocked.rowCount === 1).toBe(true);
      });
    } finally {
      finish.resolve();
      await outcomes;
      a.close();
      b.close();
    }
    expect(await outcomes).toMatchObject([{ status: "fulfilled" }, { status: "rejected", reason: { code: "rate_limited" } }]);
  });

  it("clears the fallback card when a pane answer arrives during approval expiry", async () => {
    const { createApprovalsService } = await import("../../../packages/gateway/src/agents/approvals-service.js");
    const owner = "pane-answer-during-expiry";
    const tab = { workspaceId: "w1", tabId: "t-pane-expiry", title: "Claude Code" };
    let clock = Date.now();
    const inbox = createInboxService({ db });
    const expiringInbox = createInboxService({ db: other });
    const approvalService = createApprovalsService({ db, inbox, computerId: "main", now: () => new Date(clock) });
    const expiryService = createApprovalsService({ db: other, inbox: expiringInbox, computerId: "main", now: () => new Date(clock) });
    const approval = await approvalService.register(owner, tab, {
      caller: { sessionName: `matrix-w-${"1".repeat(32)}`, paneId: "1" }, harness: "claude",
      requestId: "pane-expiry-race", sessionGeneration: "gen", actionSummary: "Bash: git status",
      actionDigest: "a".repeat(64), holdMs: 1_000,
    });
    clock += 5_000;

    // Pause the real expiry transaction after it updates the approval and before
    // it publishes the fallback card. The pane answer then waits on the same row.
    const updated = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const upsert = expiringInbox.upsertIn.bind(expiringInbox);
    vi.spyOn(expiringInbox, "upsertIn").mockImplementationOnce(async (...args) => {
      updated.resolve();
      await release.promise;
      return upsert(...args);
    });
    const swept = expiryService.sweep(owner);
    await updated.promise;
    const resolved = approvalService.paneResolved(owner, tab, "gen", [approval.requestId]);
    const results = Promise.all([swept, resolved]);
    try {
      await vi.waitFor(async () => {
        const blocked = await admin.query("SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock'", [`${schema}_a`]);
        expect(blocked.rowCount).toBe(1);
      });
    } finally {
      release.resolve();
      await results;
      approvalService.close();
      expiryService.close();
    }
    expect(await results).toEqual([1, 1]);
    expect((await inbox.list(owner, { filter: "all", limit: 10 })).items).toEqual([]);
  });

  // Round-2 P1-7. Fault: the upsert appended its event (taking the sequence lock) and only then
  // resolved its soft-cap victim, while a dismiss held that row and waited for the sequence lock.
  it("an upsert over the soft cap finishes while another writer holds its victim: no wait, no deadlock", async () => {
    const owner = "lock-order-cap";
    const service = createInboxService({ db, softCap: 1 });
    const victim = (await service.upsert(owner, terminalItem("w9:victim", { kind: "info" })))!;
    // A dismiss between its row write and its event, as `act` runs it.
    const dismiss = paused(other,
      async (trx) => { await trx.updateTable("agent_inbox_items").set({ state: "dismissed", revision: sql<number>`revision + 1` }).where("id", "=", victim.id).execute(); },
      (trx) => appendAgentEvent(trx, { ownerId: owner, type: "inbox.read", subjectKind: "owner", subjectId: owner, revision: 0, payload: { itemIds: [victim.id], readAt: new Date().toISOString(), device: "b" } }));
    await dismiss.held;
    try {
      // The old order waited here for the victim row with the sequence lock held (lock_timeout, or a deadlock once released).
      const fresh = await service.upsert(owner, terminalItem("w9:fresh"));
      expect(fresh).toMatchObject({ state: "open" });
    } finally {
      dismiss.release();
    }
    await expect(dismiss.done).resolves.toBeGreaterThan(0);
    expect((await service.get(owner, victim.id)).state).toBe("dismissed");
  });

  it("two transactions staging the same two items in opposite orders both commit", async () => {
    const owner = "lock-order-stage";
    const a = createInboxService({ db });
    const b = createInboxService({ db: other });
    const stage = (service: typeof a, handle: Kysely<AgentsDatabase>, refs: string[], preview: string) => handle.transaction().execute(async (trx) =>
      (await service.stageIn(trx, owner, refs.map((ref) => ({ type: "upsert" as const, input: terminalItem(ref, { preview }) })))).publish());
    for (let round = 0; round < 10; round += 1) {
      const results = await Promise.allSettled([
        stage(a, db, ["w9:one", "w9:two"], `a${round}`),
        stage(b, other, ["w9:two", "w9:one"], `b${round}`),
      ]);
      expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
    }
  });

  // Round-2 P1-6. Fault: the renewal ran outside the graph lock with a clock read before its statement.
  it("a renewal waits for the owner's wait-graph lock and is refused when the lease ran out meanwhile", async () => {
    const { createWaitGraphService, WAIT_LEASE_MS } = await import("../../../packages/gateway/src/agents/wait-graph.js");
    const owner = "renew-lock";
    let clock = Date.now();
    const graph = createWaitGraphService({ db, inbox: createInboxService({ db }), computerId: "main", now: () => new Date(clock) });
    const party = (id: string) => ({ kind: "node" as const, id: `renew:${id}`, name: id });
    const edge = await graph.register(owner, { waiter: party("A"), target: party("B"), reason: "wait" });
    // Another registration holds the owner's graph lock.
    const holder = paused(other,
      async (trx) => { await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`matrix-agents-waitgraph:${owner}`}, 0))`.execute(trx); },
      async () => undefined);
    await holder.held;
    let outcome: unknown = "waiting";
    const renewal = graph.renew(owner, edge.id).then(() => { outcome = "renewed"; }, (error: unknown) => { outcome = error; });
    try {
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(outcome).toBe("waiting");
      clock += WAIT_LEASE_MS + 1;
    } finally {
      holder.release();
    }
    await Promise.all([holder.done, renewal]);
    expect(outcome).toMatchObject({ code: "not_found" });
  });

  it("two concurrent picks on one decision gate: exactly one wins and the pane hears it once", async () => {
    const { createDecisionsService } = await import("../../../packages/gateway/src/agents/decisions-service.js");
    const sent: string[] = [];
    const envelope = (_from: { tabId: string; name: string }, text: string) => text;
    const sendText = async (_ref: unknown, text: string) => { sent.push(text); };
    const a = createDecisionsService({ db, inbox: createInboxService({ db }), computerId: "main", envelope, sendText });
    const b = createDecisionsService({ db: other, inbox: createInboxService({ db: other }), computerId: "main", envelope, sendText });
    const gate = await a.ask(OWNER, { question: "Ship now?", options: ["Yes", "No"], clientRequestId: "pg-decision-1" }, { kind: "pane", workspaceId: "w1", tabId: "asker" });
    const results = await Promise.allSettled([
      a.choose(OWNER, gate.id, { optionIndex: 0, revision: 1, clientRequestId: "pg-choose-a" }),
      b.choose(OWNER, gate.id, { optionIndex: 1, revision: 1, clientRequestId: "pg-choose-b" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(sent).toHaveLength(1);
    a.close();
    b.close();
  });

  it("two concurrent adds at 99 comments: the batch stops at 100", async () => {
    const { createReviewBatchesService } = await import("../../../packages/gateway/src/agents/review-batches.js");
    const a = createReviewBatchesService({ db, nodes: {} as never, spawn: {} as never });
    const b = createReviewBatchesService({ db: other, nodes: {} as never, spawn: {} as never });
    const batch = await a.create(OWNER, { title: "Cap", clientRequestId: "pg-review-1" });
    const comment = (i: number) => ({ kind: "diff" as const, path: `src/f${i}.ts`, line: 1, body: `c${i}` });
    await a.add(OWNER, batch.id, Array.from({ length: 99 }, (_, i) => comment(i)));
    const results = await Promise.allSettled([a.add(OWNER, batch.id, [comment(99)]), b.add(OWNER, batch.id, [comment(100)])]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rows = await db.selectFrom("agent_review_comments").select("id").where("batch_id", "=", batch.id).execute();
    expect(rows).toHaveLength(100);
  });
});
