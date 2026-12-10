import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NotesResponseSchema, NodesListResponseSchema } from "@matrix-os/contracts/agents-orchestration";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { createAgentsNodeRoutes } from "../../../packages/gateway/src/agents/routes/nodes.js";
import { createAgentsSpawnRoutes } from "../../../packages/gateway/src/agents/routes/spawn.js";
import type { SpawnRunner, TabRef } from "../../../packages/gateway/src/agents/spawn-service.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const PARENT_CALLER = { sessionName: `matrix-w-${"6".repeat(32)}`, paneId: "1" };

describe("nodes: child status, send, label send, stop, notes (A4)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  const sent: Array<{ ref: TabRef; text: string }> = [];
  const stopped: TabRef[] = [];
  let failTab: string | null = null;

  function app() {
    const hono = new Hono();
    const context = createAgentsRouteContext({
      enabled: true, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "jwt" }), ownerIds: [OWNER],
      resolveCaller: async (caller) => (caller.paneId === "1" ? { workspaceId: "w0", tabId: "lead" } : undefined),
    });
    hono.route("/api/agents", createAgentsSpawnRoutes(context));
    hono.route("/api/agents", createAgentsNodeRoutes(context));
    return hono;
  }
  const post = (path: string, body: unknown) => app().request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const spawnChild = async (name: string, labels: Record<string, string> = {}) =>
    (await (await post("/api/agents/spawn", { name, harness: "codex", labels, caller: PARENT_CALLER, clientRequestId: `spawn-${name}-xxxx` })).json()).node;

  beforeEach(async () => {
    sent.length = 0;
    stopped.length = 0;
    failTab = null;
    fixture = await createAgentsTestDb();
    let tab = 0;
    const runner: SpawnRunner = {
      async run(input) {
        tab += 1;
        const ref = { workspaceId: "w1", tabId: `c${tab}` };
        input.onStarted?.({ ref, tab: { name: input.name } });
        return { ref };
      },
    };
    services = await createAgentOrchestrationServices({
      db: fixture.db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix",
      sendText: async (ref, text) => {
        if (ref.tabId === failTab) throw Object.assign(new Error("blocked"), { code: "blocked" });
        sent.push({ ref, text });
      },
      terminate: async (ref) => { stopped.push(ref); },
    });
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  it("keeps child status fresh from terminal facts and emits node.status / node.finished once per change", async () => {
    const child = await spawnChild("docs-sync");
    const events: string[] = [];
    await services.stream.subscribe(OWNER, null, { send: (frame) => { if (frame.type === "event") events.push(frame.event.type); }, close() {} });
    await services.nodes.track(OWNER, { ref: { workspaceId: child.workspaceId, tabId: child.tabId }, state: "live", agentStatus: "blocked", statusMessage: "wants to push" });
    await services.nodes.track(OWNER, { ref: { workspaceId: child.workspaceId, tabId: child.tabId }, state: "live", agentStatus: "blocked", statusMessage: "wants to push" });
    await services.nodes.track(OWNER, { ref: { workspaceId: child.workspaceId, tabId: child.tabId }, state: "finished", exitCode: 0 });
    await services.stream.settled(OWNER);
    expect(events).toEqual(["node.status", "node.finished"]);
    const list = NodesListResponseSchema.parse(await (await app().request("/api/agents/nodes")).json());
    expect(list.nodes.find((node) => node.id === child.id)).toMatchObject({ state: "finished", exitCode: 0 });
  });

  it("sends to a child with the sender envelope: an agent as itself, a person as 'you'", async () => {
    const child = await spawnChild("lint");
    expect((await post(`/api/agents/nodes/${encodeURIComponent(child.id)}/send`, { text: "use the new config", caller: PARENT_CALLER })).status).toBe(200);
    expect((await post(`/api/agents/nodes/${encodeURIComponent(child.id)}/send`, { text: "also run tests" })).status).toBe(200);
    expect(sent.map((entry) => entry.text)).toEqual([
      '<matrix from="lead Terminal">use the new config</matrix>',
      '<matrix from="you you">also run tests</matrix>',
    ]);
  });

  it("label send reaches only matching children with an outcome each, never claiming delivery that failed", async () => {
    const a = await spawnChild("ux-a", { team: "ux" });
    const b = await spawnChild("ux-b", { team: "ux" });
    await spawnChild("db", { team: "db" });
    failTab = b.tabId;
    const result = await (await post("/api/agents/children/send", { caller: PARENT_CALLER, labels: { team: "ux" }, text: "rebase on main" })).json();
    expect(result.outcomes).toEqual([
      { nodeId: a.id, name: "ux-a", outcome: "delivered" },
      { nodeId: b.id, name: "ux-b", outcome: "blocked" },
    ]);
  });

  it("stops a live child and ignores one that already ended", async () => {
    const child = await spawnChild("soak");
    expect((await post(`/api/agents/nodes/${encodeURIComponent(child.id)}/stop`, {})).status).toBe(200);
    expect(stopped).toEqual([{ workspaceId: child.workspaceId, tabId: child.tabId }]);
    await services.nodes.track(OWNER, { ref: { workspaceId: child.workspaceId, tabId: child.tabId }, state: "finished", exitCode: 1 });
    await post(`/api/agents/nodes/${encodeURIComponent(child.id)}/stop`, {});
    expect(stopped).toHaveLength(1);
  });

  it("shares append-only notes across the tree, capped at 500 with an 'N older notes' marker, 2 KiB each", async () => {
    const child = await spawnChild("writer");
    const sibling = await spawnChild("reader");
    expect((await post(`/api/agents/nodes/${encodeURIComponent(child.id)}/notes`, { text: "x".repeat(2_100) })).status).toBe(400);
    for (let index = 0; index < 503; index += 1) {
      await services.nodes.appendNote(OWNER, child.id, "writer", `note ${index}`);
    }
    const seen = NotesResponseSchema.parse(await (await app().request(`/api/agents/nodes/${encodeURIComponent(sibling.id)}/notes`)).json());
    expect(seen.notes).toHaveLength(500);
    expect(seen.olderEvicted).toBe(3);
    expect(seen.notes[0]!.text).toBe("note 3");
    expect(seen.notes.at(-1)!.text).toBe("note 502");
  }, 60_000);
});
