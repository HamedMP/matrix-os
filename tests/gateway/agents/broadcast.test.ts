import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BroadcastResponseSchema } from "@matrix-os/contracts/agents-orchestration";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { createAgentsBroadcastRoutes } from "../../../packages/gateway/src/agents/routes/broadcast.js";
import type { SpawnRunner } from "../../../packages/gateway/src/agents/spawn-service.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const runner: SpawnRunner = {
  async run(input) {
    const ref = { workspaceId: "w1", tabId: `t-${input.name}` };
    input.onStarted?.({ ref, tab: { incarnation: `ti_${"1".repeat(32)}`, name: input.name } });
    return { ref, firstMessage: { sent: true } };
  },
};

// Fault detected (spec 2782 BRD-1): a note reported "sent to all" when some failed, a retry
// that sends twice, or a crash mid-send that resends without the owner choosing it.
describe("broadcast to many agents (BRD-1)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let sent: Array<{ tabId: string; text: string }>;
  let failTabs: Set<string>;
  function app() {
    const hono = new Hono();
    hono.route("/api/agents", createAgentsBroadcastRoutes(createAgentsRouteContext({
      enabled: true, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "jwt" }), ownerIds: [OWNER],
    })));
    return hono;
  }
  const post = (path: string, body: unknown) => app().request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  async function spawn(name: string) {
    return (await services.spawn.spawn(OWNER, { target: "tab", name, harness: "claude", clientRequestId: `req-${name}-0001`, background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" })).node;
  }
  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    sent = [];
    failTabs = new Set();
    services = await createAgentOrchestrationServices({
      db: fixture.db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix", watchdogAutostart: false,
      sendText: async (ref, text) => {
        if (failTabs.has(ref.tabId)) throw new Error("pane gone");
        sent.push({ tabId: ref.tabId, text });
      },
    });
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  it("delivers to each agent with an outcome, and never says 'all' when one failed", async () => {
    const [a, b, c] = [await spawn("api"), await spawn("web"), await spawn("docs")];
    failTabs.add(b.tabId);
    const res = BroadcastResponseSchema.parse(await (await post("/api/agents/broadcasts", { nodeIds: [a.id, b.id, c.id], text: "Rebase on main before you push", clientRequestId: "broadcast-req-1" })).json());
    expect(res.broadcast.recipients.map((r) => [r.name, r.state])).toEqual([["api", "delivered"], ["web", "failed"], ["docs", "delivered"]]);
    expect(res.broadcast.counts).toEqual({ total: 3, delivered: 2, failed: 1, uncertain: 0, pending: 0 });
    expect(sent.map((s) => s.tabId)).toEqual([a.tabId, c.tabId]);
    expect(sent[0]!.text).toContain("Rebase on main before you push");

    failTabs.clear();
    const retry = BroadcastResponseSchema.parse(await (await post("/api/agents/broadcasts", { nodeIds: [a.id, b.id, c.id], text: "Rebase on main before you push", clientRequestId: "broadcast-req-1" })).json());
    expect(retry.broadcast.counts.delivered).toBe(3);
    expect(sent.map((s) => s.tabId)).toEqual([a.tabId, c.tabId, b.tabId]);
  });

  it("a recipient left 'sending' by a crash becomes uncertain and is resent only on Send again", async () => {
    const a = await spawn("api");
    const first = await services.broadcasts.send(OWNER, { nodeIds: [a.id], text: "Status?", clientRequestId: "broadcast-req-2" });
    await fixture.db.updateTable("agent_broadcast_recipients").set({ state: "sending" }).where("broadcast_id", "=", first.id).execute();
    const replay = await services.broadcasts.send(OWNER, { nodeIds: [a.id], text: "Status?", clientRequestId: "broadcast-req-2" });
    expect(replay.recipients[0]).toMatchObject({ state: "uncertain" });
    expect(sent).toHaveLength(1);
    const again = BroadcastResponseSchema.parse(await (await post(`/api/agents/broadcasts/${first.id}/send-again`, { nodeIds: [a.id] })).json());
    expect(again.broadcast.recipients[0]).toMatchObject({ state: "delivered" });
    expect(sent).toHaveLength(2);
  });

  it("refuses more than 20 agents, duplicates, empty text and unknown agents", async () => {
    const ids = Array.from({ length: 21 }, (_, i) => `main:w1:t${i}:1`);
    expect((await post("/api/agents/broadcasts", { nodeIds: ids, text: "x", clientRequestId: "broadcast-req-3" })).status).toBe(400);
    expect((await post("/api/agents/broadcasts", { nodeIds: ["main:w1:t1:1", "main:w1:t1:1"], text: "x", clientRequestId: "broadcast-req-4" })).status).toBe(400);
    expect((await post("/api/agents/broadcasts", { nodeIds: ["main:w1:t1:1"], text: "", clientRequestId: "broadcast-req-5" })).status).toBe(400);
    const res = BroadcastResponseSchema.parse(await (await post("/api/agents/broadcasts", { nodeIds: ["main:w1:missing:1"], text: "x", clientRequestId: "broadcast-req-6" })).json());
    expect(res.broadcast.recipients[0]).toMatchObject({ state: "failed", failure: "not_found" });
  });
});
