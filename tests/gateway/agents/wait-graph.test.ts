import fc from "fast-check";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WaitCycleResponseSchema } from "@matrix-os/contracts/agents-orchestration";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { createAgentsWaitGraphRoutes } from "../../../packages/gateway/src/agents/routes/wait-graph.js";
import { createAgentsInboxRoutes } from "../../../packages/gateway/src/agents/routes/inbox.js";
import { findCycle } from "../../../packages/gateway/src/agents/wait-graph.js";
import type { SpawnRunner, TabRef } from "../../../packages/gateway/src/agents/spawn-service.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const party = (id: string) => ({ kind: "node" as const, id: `main:w1:${id}:1`, name: id });

describe("wait graph and watchdog (A6)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let clock: number;
  const sent: Array<{ ref: TabRef; text: string }> = [];
  const interrupted: TabRef[] = [];

  function app() {
    const hono = new Hono();
    const context = createAgentsRouteContext({ enabled: true, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "jwt" }), ownerIds: [OWNER] });
    hono.route("/api/agents", createAgentsWaitGraphRoutes(context));
    hono.route("/api/agents", createAgentsInboxRoutes(context));
    return hono;
  }
  const post = (path: string, body: unknown) => app().request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const wait = (waiter: string, target: string) => post("/api/agents/wait-graph/edges", { waiter: party(waiter), target: party(target), reason: "wait_children" });

  beforeEach(async () => {
    sent.length = 0;
    interrupted.length = 0;
    fixture = await createAgentsTestDb();
    clock = Date.parse("2026-12-08T04:00:00Z");
    let tab = 0;
    const runner: SpawnRunner = { async run(input) { tab += 1; const ref = { workspaceId: "w1", tabId: `t${tab}` }; input.onStarted?.({ ref, tab: { name: input.name } }); return { ref }; } };
    services = await createAgentOrchestrationServices({
      db: fixture.db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix", now: () => new Date(clock), watchdogAutostart: false,
      sendText: async (ref, text) => { sent.push({ ref, text }); }, terminate: async () => undefined, interrupt: async (ref) => { interrupted.push(ref); },
    });
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  it("refuses a cycle with 409 and reports the prevented wait without storing the rejected edge or requesting attention", async () => {
    expect((await wait("a", "b")).status).toBe(200);
    expect((await wait("b", "c")).status).toBe(200);
    const refused = await wait("c", "a");
    expect(refused.status).toBe(409);
    expect(WaitCycleResponseSchema.parse(await refused.json()).cycle).toEqual(["c", "a", "b", "c"]);
    const activity = () => services.inbox.list(OWNER, { filter: "all", limit: 10 });
    const rejected = (await activity()).items;
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ kind: "info", source: "watchdog", preview: "c → a rejected before the new wait began.", actions: [{ type: "dismiss", label: "Dismiss" }] });
    expect((await activity()).counts.needsYou).toBe(0);
    expect((await wait("c", "a")).status).toBe(409);
    expect((await activity()).items[0]?.revision).toBe(rejected[0]!.revision);
    expect((await wait("a", "a")).status).toBe(409);
    expect((await activity()).items).toHaveLength(1);
    const report = vi.spyOn(services.inbox, "upsert").mockRejectedValueOnce(new Error("inbox unavailable"));
    expect((await wait("c", "a")).status).toBe(409);
    expect(report).toHaveBeenCalledOnce();
    report.mockRestore();
    const graph = await (await app().request("/api/agents/wait-graph")).json();
    expect(graph.edges).toHaveLength(2);
  });

  it("renews and expires leases; an expired edge no longer blocks", async () => {
    const edge = (await (await wait("a", "b")).json()).edge;
    clock += 170_000;
    expect((await post(`/api/agents/wait-graph/edges/${edge.id}/renew`, {})).status).toBe(200);
    clock += 170_000;
    expect((await wait("b", "a")).status).toBe(409);
    clock += 20_000;
    expect((await services.waitGraph.sweep(OWNER)).expired).toBe(1);
    expect((await wait("b", "a")).status).toBe(200);
  });

  it("turns a cycle that formed anyway into one Deadlock item naming it", async () => {
    await wait("a", "b");
    // An older bundle (or a status-derived wait) wrote the closing edge without the check.
    await fixture.db.insertInto("agent_wait_edges").values({
      id: "00000000-0000-4000-8000-000000000001", owner_id: OWNER, waiter_kind: "node", waiter_id: party("b").id, waiter_name: "b",
      target_kind: "node", target_id: party("a").id, target_name: "a", reason: "wait", lease_expires_at: new Date(clock + 60_000), created_at: new Date(clock),
    }).execute();
    expect((await services.watchdog.tick()).deadlocks).toBe(1);
    expect((await services.watchdog.tick()).deadlocks).toBe(0);
    const items = (await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "deadlock", source: "watchdog" });
    expect(items[0]!.preview).toMatch(/a → b → a|b → a → b/);
  });

  it("marks a working agent with no progress for 10 min as Stalled; Nudge and Interrupt reach its pane; progress clears it", async () => {
    const node = (await services.spawn.spawn(OWNER, { name: "soak", harness: "claude", clientRequestId: "stall-req-1", target: "tab", background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" })).node;
    const ref = { workspaceId: node.workspaceId, tabId: node.tabId };
    await services.nodes.track(OWNER, { ref, state: "live", agentStatus: "working" });
    clock += 9 * 60_000;
    expect((await services.watchdog.tick()).stalled).toBe(0);
    clock += 2 * 60_000;
    expect((await services.watchdog.tick()).stalled).toBe(1);
    expect((await services.watchdog.tick()).stalled).toBe(0);
    const item = (await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items[0]!;
    expect(item).toMatchObject({ kind: "stalled", title: "soak", preview: "No progress for 10 min" });
    expect(item.actions.map((action) => action.type)).toEqual(["nudge", "interrupt", "open"]);
    expect((await post(`/api/agents/inbox/${item.id}/actions`, { type: "nudge", baseRevision: item.revision })).status).toBe(200);
    expect(sent[0]!.text).toContain("Reply with your status");
    expect((await post(`/api/agents/inbox/${item.id}/actions`, { type: "interrupt", baseRevision: item.revision })).status).toBe(200);
    expect(interrupted).toEqual([ref]);
    await services.nodes.track(OWNER, { ref, state: "live", agentStatus: "working", statusMessage: "running tests" });
    expect((await services.watchdog.tick()).recovered).toBe(1);
    expect((await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items).toHaveLength(0);
  });

  it("matches the WaitGraph model: registering random waits never leaves a cycle in the stored graph", async () => {
    const names = ["a", "b", "c", "d"];
    await fc.assert(fc.asyncProperty(fc.array(fc.tuple(fc.constantFrom(...names), fc.constantFrom(...names)), { minLength: 1, maxLength: 12 }), async (pairs) => {
      await fixture.db.deleteFrom("agent_wait_edges").execute();
      for (const [waiter, target] of pairs) await services.waitGraph.register(OWNER, { waiter: party(waiter), target: party(target), reason: "wait" }).catch((error: unknown) => {
        if ((error as { code?: string }).code !== "wait_cycle") throw error;
      });
      const edges = (await services.waitGraph.get(OWNER)).edges.map((edge) => ({ from: edge.waiter.id, to: edge.target.id }));
      for (const edge of edges) {
        const others = edges.filter((other) => other !== edge);
        expect(findCycle(others, edge.from, edge.to)).toBeNull();
      }
    }), { numRuns: 40 });
  }, 120_000);
});
