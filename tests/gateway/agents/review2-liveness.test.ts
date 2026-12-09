import { Kysely, sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { BROADCAST_ATTEMPT_MS } from "../../../packages/gateway/src/agents/broadcast-service.js";
import { createInboxService } from "../../../packages/gateway/src/agents/inbox-service.js";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import type { SpawnRunner } from "../../../packages/gateway/src/agents/spawn-service.js";
import { createWaitGraphService, WAIT_LEASE_MS } from "../../../packages/gateway/src/agents/wait-graph.js";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";
import { OWNER, terminalItem } from "./support.js";

interface Statement { sql: string; parameters: readonly unknown[] }

/**
 * Which lock each statement of a write takes: "row" for a new inbox row lock, "event" for the
 * owner's event-sequence lock. Stamping `last_seq` on a row the transaction already holds is neither.
 */
function lockOrder(statements: readonly Statement[]): Array<"row" | "event"> {
  return statements.flatMap(({ sql: text, parameters }): Array<"row" | "event"> => {
    if (text.includes("pg_advisory_xact_lock")) return parameters.some((value) => typeof value === "string" && value.startsWith("matrix-agents-events:")) ? ["event"] : [];
    if (!text.includes('"agent_inbox_items"')) return [];
    if (/^insert into "agent_inbox_items"/i.test(text) || /\bfor update\b/i.test(text)) return ["row"];
    if (/^update "agent_inbox_items"/i.test(text) && !/^update "agent_inbox_items" set "last_seq" = \$1 where "id" = \$2/i.test(text)) return ["row"];
    return [];
  });
}

/** Spec LIV-6: every inbox row lock comes before the event-sequence lock. */
function expectRowsBeforeEvents(statements: readonly Statement[]): void {
  const order = lockOrder(statements);
  expect(order).toContain("row");
  expect(order).toContain("event");
  expect(order.lastIndexOf("row")).toBeLessThan(order.indexOf("event"));
}

describe("WS-4 round-2 review: lock ordering and claims", () => {
  let db: Kysely<AgentsDatabase>;
  let statements: Statement[];
  let services: AgentOrchestrationServices;
  let clock: number;
  let sent: string[];
  /** What `sendText` does for a tab: wait for this promise first (a rejection fails the send). */
  let holds: Map<string, Promise<void>>;
  let probe: (tabId: string) => Promise<{ screen?: string; reportedAt?: string } | null>;
  let spawned = 0;

  const spawn = async (name: string) => {
    spawned += 1;
    return (await services.spawn.spawn(OWNER, { name, harness: "claude", clientRequestId: `review2-req-${spawned}`, target: "tab", background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" })).node;
  };
  const working = async (name: string) => {
    const node = await spawn(name);
    await services.nodes.track(OWNER, { ref: { workspaceId: node.workspaceId, tabId: node.tabId }, state: "live", agentStatus: "working" });
    return node;
  };
  const items = async () => (await services.inbox.list(OWNER, { filter: "all", limit: 50 })).items;

  beforeEach(async () => {
    const instance = await createTestPGlite();
    statements = [];
    db = new Kysely<AgentsDatabase>({
      dialect: instance.dialect,
      log: (event) => { if (event.level === "query") statements.push({ sql: event.query.sql, parameters: event.query.parameters }); },
    });
    clock = Date.parse("2026-12-08T09:00:00Z");
    sent = [];
    holds = new Map();
    probe = async () => null;
    spawned = 0;
    let tab = 0;
    const runner: SpawnRunner = { async run(input) { tab += 1; const ref = { workspaceId: "w1", tabId: `t${tab}` }; input.onStarted?.({ ref, tab: { name: input.name } }); return { ref }; } };
    services = await createAgentOrchestrationServices({
      db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix", now: () => new Date(clock), watchdogAutostart: false,
      sendText: async (ref) => {
        sent.push(ref.tabId);
        await holds.get(ref.tabId);
      },
      terminate: async () => undefined,
      progressProbe: (ref) => probe(ref.tabId),
    });
  });
  afterEach(async () => {
    await services.close();
    await db.destroy();
  });

  // Fault: the code and the model agree an expired wait cannot be renewed, but the renewal
  // read the clock before its statement and ran outside the graph lock.
  describe("wait graph (round-2 P1-6)", () => {
    const party = (id: string) => ({ kind: "node" as const, id: `main:w1:${id}:1`, name: id });

    it("refuses a renewal that reaches the database after the lease ran out, so the reverse wait stays the only edge", async () => {
      const start = clock;
      // The renewal's clock: early until its first statement has run, late afterwards (the statement was delayed).
      let delayedFrom: number | null = null;
      const graph = createWaitGraphService({
        db, inbox: services.inbox, computerId: "main",
        now: () => new Date(delayedFrom !== null && statements.length === delayedFrom ? start + WAIT_LEASE_MS - 1 : clock),
      });
      const first = await graph.register(OWNER, { waiter: party("a"), target: party("b"), reason: "wait" });
      clock = start + WAIT_LEASE_MS + 1;
      // a → b has expired, so the reverse wait is admitted.
      await graph.register(OWNER, { waiter: party("b"), target: party("a"), reason: "wait" });

      delayedFrom = statements.length;
      await expect(graph.renew(OWNER, first.id)).rejects.toMatchObject({ code: "not_found" });
      delayedFrom = null;
      expect((await graph.get(OWNER)).edges.map((edge) => `${edge.waiter.name}→${edge.target.name}`)).toEqual(["b→a"]);
    });

    it("renews under the owner's wait-graph lock, the lock insertion takes", async () => {
      const edge = await services.waitGraph.register(OWNER, { waiter: party("a"), target: party("b"), reason: "wait" });
      statements.length = 0;
      clock += 60_000;
      await services.waitGraph.renew(OWNER, edge.id);
      const lockAt = statements.findIndex((statement) => statement.parameters.includes(`matrix-agents-waitgraph:${OWNER}`));
      const updateAt = statements.findIndex((statement) => /^update "agent_wait_edges"/i.test(statement.sql));
      expect(lockAt).toBeGreaterThanOrEqual(0);
      expect(updateAt).toBeGreaterThan(lockAt);
      expect(Date.parse((await services.waitGraph.get(OWNER)).edges[0]!.leaseExpiresAt)).toBe(clock + WAIT_LEASE_MS);
    });
  });

  // Fault: a writer took the event-sequence lock and then a new inbox row lock, while a
  // dismiss held that row and waited for the sequence lock (a deadlock on real PostgreSQL).
  describe("inbox lock order (round-2 P1-7)", () => {
    it("resolves soft-cap victims before it appends any event", async () => {
      const inbox = createInboxService({ db, now: () => new Date(clock), softCap: 1 });
      const old = (await inbox.upsert(OWNER, terminalItem("w1:old", { kind: "info" })))!;
      clock += 1_000;
      statements.length = 0;
      const fresh = (await inbox.upsert(OWNER, terminalItem("w1:new")))!;
      expectRowsBeforeEvents(statements);
      // Same outcome as before: the oldest info item gave way, each change has its event.
      expect(fresh.state).toBe("open");
      expect((await inbox.get(OWNER, old.id)).state).toBe("resolved");
      const events = await db.selectFrom("agent_events").select(["type", "subject_id"]).where("owner_id", "=", OWNER).orderBy("seq").execute();
      expect(events.slice(-2)).toEqual([{ type: "inbox.item.upserted", subject_id: fresh.id }, { type: "inbox.item.resolved", subject_id: old.id }]);
    });

    it("skips a soft-cap victim that is locked (FOR UPDATE SKIP LOCKED), so the cap never waits behind another writer", async () => {
      const inbox = createInboxService({ db, now: () => new Date(clock), softCap: 1 });
      await inbox.upsert(OWNER, terminalItem("w1:old", { kind: "info" }));
      statements.length = 0;
      await inbox.upsert(OWNER, terminalItem("w1:new"));
      expect(statements.some((statement) => /"agent_inbox_items"/.test(statement.sql) && /for update skip locked/i.test(statement.sql))).toBe(true);
    });

    it("returns the capped item's final state when the cap resolves the very item just written", async () => {
      const inbox = createInboxService({ db, now: () => new Date(clock), softCap: 1 });
      await inbox.upsert(OWNER, terminalItem("w1:question"));
      clock += 1_000;
      const done = (await inbox.upsert(OWNER, terminalItem("w1:done", { kind: "done" })))!;
      expect(done.state).toBe("resolved");
      expect(done.seq).toBe((await inbox.counts(OWNER)).seq);
    });

    it("stages several writes: rows in (source, sourceRef) order, no event until publish, events in the caller's order", async () => {
      const inbox = createInboxService({ db, now: () => new Date(clock) });
      await inbox.upsert(OWNER, terminalItem("w1:blocked"));
      const before = (await inbox.counts(OWNER)).seq;
      statements.length = 0;
      const published = await db.transaction().execute(async (trx) => {
        const staged = await inbox.stageIn(trx, OWNER, [
          { type: "upsert", input: terminalItem("w1:zeta") },
          { type: "resolve", source: "terminal", sourceRef: "w1:blocked" },
          { type: "upsert", input: terminalItem("w1:alpha") },
          { type: "resolve", source: "terminal", sourceRef: "w1:absent" },
        ]);
        const events = await trx.selectFrom("agent_events").select("seq").where("owner_id", "=", OWNER).where("seq", ">", String(before)).execute();
        expect(events).toHaveLength(0);
        return staged.publish();
      });
      expectRowsBeforeEvents(statements);
      const touched = statements.filter((statement) => /^(insert into|update) "agent_inbox_items"/i.test(statement.sql) && !/set "last_seq"/.test(statement.sql))
        .map((statement) => statement.parameters.find((value) => typeof value === "string" && value.startsWith("w1:")));
      expect(touched).toEqual(["w1:absent", "w1:alpha", "w1:blocked", "w1:zeta"]);
      expect(published.map((item) => item && [item.sourceRef, item.state])).toEqual([["w1:zeta", "open"], ["w1:blocked", "resolved"], ["w1:alpha", "open"], null]);
      expect(published.filter(Boolean).map((item) => item!.seq)).toEqual([before + 1, before + 2, before + 3]);
    });

    it("an approval registration writes its terminal item and its approval item before any event", async () => {
      await services.inbox.upsert(OWNER, terminalItem("w1:ta"));
      statements.length = 0;
      const approval = await services.approvals.register(OWNER, { workspaceId: "w1", tabId: "ta", title: "Claude Code" }, {
        caller: { sessionName: `matrix-w-${"1".repeat(32)}`, paneId: "1" }, harness: "claude", requestId: "review2-approval",
        sessionGeneration: "gen-1", actionSummary: "Bash: git push", actionDigest: "a".repeat(64),
      });
      expectRowsBeforeEvents(statements);
      expect((await items()).map((item) => [item.source, item.sourceRef, item.kind])).toEqual([["approval", approval.id, "approval"]]);
    });

    it("mark all read locks its rows in (source, sourceRef) order before it changes them", async () => {
      await services.inbox.upsert(OWNER, terminalItem("w1:b"));
      await services.inbox.upsert(OWNER, terminalItem("w1:a"));
      statements.length = 0;
      expect((await services.inbox.markRead(OWNER, { device: "mac" })).itemIds).toHaveLength(2);
      const lock = statements.find((statement) => /"agent_inbox_items"/.test(statement.sql) && /for update/i.test(statement.sql));
      expect(lock?.sql).toMatch(/order by "source"( asc)?, "source_ref"( asc)? for update/i);
      expectRowsBeforeEvents(statements);
    });
  });

  // Fault: a retry overlapping a send in flight moved its recipient to "uncertain" (Send again
  // then delivered twice), and a send whose acknowledgement write failed was resent automatically.
  describe("broadcast attempt claims (round-2 P1-9)", () => {
    const request = (nodeId: string, id: string) => ({ nodeIds: [nodeId], text: "Rebase on main before you push", clientRequestId: id });
    function hold(tabId: string): { release(): void; fail(error: Error): void } {
      let release!: () => void;
      let fail!: (error: Error) => void;
      holds.set(tabId, new Promise<void>((resolve, reject) => { release = resolve; fail = reject; }));
      return { release, fail };
    }

    it("leaves a recipient whose send is in flight alone: a retry and Send again deliver nothing more", async () => {
      const node = await spawn("api");
      const gate = hold(node.tabId);
      const first = services.broadcasts.send(OWNER, request(node.id, "review2-broadcast-1"));
      await vi.waitFor(() => expect(sent).toHaveLength(1));

      const retry = await services.broadcasts.send(OWNER, request(node.id, "review2-broadcast-1"));
      expect(retry.recipients[0]).toMatchObject({ state: "sending" });
      expect(retry.counts).toMatchObject({ uncertain: 0, pending: 1 });
      const again = await services.broadcasts.sendAgain(OWNER, retry.id, [node.id]);
      expect(again.recipients[0]).toMatchObject({ state: "sending" });

      gate.release();
      expect((await first).recipients[0]).toMatchObject({ state: "delivered" });
      expect(sent).toEqual([node.tabId]);
    });

    it("lets an expired attempt become uncertain, and its late failure cannot undo a later delivery", async () => {
      const node = await spawn("api");
      const gate = hold(node.tabId);
      const first = services.broadcasts.send(OWNER, request(node.id, "review2-broadcast-2"));
      await vi.waitFor(() => expect(sent).toHaveLength(1));

      clock += BROADCAST_ATTEMPT_MS + 1;
      const retry = await services.broadcasts.send(OWNER, request(node.id, "review2-broadcast-2"));
      expect(retry.recipients[0]).toMatchObject({ state: "uncertain" });
      expect(sent).toHaveLength(1);
      holds.delete(node.tabId);
      const again = await services.broadcasts.sendAgain(OWNER, retry.id, [node.id]);
      expect(again.recipients[0]).toMatchObject({ state: "delivered" });
      expect(sent).toHaveLength(2);

      gate.fail(new Error("pane gone"));
      expect((await first).recipients[0]).toMatchObject({ state: "delivered", failure: null });
    });

    it("keeps 'sent, but the delivered write failed' as uncertain and never resends it on a retry", async () => {
      const node = await spawn("api");
      await sql`CREATE FUNCTION refuse_delivered() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.state = 'delivered' THEN RAISE EXCEPTION 'acknowledgement lost'; END IF; RETURN NEW; END $$`.execute(db);
      await sql`CREATE TRIGGER refuse_delivered BEFORE UPDATE ON agent_broadcast_recipients FOR EACH ROW EXECUTE FUNCTION refuse_delivered()`.execute(db);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      try {
        const first = await services.broadcasts.send(OWNER, request(node.id, "review2-broadcast-3"));
        expect(first.recipients[0]).toMatchObject({ state: "uncertain", failure: null });
        await sql`DROP TRIGGER refuse_delivered ON agent_broadcast_recipients`.execute(db);
        const retry = await services.broadcasts.send(OWNER, request(node.id, "review2-broadcast-3"));
        expect(retry.recipients[0]).toMatchObject({ state: "uncertain" });
        expect(sent).toEqual([node.tabId]);
      } finally {
        warn.mockRestore();
      }
    });
  });

  // Fault: every pass probed the same first 200 working agents, and an agent whose screen
  // could not be read was reported Stalled on its timestamp alone.
  describe("watchdog sampling (round-2 P1-12)", () => {
    const stalled = async () => (await items()).filter((item) => item.kind === "stalled");

    it("moves on to later agents on the next pass when the first 200 probes fail", async () => {
      const seed = await working("soak");
      const row = await db.selectFrom("agent_nodes").selectAll().where("id", "=", seed.id).executeTakeFirstOrThrow();
      await db.insertInto("agent_nodes").values(Array.from({ length: 250 }, (_, index) => ({
        ...row, id: `${row.id}-${String(index).padStart(3, "0")}`, tab_id: `bulk${index}`, name: `soak-${index}`, labels: JSON.stringify(row.labels),
      }))).execute();
      const probed: string[][] = [];
      probe = async (tabId) => {
        probed.at(-1)!.push(tabId);
        throw new Error("runtime busy");
      };
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      try {
        for (let pass = 0; pass < 2; pass += 1) {
          probed.push([]);
          clock += 5_000;
          await services.watchdog.tick();
        }
      } finally {
        warn.mockRestore();
      }
      expect(probed[0]).toHaveLength(200);
      expect(probed[1]).toHaveLength(51);
      expect(new Set(probed.flat()).size).toBe(251);
    });

    it("does not report an agent whose progress cannot be read, and reports it once an unchanged screen confirms the stall", async () => {
      await working("busy");
      clock += 11 * 60_000;
      // The runtime cannot say (no screen): quiet by the timestamp is not a confirmed stall.
      expect((await services.watchdog.tick()).stalled).toBe(0);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      try {
        probe = async () => { throw new Error("runtime busy"); };
        clock += 61_000;
        expect((await services.watchdog.tick()).stalled).toBe(0);
      } finally {
        warn.mockRestore();
      }
      probe = async () => ({ reportedAt: new Date(clock - 20 * 60_000).toISOString() });
      clock += 61_000;
      expect((await services.watchdog.tick()).stalled).toBe(0);
      expect(await stalled()).toHaveLength(0);

      probe = async () => ({ screen: "$ " });
      clock += 61_000;
      expect((await services.watchdog.tick()).stalled).toBe(0);
      clock += 61_000;
      expect((await services.watchdog.tick()).stalled).toBe(1);
      expect(await stalled()).toHaveLength(1);
    });

    it("keeps an open Stalled item while the agent's progress is unreadable (neither cleared nor reported again)", async () => {
      await working("busy");
      probe = async () => ({ screen: "$ " });
      await services.watchdog.tick();
      clock += 11 * 60_000;
      expect((await services.watchdog.tick()).stalled).toBe(1);
      probe = async () => null;
      clock += 61_000;
      expect(await services.watchdog.tick()).toMatchObject({ stalled: 0, recovered: 0 });
      expect(await stalled()).toHaveLength(1);
    });
  });
});
