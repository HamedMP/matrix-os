import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DecisionResponseSchema } from "@matrix-os/contracts/agents-orchestration";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { createAgentsDecisionRoutes } from "../../../packages/gateway/src/agents/routes/decisions.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const CALLER = { sessionName: `matrix-w-${"5".repeat(32)}`, paneId: "7" };
const ASK = { question: "Ship the migration now or after the freeze?", options: ["Now", "After the freeze"], clientRequestId: "decision-req-1" };

// Fault detected (spec 2782 ORC-3): a pick reaching the agent twice or never, an agent
// deciding for the person, or a gate that waits forever.
describe("decision gates (ORC-3)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let clock: number;
  let human: boolean;
  const sent: Array<{ ref: { workspaceId: string; tabId: string }; text: string }> = [];
  function app() {
    const hono = new Hono();
    hono.route("/api/agents", createAgentsDecisionRoutes(createAgentsRouteContext({
      enabled: true, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "jwt" }), ownerIds: [OWNER],
      resolveCaller: async (caller) => (caller.paneId === CALLER.paneId ? { workspaceId: "w1", tabId: "asker" } : undefined),
      isHuman: () => human,
    })));
    return hono;
  }
  const post = (path: string, body: unknown) => app().request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    clock = Date.parse("2026-12-08T06:00:00Z");
    human = true;
    sent.length = 0;
    services = await createAgentOrchestrationServices({
      db: fixture.db, ownerId: OWNER, computerId: "main", now: () => new Date(clock), watchdogAutostart: false,
      sendText: async (ref, text) => { sent.push({ ref, text }); },
    });
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  it("an agent asks from its pane: one Activity item, idempotent, and the pick is typed back once", async () => {
    const first = DecisionResponseSchema.parse(await (await post("/api/agents/decisions", { ...ASK, caller: CALLER })).json()).decision;
    const again = DecisionResponseSchema.parse(await (await post("/api/agents/decisions", { ...ASK, caller: CALLER })).json()).decision;
    expect(again.id).toBe(first.id);
    expect(first).toMatchObject({ state: "open", choice: null, asker: { kind: "pane", workspaceId: "w1", tabId: "asker" }, expiresAt: "2026-12-09T06:00:00.000Z" });
    const items = (await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "decision", title: ASK.question, preview: "Now · After the freeze", target: { kind: "decision", decisionId: first.id } });

    human = false;
    expect((await post(`/api/agents/decisions/${first.id}/choose`, { optionIndex: 1, revision: 1, clientRequestId: "choose-req-1" })).status).toBe(403);
    human = true;
    const chosen = await post(`/api/agents/decisions/${first.id}/choose`, { optionIndex: 1, revision: 1, clientRequestId: "choose-req-1" });
    expect(DecisionResponseSchema.parse(await chosen.json()).decision).toMatchObject({ state: "chosen", choice: 1 });
    const replay = DecisionResponseSchema.parse(await (await post(`/api/agents/decisions/${first.id}/choose`, { optionIndex: 1, revision: 1, clientRequestId: "choose-req-1" })).json());
    expect(replay.replayed).toBe(true);
    expect((await post(`/api/agents/decisions/${first.id}/choose`, { optionIndex: 0, revision: 2, clientRequestId: "choose-req-2" })).status).toBe(409);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.ref).toEqual({ workspaceId: "w1", tabId: "asker" });
    expect(sent[0]!.text).toContain("After the freeze");
    expect((await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items).toHaveLength(0);
  });

  it("refuses bad input and unknown panes", async () => {
    expect((await post("/api/agents/decisions", { ...ASK, options: ["Only one"] })).status).toBe(400);
    expect((await post("/api/agents/decisions", { ...ASK, options: ["Same", "Same"] })).status).toBe(400);
    expect((await post("/api/agents/decisions", { ...ASK, question: "x".repeat(301) })).status).toBe(400);
    expect((await post("/api/agents/decisions", { ...ASK, caller: { ...CALLER, paneId: "9" } })).status).toBe(403);
    expect((await post("/api/agents/decisions/not-a-uuid/choose", { optionIndex: 0, revision: 1, clientRequestId: "choose-req-3" })).status).toBe(400);
  });

  it("waiting returns the pick, or the gate expires into an item after its timeout", async () => {
    const gate = await services.decisions.ask(OWNER, { ...ASK, clientRequestId: "decision-req-2", timeoutMinutes: 5 }, { kind: "owner" });
    const waiting = services.decisions.await(OWNER, gate.id, 30_000);
    await services.decisions.choose(OWNER, gate.id, { optionIndex: 0, revision: 1, clientRequestId: "choose-req-4" });
    expect(await waiting).toMatchObject({ state: "chosen", choice: 0 });

    const late = await services.decisions.ask(OWNER, { ...ASK, clientRequestId: "decision-req-3", timeoutMinutes: 5 }, { kind: "owner" });
    expect(await services.decisions.await(OWNER, late.id, 0)).toMatchObject({ state: "open" });
    clock += 6 * 60_000;
    expect(await services.decisions.sweep(OWNER)).toBe(1);
    expect(await services.decisions.get(OWNER, late.id)).toMatchObject({ state: "expired" });
    const items = (await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items;
    expect(items).toEqual([expect.objectContaining({ kind: "decision", preview: "Expired: nobody picked in time" })]);
    await expect(services.decisions.choose(OWNER, late.id, { optionIndex: 0, revision: 2, clientRequestId: "choose-req-5" })).rejects.toMatchObject({ code: "conflict" });
  });

  it("a failed delivery to the pane does not undo the pick", async () => {
    await services.close();
    services = await createAgentOrchestrationServices({
      db: fixture.db, ownerId: OWNER, computerId: "main", now: () => new Date(clock), watchdogAutostart: false,
      sendText: vi.fn(async () => { throw new Error("pane gone"); }),
    });
    const gate = await services.decisions.ask(OWNER, { ...ASK, clientRequestId: "decision-req-4" }, { kind: "pane", workspaceId: "w1", tabId: "gone" });
    expect(await services.decisions.choose(OWNER, gate.id, { optionIndex: 0, revision: 1, clientRequestId: "choose-req-6" })).toMatchObject({ decision: { state: "chosen" } });
  });
});
