import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { registerAgentOperations } from "../../../packages/gateway/src/agents/operations.js";
import { clearOperationHandlers, createOperationHandlerLookup } from "../../../packages/gateway/src/public-api/operation-handlers.js";
import { createAgentsTestDb, OWNER } from "./support.js";

let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
let services: AgentOrchestrationServices;
const ref = { workspaceId: "w", tabId: "t" };
const read = vi.fn(async () => ({ screen: "running tests", history: "", lines: 1 }));
const call = (name: string, input: unknown) => {
  const operation = createOperationHandlerLookup({ isEnabled: async () => true })(name as never);
  expect(operation).toBeDefined();
  return operation!({ userId: OWNER, source: "jwt" }, input);
};
beforeEach(async () => {
  fixture = await createAgentsTestDb();
  services = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main", watchdogAutostart: false, readTerminal: read });
  registerAgentOperations({ services: async () => services, ownerIds: [OWNER] });
  await fixture.db.insertInto("agent_nodes").values({
    id: "worker", owner_id: OWNER, computer_id: "main", workspace_id: "w", tab_id: "t", incarnation: "worker-generation",
    name: "test worker", labels: JSON.stringify({ goal: "tests" }), harness: "pi", state: "live", created_by: "agent", depth: 1,
    placement: "tab", lifetime: "outlive", focus: false, pin_side: false, keep: true, revision: 1, agent_status: "working",
    created_at: new Date(), last_progress_at: new Date(),
  } as never).execute();
});
afterEach(async () => {
  clearOperationHandlers();
  await services.close();
  await fixture.close();
});

it("reads the stored incarnation and marks a working screen incomplete", async () => {
  expect(await call("agents.nodes.read", { nodeId: "worker", lines: 12 })).toMatchObject({
    ok: true, result: { screen: "running tests", incomplete: true },
  });
  expect(read).toHaveBeenCalledWith(ref, "worker-generation", 12);
});
it("observes a blocked node on the goal, or returns a reason when the deadline expires", async () => {
  expect(await call("agents.wait", { nodeId: "worker", until: "done", timeoutMs: 10 })).toMatchObject({ ok: true, result: { reason: "timeout" } });
  const waiting = call("agents.wait", { goal: "tests", until: "blocked", timeoutMs: 2000 });
  await services.nodes.track(OWNER, { ref, state: "live", agentStatus: "blocked" });
  expect(await waiting).toMatchObject({ ok: true, result: { reason: "blocked", nodeId: "worker" } });
  expect(services.stream.size()).toBe(0);
});
it("replays the committed status event and advances the stream cursor only through returned events", async () => {
  const start = await call("agents.events", { timeoutMs: 0 });
  expect(start).toMatchObject({ ok: true, result: { cursor: 0, events: [] } });
  await services.nodes.track(OWNER, { ref, state: "live", agentStatus: "done" });
  const page = await call("agents.events", { after: 0, timeoutMs: 0 });
  expect(page).toMatchObject({ ok: true, result: { events: [{ event: { type: "node.status", subjectId: "worker" } }] } });
  expect(services.stream.size()).toBe(0);
});

it("wakes a goal driver once on a result after its cursor even when the worker still reports working", async () => {
  const { appendAgentEvent } = await import("../../../packages/gateway/src/agents/events.js");
  await fixture.db.transaction().execute(async trx => {
    await appendAgentEvent(trx, { ownerId: OWNER, type: "result.published", subjectKind: "node", subjectId: "worker", revision: 1,
      payload: { goal: "tests", path: "agents/results/tests/test-1.md", state: "done", seq: 1 } });
  });
  const result = await call("agents.wait", { goal: "tests", after: 0, until: "any", timeoutMs: 0 });
  expect(result).toMatchObject({ ok: true, result: { reason: "result", nodeId: "worker", cursor: 1 } });
  expect(await call("agents.wait", { goal: "tests", after: 1, until: "any", timeoutMs: 0 })).toMatchObject({ result: { reason: "timeout", cursor: 1 } });
  expect(await call("agents.wait", { goal: "unrelated", after: 0, until: "any", timeoutMs: 0 })).toMatchObject({ result: { reason: "timeout", cursor: 1 } });
});

it("returns a missing-node reason through the wait verb", async () => {
  expect(await call("agents.wait", { nodeId: "missing", timeoutMs: 0 })).toMatchObject({ ok: true, result: { reason: "not_found" } });
});
