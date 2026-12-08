import { Hono } from "hono";
import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HandoffResponseSchema } from "@matrix-os/contracts/agents-orchestration";
import { createHandoffsService } from "../../../packages/gateway/src/agents/handoffs-service.js";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { createAgentsHandoffRoutes } from "../../../packages/gateway/src/agents/routes/handoffs.js";
import type { SpawnRunner } from "../../../packages/gateway/src/agents/spawn-service.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const runner: SpawnRunner = {
  async run(input) {
    const ref = { workspaceId: "w1", tabId: `t-${input.name}` };
    input.onStarted?.({ ref, tab: { incarnation: `ti_${"1".repeat(32)}`, name: input.name } });
    return { ref, firstMessage: { sent: true } };
  },
};

// Fault detected (spec 2782 ORC-2): a handoff that never reaches the receiver, leaves no
// record, or lets a pane hand off as another agent.
describe("handoffs (ORC-2)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let waitForDelivery: Promise<void> | undefined;
  let deliveryStarted: (() => void) | undefined;
  let sent: Array<{ tabId: string; text: string }>;
  function app() {
    const hono = new Hono();
    hono.route("/api/agents", createAgentsHandoffRoutes(createAgentsRouteContext({
      enabled: true, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "jwt" }), ownerIds: [OWNER],
      resolveCaller: async (caller) => (caller.paneId === "1" ? { workspaceId: "w1", tabId: "t-fix-ci" } : caller.paneId === "9" ? { workspaceId: "w1", tabId: "t-nobody" } : undefined),
    })));
    return hono;
  }
  const post = (body: unknown) => app().request("/api/agents/handoffs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const caller = (paneId: string) => ({ sessionName: `matrix-w-${"5".repeat(32)}`, paneId });
  async function spawn(name: string) {
    return (await services.spawn.spawn(OWNER, { target: "tab", name, harness: "claude", clientRequestId: `req-${name}-0001`, background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" })).node;
  }
  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    sent = [];
    waitForDelivery = undefined;
    deliveryStarted = undefined;
    services = await createAgentOrchestrationServices({
      db: fixture.db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix", watchdogAutostart: false,
      sendText: async (ref, text) => {
        sent.push({ tabId: ref.tabId, text });
        deliveryStarted?.();
        await waitForDelivery;
      },
    });
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  it("types the note into the receiver, records it, and shows a card naming both", async () => {
    const from = await spawn("fix-ci");
    const to = await spawn("ux-pass");
    const res = HandoffResponseSchema.parse(await (await post({ caller: caller("1"), toNodeId: to.id, note: "Tests pass; please do the UI polish", clientRequestId: "handoff-req-1" })).json());
    expect(res.handoff).toMatchObject({ from: { nodeId: from.id, name: "fix-ci", computerId: "main" }, to: { nodeId: to.id, name: "ux-pass", computerId: "main" }, delivered: true });
    const again = HandoffResponseSchema.parse(await (await post({ caller: caller("1"), toNodeId: to.id, note: "Tests pass; please do the UI polish", clientRequestId: "handoff-req-1" })).json());
    expect(again.handoff.id).toBe(res.handoff.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ tabId: to.tabId });
    expect(sent[0]!.text).toContain("Tests pass; please do the UI polish");
    const items = (await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items;
    expect(items[0]).toMatchObject({ kind: "info", title: "fix-ci handed off to ux-pass", target: { kind: "node", nodeId: to.id } });
  });

  it("delivers once when a retry arrives before the first handoff send completes", async () => {
    await spawn("fix-ci");
    const to = await spawn("ux-pass");
    const delivery = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    waitForDelivery = delivery.promise;
    deliveryStarted = started.resolve;
    const request = { toNodeId: to.id, note: "Continue the review", clientRequestId: "overlap-handoff" };
    const from = { workspaceId: "w1", tabId: "t-fix-ci" };
    const first = services.handoffs.handoff(OWNER, from, request);
    await started.promise;
    // Keep the first transport call open. A duplicate transport call releases both for the red case.
    deliveryStarted = delivery.resolve;
    try {
      const retry = await services.handoffs.handoff(OWNER, from, request);
      expect(sent).toHaveLength(1);
      expect(retry.delivered).toBeNull();
      delivery.resolve();
      const completed = await first;
      expect(completed).toMatchObject({ id: retry.id, delivered: true });
      await expect(services.handoffs.handoff(OWNER, from, request)).resolves.toEqual(completed);
    } finally {
      delivery.resolve();
      await first;
    }
  });

  it("recovers a failed handoff acknowledgement without sending the note twice", async () => {
    await spawn("fix-ci");
    const to = await spawn("ux-pass");
    const request = { toNodeId: to.id, note: "The earlier tests passed", clientRequestId: "ack-handoff" };
    const from = { workspaceId: "w1", tabId: "t-fix-ci" };
    vi.spyOn(services.inbox, "upsertIn").mockRejectedValueOnce(new Error("receipt write failed"));
    await expect(services.handoffs.handoff(OWNER, from, request)).rejects.toThrow("receipt write failed");
    expect(sent).toHaveLength(1);
    expect((await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items).toHaveLength(0);

    const outcomes = await Promise.all([
      services.handoffs.handoff(OWNER, from, { ...request, note: "Retry text" }),
      services.handoffs.handoff(OWNER, from, request),
    ]);
    expect(outcomes[0]).toMatchObject({ delivered: true });
    expect(outcomes[1]).toEqual(outcomes[0]);
    expect(sent).toHaveLength(1);
    const items = (await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items;
    expect(items).toMatchObject([{ source: "handoff", preview: request.note }]);
    const events = await fixture.db.selectFrom("agent_events").select("seq").where("type", "=", "handoff").execute();
    expect(events).toHaveLength(1);
  });

  it("recovers the accepted delivery when the terminal receipt writes failed", async () => {
    await spawn("fix-ci");
    const to = await spawn("ux-pass");
    const request = { toNodeId: to.id, note: "Continue with the verified results", clientRequestId: "failed-delivery-receipt" };
    const from = { workspaceId: "w1", tabId: "t-fix-ci" };
    await sql`CREATE FUNCTION refuse_handoff_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'delivery receipt write failed'; END $$`.execute(fixture.db);
    await sql`CREATE TRIGGER refuse_handoff_delivery BEFORE UPDATE OF delivered ON agent_handoffs
      FOR EACH ROW EXECUTE FUNCTION refuse_handoff_delivery()`.execute(fixture.db);
    await expect(services.handoffs.handoff(OWNER, from, request)).rejects.toThrow("delivery receipt write failed");
    expect(sent).toHaveLength(1);
    const pending = await fixture.db.selectFrom("agent_handoffs").select(["id", "delivered"]).executeTakeFirstOrThrow();
    expect(pending.delivered).toBeNull();
    expect((await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items).toHaveLength(0);

    await sql`DROP TRIGGER refuse_handoff_delivery ON agent_handoffs`.execute(fixture.db);
    const coldService = createHandoffsService({
      db: fixture.db, inbox: services.inbox, nodes: services.nodes, spawn: services.spawn, computerId: "main",
    });
    // A new service only has the durable claim. It cannot infer an outcome or send again.
    await expect(coldService.handoff(OWNER, from, request)).resolves.toMatchObject(pending);
    expect(sent).toHaveLength(1);

    const outcomes = await Promise.all([
      services.handoffs.handoff(OWNER, from, { ...request, note: "Retry text" }),
      services.handoffs.handoff(OWNER, from, request),
    ]);
    expect(outcomes[0]).toMatchObject({ id: pending.id, delivered: true });
    expect(outcomes[1]).toEqual(outcomes[0]);
    await expect(coldService.handoff(OWNER, from, request)).resolves.toEqual(outcomes[0]);
    expect(sent).toHaveLength(1);
    const items = (await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items;
    expect(items).toMatchObject([{ source: "handoff", sourceRef: pending.id, preview: request.note }]);
    const events = await fixture.db.selectFrom("agent_events").select("seq").where("type", "=", "handoff").execute();
    expect(events).toHaveLength(1);
  });

  it("refuses a pane that is not an agent, a handoff to itself, and unknown receivers", async () => {
    const from = await spawn("fix-ci");
    expect((await post({ caller: caller("9"), toNodeId: from.id, note: "x", clientRequestId: "handoff-req-2" })).status).toBe(403);
    expect((await post({ caller: caller("2"), toNodeId: from.id, note: "x", clientRequestId: "handoff-req-3" })).status).toBe(403);
    expect((await post({ caller: caller("1"), toNodeId: from.id, note: "x", clientRequestId: "handoff-req-4" })).status).toBe(400);
    expect((await post({ caller: caller("1"), toNodeId: "main:w1:nope:1", note: "x", clientRequestId: "handoff-req-5" })).status).toBe(404);
    expect((await post({ caller: caller("1"), toNodeId: from.id, note: "", clientRequestId: "handoff-req-6" })).status).toBe(400);
  });
});
