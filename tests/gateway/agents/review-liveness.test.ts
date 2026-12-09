import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WaitCycleResponseSchema } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { createAgentsWaitGraphRoutes } from "../../../packages/gateway/src/agents/routes/wait-graph.js";
import { createDecisionsService } from "../../../packages/gateway/src/agents/decisions-service.js";
import { createAgentOrchestrationKernelTools } from "../../../packages/gateway/src/agents/kernel-tools.js";
import { createWaitObserver } from "../../../packages/gateway/src/agents/wait-observer.js";
import type { SpawnRunner } from "../../../packages/gateway/src/agents/spawn-service.js";
import { startAgentsStudio } from "../../../packages/gateway/src/server/agents-routes.js";
import { createTerminalAgentServices } from "../../../packages/gateway/src/terminal-agent/services.js";
import { terminalAgentEnvelope } from "../../../packages/gateway/src/terminal-agent/envelope.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const party = (id: string) => ({ kind: "node" as const, id: `main:w1:${id}:1`, name: id });
const ASK = { question: "Ship now or after the freeze?", options: ["Now", "After the freeze"] };

/**
 * A database whose next read of `agent_decisions` answers with `row`: what a reader saw
 * just before another request committed. PGlite runs one transaction at a time, so this
 * is how a test puts a commit between a read and the write that follows it.
 */
function withStaleRead<T extends object>(db: T, armed: { row: unknown; inTransaction: boolean } | null): { db: T; arm(next: typeof armed): void } {
  let pending = armed;
  const answering = (builder: object, row: unknown): object => new Proxy(builder, {
    get(target, prop) {
      if (prop === "executeTakeFirst" || prop === "executeTakeFirstOrThrow") return async () => row;
      const value = Reflect.get(target, prop) as unknown;
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const out = (value as (...inner: unknown[]) => unknown).apply(target, args);
        return out && typeof out === "object" ? answering(out, row) : out;
      };
    },
  });
  const reads = (executor: object, inTransaction: boolean): object => new Proxy(executor, {
    get(target, prop) {
      const value = Reflect.get(target, prop) as unknown;
      if (typeof value !== "function") return value;
      if (prop === "selectFrom") {
        return (table: string) => {
          const builder = (value as (name: string) => object).call(target, table);
          if (table !== "agent_decisions" || !pending || pending.inTransaction !== inTransaction) return builder;
          const row = pending.row;
          pending = null;
          return answering(builder, row);
        };
      }
      if (prop === "transaction" && !inTransaction) {
        return () => ({ execute: <R>(work: (trx: object) => Promise<R>) => (target as { transaction(): { execute(inner: (trx: object) => Promise<R>): Promise<R> } }).transaction().execute((trx) => work(reads(trx, true))) });
      }
      return (value as (...inner: unknown[]) => unknown).bind(target);
    },
  });
  return { db: reads(db, false) as T, arm(next) { pending = next; } };
}

describe("WS-4 review: liveness (wait graph, watchdog, decision gates, kernel tools)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let clock: number;
  let screen: string | null;
  let reportedAt: string | undefined;
  const captured: Array<{ event: string; properties: Record<string, unknown> }> = [];

  function app() {
    const hono = new Hono();
    hono.route("/api/agents", createAgentsWaitGraphRoutes(createAgentsRouteContext({ enabled: true, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "jwt" }), ownerIds: [OWNER] })));
    return hono;
  }
  const post = (path: string, body: unknown) => app().request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const wait = (waiter: string, target: string) => services.waitGraph.register(OWNER, { waiter: party(waiter), target: party(target), reason: "wait" });
  const edges = async () => (await services.waitGraph.get(OWNER)).edges;
  const items = async () => (await services.inbox.list(OWNER, { filter: "all", limit: 50 })).items;
  const events = async (type: string) => fixture.db.selectFrom("agent_events").select(["type", "subject_id"]).where("type", "=", type).execute();
  let spawned = 0;
  const spawn = async (name: string) => {
    spawned += 1;
    return (await services.spawn.spawn(OWNER, { name, harness: "claude", clientRequestId: `liveness-req-${spawned}`, target: "tab", background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" })).node;
  };
  const working = async (name: string) => {
    const node = await spawn(name);
    await services.nodes.track(OWNER, { ref: { workspaceId: node.workspaceId, tabId: node.tabId }, state: "live", agentStatus: "working" });
    return node;
  };

  beforeEach(async () => {
    captured.length = 0;
    spawned = 0;
    screen = null;
    reportedAt = undefined;
    fixture = await createAgentsTestDb();
    clock = Date.parse("2026-12-08T04:00:00Z");
    let tab = 0;
    const runner: SpawnRunner = { async run(input) { tab += 1; const ref = { workspaceId: "w1", tabId: `t${tab}` }; input.onStarted?.({ ref, tab: { name: input.name } }); return { ref }; } };
    services = await createAgentOrchestrationServices({
      db: fixture.db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix", now: () => new Date(clock), watchdogAutostart: false,
      sendText: async () => undefined, terminate: async () => undefined,
      analytics: (event, properties) => { captured.push({ event, properties }); },
      progressProbe: async () => (screen === null && !reportedAt ? null : { ...(screen === null ? {} : { screen }), ...(reportedAt ? { reportedAt } : {}) }),
    });
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  describe("wait graph", () => {
    // Codex P1-7 / Greptile 4179 wait-observer.ts:20: the first wait to end deleted the edge the second still held.
    it("gives overlapping waits on one pair their own edge, so ending one keeps the other's cycle protection", async () => {
      const first = await wait("a", "b");
      const second = await wait("a", "b");
      expect(second.id).not.toBe(first.id);
      await services.waitGraph.release(OWNER, first.id);
      await expect(wait("b", "a")).rejects.toMatchObject({ code: "wait_cycle" });
      await services.waitGraph.release(OWNER, second.id);
      await expect(wait("b", "a")).resolves.toMatchObject({ reason: "wait" });
    });

    it("keeps a child wait's edge while a second wait on the same child is still running", async () => {
      const lead = await spawn("lead");
      const child = await spawn("docs");
      const observe = createWaitObserver({ ownerId: OWNER, spawn: services.spawn, waitGraph: services.waitGraph });
      const refs = [{ workspaceId: lead.workspaceId, tabId: lead.tabId }, [{ workspaceId: child.workspaceId, tabId: child.tabId }]] as const;
      const endFirst = await observe(refs[0], [...refs[1]]);
      const endSecond = await observe(refs[0], [...refs[1]]);
      await endFirst();
      expect((await edges()).map((edge) => [edge.waiter.name, edge.target.name])).toEqual([["lead", "docs"]]);
      await endSecond();
      expect(await edges()).toHaveLength(0);
    });

    // Greptile 4179 wait-graph.ts:130: renewing an expired edge revived it beside the opposite wait.
    it("refuses to renew an expired edge, so it cannot come back beside a wait admitted since", async () => {
      const stale = await wait("a", "b");
      clock += 181_000;
      const opposite = await wait("b", "a");
      await expect(services.waitGraph.renew(OWNER, stale.id)).rejects.toMatchObject({ code: "not_found" });
      expect((await post(`/api/agents/wait-graph/edges/${stale.id}/renew`, {})).status).toBe(404);
      expect((await edges()).map((edge) => edge.id)).toEqual([opposite.id]);
      await expect(services.waitGraph.renew(OWNER, opposite.id)).resolves.toBeUndefined();
    });

    // Greptile 4179 contracts wait-graph.ts:33: a 66-name cycle did not parse with the exported schema.
    it("answers a long cycle with a bounded list of names the contract parses", async () => {
      const at = new Date(clock);
      await fixture.db.insertInto("agent_wait_edges").values(Array.from({ length: 80 }, (_, index) => ({
        id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, owner_id: OWNER, waiter_kind: "node", waiter_id: party(`n${index}`).id, waiter_name: `n${index}`,
        target_kind: "node", target_id: party(`n${index + 1}`).id, target_name: `n${index + 1}`, reason: "wait", lease_expires_at: new Date(clock + 60_000), created_at: at,
      }))).execute();
      const refused = await post("/api/agents/wait-graph/edges", { waiter: party("n80"), target: party("n0"), reason: "wait" });
      expect(refused.status).toBe(409);
      const cycle = WaitCycleResponseSchema.parse(await refused.json()).cycle;
      expect(cycle.length).toBeLessThanOrEqual(64);
      expect([cycle[0], cycle[1], cycle.at(-1)]).toEqual(["n80", "n0", "n80"]);
      expect(cycle.some((name) => /more/.test(name))).toBe(true);
    });

    // Greptile 4179 wait-graph.ts:161 and watchdog.ts:54 (deadlock path): the warning stayed after the cycle ended.
    it("writes a deadlock warning with its event and clears it once the cycle is gone", async () => {
      await wait("a", "b");
      await fixture.db.insertInto("agent_wait_edges").values({
        id: "00000000-0000-4000-8000-0000000000aa", owner_id: OWNER, waiter_kind: "node", waiter_id: party("b").id, waiter_name: "b",
        target_kind: "node", target_id: party("a").id, target_name: "a", reason: "wait", lease_expires_at: new Date(clock + 60_000), created_at: new Date(clock),
      }).execute();
      expect((await services.watchdog.tick()).deadlocks).toBe(1);
      expect(await items()).toEqual([expect.objectContaining({ kind: "deadlock", state: "open" })]);
      expect(await events("waitgraph.cycle")).toHaveLength(1);
      await services.waitGraph.release(OWNER, "00000000-0000-4000-8000-0000000000aa");
      await services.watchdog.tick();
      expect(await items()).toHaveLength(0);
    });

    // Codex P1-7 (spec LIV-3: every wait is an edge): kernel waits and decision-gate waits were not in the graph.
    it("holds an edge for a kernel agents_wait while it runs", async () => {
      const node = await spawn("builder");
      const during: Awaited<ReturnType<typeof edges>> = [];
      const tools = createAgentOrchestrationKernelTools(() => services, {
        sleep: async () => {
          during.push(...await edges());
          await services.nodes.track(OWNER, { ref: { workspaceId: node.workspaceId, tabId: node.tabId }, state: "finished", exitCode: 0 });
        },
      });
      expect(await tools.wait({ nodeIds: [node.id], timeoutMs: 5_000 })).toMatchObject({ timedOut: false });
      expect(during).toEqual([expect.objectContaining({ reason: "wait", waiter: expect.objectContaining({ name: "Matrix" }), target: { kind: "node", id: node.id, name: "builder" } })]);
      expect(await edges()).toHaveLength(0);
    });

    it("holds an edge from the asker to its decision gate while the wait runs", async () => {
      const gate = await services.decisions.ask(OWNER, { ...ASK, clientRequestId: "edge-decision-1" }, { kind: "pane", workspaceId: "w1", tabId: "asker" });
      const waiting = services.decisions.await(OWNER, gate.id, 30_000);
      await vi.waitFor(async () => expect(await edges()).toHaveLength(1));
      expect((await edges())[0]).toMatchObject({ reason: "decision", waiter: { kind: "node", id: "tab:w1:asker" }, target: { kind: "decision", id: gate.id } });
      await services.decisions.choose(OWNER, gate.id, { optionIndex: 0, revision: 1, clientRequestId: "edge-choose-1" });
      expect(await waiting).toMatchObject({ state: "chosen" });
      expect(await edges()).toHaveLength(0);
    });
  });

  describe("watchdog", () => {
    const stalledItems = async () => (await items()).filter((item) => item.kind === "stalled");
    /** A stall is confirmed by a screen read twice and found unchanged (round-2 P1-12): this is the first read. */
    const idleScreenSeen = async () => {
      screen = "$ ";
      await services.watchdog.tick();
    };

    // Codex P1-12: only status changes counted as progress, so ten minutes of output became a Stalled item.
    it("does not report an agent whose screen keeps changing, reports it once the screen stops, and clears on a hook report", async () => {
      await working("busy");
      for (let minute = 1; minute <= 12; minute += 1) {
        clock += 60_000;
        screen = `compiling… ${minute}`;
        expect((await services.watchdog.tick()).stalled).toBe(0);
      }
      let stalled = 0;
      for (let minute = 1; minute <= 12; minute += 1) {
        clock += 60_000;
        stalled += (await services.watchdog.tick()).stalled;
      }
      expect(stalled).toBe(1);
      expect(await stalledItems()).toHaveLength(1);
      clock += 60_000;
      reportedAt = new Date(clock - 1_000).toISOString();
      expect((await services.watchdog.tick()).recovered).toBe(1);
      expect(await stalledItems()).toHaveLength(0);
    });

    // Greptile 4179 watchdog.ts:42: both scans stopped at 200 rows and kept selecting the same ones.
    it("reports every stalled agent when there are more than one page of them", async () => {
      const seed = await working("soak");
      const row = await fixture.db.selectFrom("agent_nodes").selectAll().where("id", "=", seed.id).executeTakeFirstOrThrow();
      await fixture.db.insertInto("agent_nodes").values(Array.from({ length: 250 }, (_, index) => ({
        ...row, id: `${row.id}-${index}`, tab_id: `bulk${index}`, name: `soak-${index}`, labels: JSON.stringify(row.labels),
      }))).execute();
      // 200 screens are read per pass: two passes to see every screen once, two more to see them unchanged.
      await idleScreenSeen();
      await services.watchdog.tick();
      clock += 11 * 60_000;
      expect((await services.watchdog.tick()).stalled + (await services.watchdog.tick()).stalled).toBe(251);
      expect((await services.watchdog.tick()).stalled).toBe(0);
      await fixture.db.updateTable("agent_nodes").set({ agent_status: "idle" }).execute();
      expect((await services.watchdog.tick()).recovered).toBe(251);
      // ~750 transactional writes on PGlite: past the 20 s default on a loaded runner.
    }, 60_000);

    // Greptile 4179 watchdog.ts:47: a cut source ref merged long ids into one alert that recovery then resolved.
    it("keeps one Stalled item per agent when ids are long and share a prefix, and does not clear them while stalled", async () => {
      const [one, two] = [await working("long-one"), await working("long-two")];
      const prefix = `main:${"w".repeat(120)}:${"t".repeat(60)}`;
      await fixture.db.updateTable("agent_nodes").set({ id: `${prefix}:one` }).where("id", "=", one.id).execute();
      await fixture.db.updateTable("agent_nodes").set({ id: `${prefix}:two` }).where("id", "=", two.id).execute();
      await idleScreenSeen();
      clock += 11 * 60_000;
      expect(await services.watchdog.tick()).toMatchObject({ stalled: 2, recovered: 0 });
      expect((await stalledItems()).map((item) => item.title).sort()).toEqual(["long-one", "long-two"]);
      expect(await services.watchdog.tick()).toMatchObject({ stalled: 0, recovered: 0 });
      expect(await stalledItems()).toHaveLength(2);
    });

    // Greptile 4179 watchdog.ts:54: the item committed before its event, which was then never retried.
    it("writes a Stalled item and its event together, so a failed event leaves nothing behind and the next pass retries", async () => {
      await working("soak");
      await sql`CREATE FUNCTION fail_stall() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.type = 'watchdog.stall' THEN RAISE EXCEPTION 'injected'; END IF; RETURN NEW; END $$`.execute(fixture.db);
      await sql`CREATE TRIGGER fail_stall BEFORE INSERT ON agent_events FOR EACH ROW EXECUTE FUNCTION fail_stall()`.execute(fixture.db);
      await idleScreenSeen();
      clock += 11 * 60_000;
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      expect((await services.watchdog.tick()).stalled).toBe(0);
      warn.mockRestore();
      expect(await stalledItems()).toHaveLength(0);
      await sql`DROP TRIGGER fail_stall ON agent_events`.execute(fixture.db);
      expect((await services.watchdog.tick()).stalled).toBe(1);
      expect(await stalledItems()).toHaveLength(1);
      expect(await events("watchdog.stall")).toHaveLength(1);
    });

    // Greptile 4192 watchdog.ts:57: only the first stall of a node was counted.
    it("counts each stall episode once: a later stall of the same agent counts again, a longer one does not", async () => {
      const node = await working("soak");
      const ref = { workspaceId: node.workspaceId, tabId: node.tabId };
      const stalls = () => captured.filter((entry) => entry.event === "agents_watchdog_stall").length;
      await idleScreenSeen();
      clock += 11 * 60_000;
      await services.watchdog.tick();
      clock += 10 * 60_000;
      await services.watchdog.tick();
      expect(stalls()).toBe(1);
      await services.nodes.track(OWNER, { ref, state: "live", agentStatus: "working", statusMessage: "moving again" });
      expect((await services.watchdog.tick()).recovered).toBe(1);
      clock += 11 * 60_000;
      expect((await services.watchdog.tick()).stalled).toBe(1);
      expect(stalls()).toBe(2);
      expect(await events("watchdog.stall")).toHaveLength(2);
    });
  });

  describe("decision gates", () => {
    const ask = (id: string, minutes = 1) => services.decisions.ask(OWNER, { ...ASK, clientRequestId: id, timeoutMinutes: minutes }, { kind: "owner" });

    // Codex P1-8 / Greptile 4194 kernel-tools.ts:65: a gate past its deadline stayed open until the hourly sweep.
    it("expires a gate past its deadline when it is read, with its item and event, and agents_ask stops", async () => {
      const gate = await ask("expire-on-read-1");
      clock += 61_000;
      const waits = vi.spyOn(services.decisions, "await");
      const tools = createAgentOrchestrationKernelTools(() => services);
      expect(await tools.ask({ decisionId: gate.id, waitMs: 90_000 })).toMatchObject({ decisionId: gate.id, state: "expired", choice: null });
      expect(waits.mock.calls.length).toBeLessThanOrEqual(1);
      expect(await items()).toEqual([expect.objectContaining({ kind: "decision", preview: "Expired: nobody picked in time" })]);
      expect(await events("decision.expired")).toHaveLength(1);
      const waited = await ask("expire-on-wait-1");
      clock += 61_000;
      expect(await services.decisions.await(OWNER, waited.id, 30_000)).toMatchObject({ state: "expired" });
      const picked = await ask("expire-on-choose-1");
      clock += 61_000;
      await expect(services.decisions.choose(OWNER, picked.id, { optionIndex: 0, revision: 1, clientRequestId: "late-choose-1" })).rejects.toMatchObject({ code: "conflict" });
      expect(await services.decisions.get(OWNER, picked.id)).toMatchObject({ state: "expired" });
    });

    it("answers a wait past the waiter limit with rate_limited instead of an instant open, so agents_ask does not spin", async () => {
      const gate = await ask("capacity-1", 60);
      const held = Array.from({ length: 256 }, () => services.decisions.await(OWNER, gate.id, 30_000));
      await vi.waitFor(async () => expect(await edges()).toHaveLength(256), { timeout: 20_000 });
      await expect(services.decisions.await(OWNER, gate.id, 30_000)).rejects.toMatchObject({ code: "rate_limited" });
      const tools = createAgentOrchestrationKernelTools(() => services);
      await expect(tools.ask({ decisionId: gate.id, waitMs: 90_000 })).rejects.toMatchObject({ code: "rate_limited" });
      await services.decisions.choose(OWNER, gate.id, { optionIndex: 0, revision: 1, clientRequestId: "capacity-choose-1" });
      expect((await Promise.all(held)).every((result) => result.state === "chosen")).toBe(true);
    }, 60_000);

    // Codex P1-9 / Greptile 4194 decisions-service.ts:164: one transaction expired every gate, holding the event lock across inbox rows.
    it("expires each gate in its own transaction: one that fails does not undo the others", async () => {
      const gates = [await ask("sweep-gate-1"), await ask("sweep-gate-2"), await ask("sweep-gate-3")];
      await sql`CREATE FUNCTION fail_item() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.source_ref = ${sql.lit(gates[1]!.id)} AND NEW.preview LIKE 'Expired%' THEN RAISE EXCEPTION 'injected'; END IF; RETURN NEW; END $$`.execute(fixture.db);
      await sql`CREATE TRIGGER fail_item BEFORE INSERT OR UPDATE ON agent_inbox_items FOR EACH ROW EXECUTE FUNCTION fail_item()`.execute(fixture.db);
      clock += 61_000;
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      expect(await services.decisions.sweep(OWNER)).toBe(2);
      warn.mockRestore();
      const states = await fixture.db.selectFrom("agent_decisions").select(["id", "state"]).execute();
      expect(Object.fromEntries(states.map((row) => [row.id, row.state]))).toEqual({ [gates[0]!.id]: "expired", [gates[1]!.id]: "open", [gates[2]!.id]: "expired" });
    });

    describe("with a commit between a read and what follows it", () => {
      const build = (db: Kysely<AgentsDatabase>) => createDecisionsService({ db, inbox: services.inbox, computerId: "main", envelope: terminalAgentEnvelope, now: () => new Date(clock) });

      // Greptile 4194 decisions-service.ts:118: the retry that lost the race read `open`, updated nothing and threw conflict.
      it("returns the saved pick to an overlapping retry of the same choice", async () => {
        const gate = await ask("retry-gate-1", 60);
        const before = await fixture.db.selectFrom("agent_decisions").selectAll().where("id", "=", gate.id).executeTakeFirstOrThrow();
        const request = { optionIndex: 1, revision: 1, clientRequestId: "retry-choose-1" };
        await services.decisions.choose(OWNER, gate.id, request);
        const stale = withStaleRead(fixture.db, { row: before, inTransaction: true });
        expect(await build(stale.db).choose(OWNER, gate.id, request)).toMatchObject({ replayed: true, decision: { state: "chosen", choice: 1 } });
        stale.arm({ row: before, inTransaction: true });
        await expect(build(stale.db).choose(OWNER, gate.id, { ...request, clientRequestId: "retry-choose-2" })).rejects.toMatchObject({ code: "conflict" });
      });

      // Greptile 4194 decisions-service.ts:136: a pick that landed before the waiter registered left the asker waiting.
      it("does not keep waiting for a pick that was saved just before the wait began, nor after an abort or close", async () => {
        const gate = await ask("await-race-1", 60);
        const before = await fixture.db.selectFrom("agent_decisions").selectAll().where("id", "=", gate.id).executeTakeFirstOrThrow();
        const aborted = new AbortController();
        aborted.abort();
        const started = Date.now();
        expect(await services.decisions.await(OWNER, gate.id, 5_000, aborted.signal)).toMatchObject({ state: "open" });
        await services.decisions.choose(OWNER, gate.id, { optionIndex: 0, revision: 1, clientRequestId: "await-race-choose-1" });
        const decisions = build(withStaleRead(fixture.db, { row: before, inTransaction: false }).db);
        expect(await decisions.await(OWNER, gate.id, 5_000)).toMatchObject({ state: "chosen" });
        const open = await ask("await-race-2", 60);
        decisions.close();
        expect(await decisions.await(OWNER, open.id, 5_000)).toMatchObject({ state: "open" });
        expect(Date.now() - started).toBeLessThan(3_000);
      });
    });
  });

  describe("kernel tools", () => {
    // Greptile 4191 kernel-tools.ts:38 (security): agents_spawn reached the terminal launcher without the project check terminal_run passes.
    it("puts agents_spawn through the same project admission as terminal_run", async () => {
      const home = await mkdtemp(join(tmpdir(), "matrix-liveness-"));
      const withProject = vi.fn(async (_owner: string, project: string | undefined, _kind: string, operation: () => Promise<unknown>) => {
        if (project === "fenced") throw Object.assign(new Error("project fenced"), { code: "forbidden" });
        return operation();
      });
      const built = createTerminalAgentServices({
        runtime: { listWorkspaces: async () => [], listAgentStatuses: async () => [] } as never, homePath: home, terminalOwnerIds: [OWNER],
        projectAdmission: { withProject, withWorkspace: async (_o: string, _w: string, _k: string, operation: () => Promise<unknown>) => operation() } as never,
      });
      try {
        const started = vi.fn(async () => ({ node: { id: "main:w1:t1:1" } }));
        built.setOrchestration({ spawn: started, children: vi.fn(), wait: vi.fn(), notes: vi.fn(), ask: vi.fn() });
        await expect(built.kernelTools.orchestration!.spawn({ name: "x", projectId: "fenced" })).rejects.toMatchObject({ code: "forbidden" });
        expect(started).not.toHaveBeenCalled();
        await built.kernelTools.orchestration!.spawn({ name: "x", projectId: "app" });
        expect(withProject).toHaveBeenLastCalledWith(OWNER, "app", "run", expect.any(Function));
        expect(started).toHaveBeenCalledTimes(1);
      } finally {
        await built.close();
        await rm(home, { recursive: true, force: true });
      }
    });

    // Greptile 4191 server/agents-routes.ts:226: a failed route mount left the kernel tools installed.
    it("removes the kernel tools again when mounting the routes fails at startup", async () => {
      const setOrchestration = vi.fn();
      const stopObserving = vi.fn();
      const ctx = {
        app: { route: () => { throw new Error("routes are sealed"); }, get: () => { throw new Error("routes are sealed"); } },
        upgradeWebSocket: () => undefined, kysely: null, ownerIds: [OWNER], requirePrincipal: () => ({ userId: OWNER, source: "jwt" }), homePath: "", env: {},
        terminalAgents: { events: undefined, verbs: {}, status: { get: async () => undefined }, agents: { observeWaits: () => stopObserving, resolveCaller: async () => undefined, stop: async () => undefined }, setOrchestration },
        ports: { get: () => null, provide: () => undefined, clear: () => undefined },
      };
      await expect(startAgentsStudio(ctx as never)).rejects.toThrow("routes are sealed");
      expect(setOrchestration.mock.calls.map((call) => call[0] === null)).toEqual([false, true]);
      expect(stopObserving).toHaveBeenCalledTimes(1);
    });
  });
});
