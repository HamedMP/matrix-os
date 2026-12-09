import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { createAgentsInboxRoutes } from "../../../packages/gateway/src/agents/routes/inbox.js";
import type { SpawnRunner } from "../../../packages/gateway/src/agents/spawn-service.js";
import { TerminalAgentVerbError } from "../../../packages/gateway/src/terminal-agent/verbs.js";
import { createAgentsTestDb, OWNER } from "./support.js";

// Fault detected (G2 review note, #4178): Nudge on a pane that is blocked or finished answered
// 503 "unavailable" (looks like WS-4 is down) instead of 409 (the person must act on the pane).
describe("inbox actions on a blocked pane", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let clock: number;

  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    clock = Date.parse("2026-12-08T04:00:00Z");
    let tab = 0;
    const runner: SpawnRunner = { async run(input) { tab += 1; const ref = { workspaceId: "w1", tabId: `t${tab}` }; input.onStarted?.({ ref, tab: { name: input.name } }); return { ref }; } };
    services = await createAgentOrchestrationServices({
      db: fixture.db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix", now: () => new Date(clock), watchdogAutostart: false,
      sendText: async () => { throw new TerminalAgentVerbError("blocked"); }, terminate: async () => undefined,
      interrupt: async () => { throw new TerminalAgentVerbError("finished"); },
    });
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  it("answers 409 conflict for Nudge and Interrupt, not 503", async () => {
    const node = (await services.spawn.spawn(OWNER, { name: "soak", harness: "claude", clientRequestId: "blocked-req-1", target: "tab", background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" })).node;
    await services.nodes.track(OWNER, { ref: { workspaceId: node.workspaceId, tabId: node.tabId }, state: "live", agentStatus: "working" });
    clock += 11 * 60_000;
    await services.watchdog.tick();
    const item = (await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items.find((entry) => entry.kind === "stalled")!;
    const hono = new Hono();
    hono.route("/api/agents", createAgentsInboxRoutes(createAgentsRouteContext({ enabled: true, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "jwt" }), ownerIds: [OWNER] })));
    const act = (type: string) => hono.request(`/api/agents/inbox/${item.id}/actions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type, baseRevision: item.revision }) });
    expect((await act("nudge")).status).toBe(409);
    expect((await act("interrupt")).status).toBe(409);
  });
});
