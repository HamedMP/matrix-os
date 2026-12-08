import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createSessionControl } from "../../../packages/gateway/src/agents/session-control.js";
import type { SpawnRunner } from "../../../packages/gateway/src/agents/spawn-service.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const runner: SpawnRunner = {
  async run(input) {
    const ref = { workspaceId: "w1", tabId: `t-${input.name}` };
    input.onStarted?.({ ref, tab: { incarnation: `ti_${"1".repeat(32)}`, name: input.name } });
    return { ref, firstMessage: { sent: true } };
  },
};

// Fault detected (D20 'agents.sessionControl' for WS-15 5.6b Wait): a paused agent never
// resumes at the reset, resumes twice, or an ended session reports that it continued.
describe("agents.sessionControl.continueSession", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let sent: Array<{ tabId: string; text: string }>;
  let clock: number;
  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    sent = [];
    clock = Date.parse("2026-12-08T07:00:00Z");
    services = await createAgentOrchestrationServices({
      db: fixture.db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix", watchdogAutostart: false,
      sendText: async (ref, text) => { sent.push({ tabId: ref.tabId, text }); },
    });
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  async function spawn(name: string) {
    return (await services.spawn.spawn(OWNER, { target: "tab", name, harness: "claude", clientRequestId: `req-${name}-0001`, background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" })).node;
  }

  it("types one continue note into a live agent, by node id or terminal ref, once per reason", async () => {
    const node = await spawn("fix-ci");
    const control = createSessionControl({ services: async () => services, now: () => clock });
    expect(await control.continueSession(node.id, "account_reset")).toBe(true);
    expect(await control.continueSession(`terminal:${node.workspaceId}:${node.tabId}`, "account_reset")).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.tabId).toBe(node.tabId);
    expect(sent[0]!.text).toMatch(/limit has reset/i);
    expect(await control.continueSession(node.id, "credit")).toBe(true);
    expect(sent).toHaveLength(2);
    clock += 11 * 60_000;
    expect(await control.continueSession(node.id, "account_reset")).toBe(true);
    expect(sent).toHaveLength(3);
  });

  it("answers false for an ended, unknown or malformed session, and when WS-4 is off", async () => {
    const node = await spawn("done-agent");
    await services.nodes.track(OWNER, { ref: { workspaceId: node.workspaceId, tabId: node.tabId }, state: "finished", exitCode: 0 });
    const control = createSessionControl({ services: async () => services });
    expect(await control.continueSession(node.id, "handoff")).toBe(false);
    expect(await control.continueSession("main:w1:nope:1", "handoff")).toBe(false);
    expect(await control.continueSession("terminal:w1", "handoff")).toBe(false);
    expect(await control.continueSession(node.id, "nonsense" as never)).toBe(false);
    expect(await createSessionControl({ services: async () => null }).continueSession(node.id, "handoff")).toBe(false);
    expect(sent).toHaveLength(0);
  });
});
