import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import type { SpawnRunner } from "../../../packages/gateway/src/agents/spawn-service.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const DIGEST = "a".repeat(64);
const TAB = { workspaceId: "w1", tabId: "ta", title: "fix-ci" };
const runner: SpawnRunner = {
  async run(input) {
    const ref = { workspaceId: "w1", tabId: `t-${input.name}` };
    input.onStarted?.({ ref, tab: { incarnation: `ti_${"1".repeat(32)}`, name: input.name } });
    return { ref, firstMessage: { sent: true } };
  },
};
const party = (id: string) => ({ kind: "node" as const, id: `main:w1:${id}:1`, name: id });

// Fault detected: spec 2782 product events missing, carrying prompt/command/path text,
// or an analytics failure breaking the operation it describes.
describe("agents product events (spec 2782)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let events: Array<[string, Record<string, unknown>]>;
  let fail = false;
  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    events = [];
    fail = false;
    services = await createAgentOrchestrationServices({
      db: fixture.db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix", watchdogAutostart: false,
      analytics: (event, properties) => {
        if (fail) throw new Error("posthog down");
        events.push([event, properties]);
      },
    });
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  it("spawned, approval decided and wait cycle, with no task, command or path text", async () => {
    await services.spawn.spawn(OWNER, { target: "tab", name: "ux-pass", harness: "claude", task: "secret task text", cwd: "projects/app", clientRequestId: "req-analytics-1", background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" });
    await services.spawn.spawn(OWNER, { target: "tab", name: "ux-pass", harness: "claude", task: "secret task text", clientRequestId: "req-analytics-1", background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" });
    const approval = await services.approvals.register(OWNER, TAB, { caller: { sessionName: `matrix-w-${"1".repeat(32)}`, paneId: "1" }, harness: "claude", requestId: "req-1", sessionGeneration: "gen-1", actionSummary: "Bash: git push --force", actionDigest: DIGEST });
    const decided = await services.approvals.decide(OWNER, approval.id, { decision: "allow_once", actionDigest: DIGEST, sessionGeneration: "gen-1", revision: 1, clientRequestId: "client-req-1", device: "mac" }, { kind: "human", via: "studio", device: "mac" });
    await services.approvals.applied(OWNER, approval.id, { ...TAB, requestId: "req-1" }, decided.approval.revision);
    await services.waitGraph.register(OWNER, { waiter: party("a"), target: party("b"), reason: "wait" });
    await expect(services.waitGraph.register(OWNER, { waiter: party("b"), target: party("a"), reason: "wait" })).rejects.toMatchObject({ code: "wait_cycle" });

    expect(events).toEqual([
      ["agents_spawned", { target: "tab", initiator: "user", cross_computer: false }],
      ["agents_approval_decided", { harness: "claude", outcome: "applied" }],
      ["agents_wait_cycle", { length: 2 }],
    ]);
    expect(JSON.stringify(events)).not.toMatch(/secret|git push|projects\/app|ux-pass/);
  });

  it("an analytics failure never fails the operation", async () => {
    fail = true;
    const spawned = await services.spawn.spawn(OWNER, { target: "tab", name: "x", harness: "claude", clientRequestId: "req-analytics-2", background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" });
    expect(spawned.replayed).toBe(false);
  });
});
