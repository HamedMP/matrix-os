import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TerminalWaitCycleError } from "../../../packages/gateway/src/terminal-agent/agents.js";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createWaitObserver } from "../../../packages/gateway/src/agents/wait-observer.js";
import type { SpawnRunner } from "../../../packages/gateway/src/agents/spawn-service.js";
import { createAgentsTestDb, OWNER } from "./support.js";

describe("child waits as wait-graph edges (LIV-3)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    let tab = 0;
    const runner: SpawnRunner = { async run(input) { tab += 1; const ref = { workspaceId: "w1", tabId: `n${tab}` }; input.onStarted?.({ ref, tab: { name: input.name } }); return { ref }; } };
    services = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix", watchdogAutostart: false });
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  const spawn = async (name: string, parentNodeId?: string) => (await services.spawn.spawn(OWNER, {
    name, harness: "claude", clientRequestId: `obs-${name}-xxxx`, target: "tab", background: true, lifetime: "outlive", keep: true, pinSide: false,
    ...(parentNodeId ? { parentNodeId } : {}),
  }, { kind: "user" })).node;

  it("holds parent→child edges while the wait runs and releases them after", async () => {
    const lead = await spawn("lead");
    const child = await spawn("docs", lead.id);
    const observe = createWaitObserver({ ownerId: OWNER, spawn: services.spawn, waitGraph: services.waitGraph });
    const release = await observe({ workspaceId: lead.workspaceId, tabId: lead.tabId }, [{ workspaceId: child.workspaceId, tabId: child.tabId }]);
    expect((await services.waitGraph.get(OWNER)).edges.map((edge) => [edge.waiter.name, edge.target.name, edge.reason])).toEqual([["lead", "docs", "wait_children"]]);
    await release();
    expect((await services.waitGraph.get(OWNER)).edges).toHaveLength(0);
  });

  it("refuses a child wait that would close a cycle, naming it, and leaves no partial edges", async () => {
    const lead = await spawn("lead");
    const a = await spawn("a", lead.id);
    const b = await spawn("b", lead.id);
    // b already waits (explicitly) on the lead: lead waiting on b would close the loop.
    await services.waitGraph.register(OWNER, { waiter: { kind: "node", id: b.id, name: "b" }, target: { kind: "node", id: lead.id, name: "lead" }, reason: "wait" });
    const observe = createWaitObserver({ ownerId: OWNER, spawn: services.spawn, waitGraph: services.waitGraph });
    const refused = observe({ workspaceId: lead.workspaceId, tabId: lead.tabId }, [{ workspaceId: a.workspaceId, tabId: a.tabId }, { workspaceId: b.workspaceId, tabId: b.tabId }]);
    await expect(refused).rejects.toBeInstanceOf(TerminalWaitCycleError);
    await expect(refused).rejects.toMatchObject({ cycle: ["lead", "b", "lead"] });
    expect((await services.waitGraph.get(OWNER)).edges.map((edge) => edge.waiter.name)).toEqual(["b"]);
  });
});
