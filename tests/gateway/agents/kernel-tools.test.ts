import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentOrchestrationKernelTools } from "../../../packages/gateway/src/agents/kernel-tools.js";
import type { SpawnRunner } from "../../../packages/gateway/src/agents/spawn-service.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const runner: SpawnRunner = {
  async run(input) {
    const ref = { workspaceId: "w1", tabId: `t-${input.name}` };
    input.onStarted?.({ ref, tab: { incarnation: `ti_${"1".repeat(32)}`, name: input.name } });
    return { ref, firstMessage: { sent: true } };
  },
};

// Fault detected: kernel tools bypass the spawn/nodes services (no idempotency, depth,
// rate limits or audit), or agents_wait never returns / returns before agents finish.
describe("kernel agent tools over the gateway services", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    services = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix", watchdogAutostart: false });
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  it("spawns through the spawn service, lists children and shares notes", async () => {
    const tools = createAgentOrchestrationKernelTools(() => services);
    const parent = (await tools.spawn({ name: "lead", harness: "claude" })) as { node: { id: string } };
    const child = (await tools.spawn({ name: "api-tests", harness: "codex", parentNodeId: parent.node.id, clientRequestId: "kernel-req-1" })) as { node: { id: string; createdBy: string } };
    const again = (await tools.spawn({ name: "api-tests", harness: "codex", parentNodeId: parent.node.id, clientRequestId: "kernel-req-1" })) as { replayed: boolean };
    expect(again.replayed).toBe(true);
    expect(child.node.createdBy).toBe("user");
    expect(((await tools.children({ nodeId: parent.node.id, tree: false })) as Array<{ id: string }>).map((node) => node.id)).toEqual([child.node.id]);
    expect(((await tools.children({ tree: false })) as Array<{ name: string }>).map((node) => node.name).sort()).toEqual(["api-tests", "lead"]);
    await tools.notes({ nodeId: child.node.id, append: "schema is in api/v2" });
    expect(await tools.notes({ nodeId: parent.node.id })).toMatchObject({ notes: [{ author: "Matrix", text: "schema is in api/v2" }] });
  });

  it("agents_wait returns when every node ended or needs someone, else on the deadline", async () => {
    let clock = 0;
    const tools = createAgentOrchestrationKernelTools(() => services, { sleep: async (ms) => { clock += ms; }, now: () => clock });
    const a = (await tools.spawn({ name: "a", harness: "claude" })) as { node: { id: string; workspaceId: string; tabId: string } };
    const b = (await tools.spawn({ name: "b", harness: "claude" })) as { node: { id: string; workspaceId: string; tabId: string } };
    const timedOut = await tools.wait({ nodeIds: [a.node.id, b.node.id], timeoutMs: 5_000 }) as { timedOut: boolean; nodes: unknown[] };
    expect(timedOut.timedOut).toBe(true);
    expect(timedOut.nodes).toHaveLength(2);
    await services.nodes.track(OWNER, { ref: { workspaceId: a.node.workspaceId, tabId: a.node.tabId }, state: "finished", exitCode: 0 });
    await services.nodes.track(OWNER, { ref: { workspaceId: b.node.workspaceId, tabId: b.node.tabId }, state: "live", agentStatus: "blocked", statusMessage: "wants to push" });
    const done = await tools.wait({ nodeIds: [a.node.id, b.node.id], timeoutMs: 5_000 }) as { timedOut: boolean; nodes: Array<{ name: string; state: string; agentStatus: string | null; exitCode: number | null }> };
    expect(done.timedOut).toBe(false);
    expect(done.nodes).toEqual([
      expect.objectContaining({ name: "a", state: "finished", exitCode: 0 }),
      expect.objectContaining({ name: "b", state: "live", agentStatus: "blocked" }),
    ]);
  });

  it("agents_ask asks the person and returns the pick, or the open gate to wait on again", async () => {
    let clock = 0;
    const tools = createAgentOrchestrationKernelTools(() => services, { sleep: async (ms) => { clock += ms; }, now: () => clock });
    const open = await tools.ask({ question: "Ship now or after the freeze?", options: ["Now", "After the freeze"], waitMs: 0 }) as { decisionId: string; state: string; choice: number | null };
    expect(open).toMatchObject({ state: "open", choice: null });
    const items = (await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items;
    expect(items[0]).toMatchObject({ kind: "decision", target: { kind: "decision", decisionId: open.decisionId } });
    await services.decisions.choose(OWNER, open.decisionId, { optionIndex: 1, revision: 1, clientRequestId: "kernel-choose-1" });
    expect(await tools.ask({ decisionId: open.decisionId, waitMs: 1_000 })).toMatchObject({ decisionId: open.decisionId, state: "chosen", choice: 1, option: "After the freeze" });
  });

  it("fails with a code when WS-4 is not running", async () => {
    const tools = createAgentOrchestrationKernelTools(() => null);
    await expect(tools.children({ tree: false })).rejects.toMatchObject({ code: "unavailable" });
  });
});
