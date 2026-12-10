import { Hono } from "hono";
import type { AgentsServerFrame } from "@matrix-os/contracts/agents-orchestration";
import { expect, it, vi } from "vitest";
import { createAgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { createAgentsNodeRoutes } from "../../../packages/gateway/src/agents/routes/nodes.js";
import { createTerminalEventHub, type TerminalEventFrame } from "../../../packages/gateway/src/terminal-agent/events.js";
import { createAgentsTestDb, OWNER } from "./support.js";

it("publishes only the matching node's timed non-working report as a reply", async () => {
  const fixture = await createAgentsTestDb();
  const ref = { workspaceId: "workspace", tabId: "pane" };
  const workingAt = "2026-12-10T12:05:00.000Z";
  const repliedAt = "2026-12-10T12:06:00.000Z";
  let incarnation = "pane-original";
  const legacyFrames: TerminalEventFrame[] = [];
  let report: { status: "working" | "blocked" | "error"; reportedAt?: string } = { status: "working", reportedAt: workingAt };
  const hub = createTerminalEventHub({
    runtime: { async listWorkspaces() { return [{
      id: ref.workspaceId, scope: "main", tabs: [{
        id: ref.tabId, name: "soak", cwd: "projects/ws4", status: "running",
        accessScope: "owner", incarnation, updatedAt: workingAt,
      }],
    }] as never; } },
    status: { list: async () => new Map([[ref.workspaceId + ":" + ref.tabId, report]]) } as never,
    pollMs: 10_000,
  });
  hub.subscribe({ send: frame => legacyFrames.push(frame), close() {} });
  const services = await createAgentOrchestrationServices({
    db: fixture.db, ownerId: OWNER, computerId: "main", terminalEvents: hub,
    now: () => new Date("2026-12-10T12:08:00.000Z"), watchdogAutostart: false,
    runner: { async run(input) {
      input.onStarted?.({ ref, tab: { name: input.name, incarnation } });
      return { ref };
    } },
  });
  const app = new Hono();
  app.route("/api/agents", createAgentsNodeRoutes(createAgentsRouteContext({
    enabled: true, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "jwt" }), ownerIds: [OWNER],
  })));
  const list = async (include = true) => (await (await app.request("/api/agents/nodes", {
    headers: include ? { Accept: "application/json; matrix-agent-reply-at=1" } : {},
  })).json()).nodes;
  try {
    const { node } = await services.spawn.spawn(OWNER, {
      name: "soak", harness: "claude", clientRequestId: "node-reply", target: "tab", background: true,
      lifetime: "outlive", keep: true, pinSide: false,
    }, { kind: "user" });
    await hub.tick();
    await vi.waitFor(async () => expect(await list()).toContainEqual(expect.objectContaining({
      id: node.id, agentStatus: "working", lastReplyAt: null,
    })));

    report = { status: "blocked", reportedAt: repliedAt };
    await hub.tick();
    await vi.waitFor(async () => expect(await list()).toContainEqual(expect.objectContaining({
      id: node.id, agentStatus: "blocked", lastReplyAt: repliedAt,
    })));
    expect((await list(false))[0]).not.toHaveProperty("lastReplyAt");

    // The owner can replay the reply on the new stream. The older socket and persisted JSON retain their strict shape.
    const current: AgentsServerFrame[] = [];
    const legacy: AgentsServerFrame[] = [];
    await services.stream.subscribe(OWNER, 0, { includeLastReplyAt: true, send: frame => current.push(frame), close() {} });
    await services.stream.subscribe(OWNER, 0, { send: frame => legacy.push(frame), close() {} });
    const blockedEvent = (frames: AgentsServerFrame[]) => frames.find(frame =>
      frame.type === "event" && frame.event.type === "node.status"
      && (frame.event.payload as { node?: { agentStatus?: string } }).node?.agentStatus === "blocked",
    );
    expect(blockedEvent(current)).toHaveProperty("event.payload.node.lastReplyAt", repliedAt);
    expect(blockedEvent(legacy)).toHaveProperty("event.payload.node.agentStatus", "blocked");
    expect(blockedEvent(legacy)).not.toHaveProperty("event.payload.node.lastReplyAt");

    const laterReplyAt = "2026-12-10T12:07:00.000Z";
    report = { status: "blocked", reportedAt: laterReplyAt };
    await hub.tick();
    await vi.waitFor(async () => expect((await list())[0]).toMatchObject({ lastReplyAt: laterReplyAt }));
    expect(JSON.stringify(legacyFrames)).not.toContain("nodeReport");
    expect(legacyFrames.filter(frame => frame.type === "event" && frame.event.kind === "status")).toHaveLength(1);

    report = { status: "error" };
    await hub.tick();
    await vi.waitFor(async () => expect(await list()).toContainEqual(expect.objectContaining({
      id: node.id, agentStatus: "error", lastReplyAt: null,
    })));

    // A replacement may reuse the tab ID. Drain the actual source queue before reading the old node again.
    incarnation = "pane-replacement";
    report = { status: "blocked", reportedAt: laterReplyAt };
    await hub.tick();
    await services.close();
    expect((await list()).find((entry: { id: string }) => entry.id === node.id)).toMatchObject({
      agentStatus: "error", lastReplyAt: null,
    });
  } finally {
    await services.close();
    hub.shutdown();
    await fixture.close();
  }
});
