import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { createAgentsSessionRoutes } from "../../../packages/gateway/src/agents/routes/sessions.js";
import type { SpawnRunner, TabRef } from "../../../packages/gateway/src/agents/spawn-service.js";
import { createAgentsTestDb, OWNER } from "./support.js";

describe("agent sessions (A5, SES-1/2)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let clock: number;
  let human: boolean;
  const stopped: Array<TabRef & { incarnation?: string }> = [];

  function app() {
    const hono = new Hono();
    hono.route("/api/agents", createAgentsSessionRoutes(createAgentsRouteContext({
      enabled: true, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "jwt" }), ownerIds: [OWNER], isHuman: () => human,
    })));
    return hono;
  }
  const post = (path: string, body: unknown = {}) => app().request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const path = (id: string, verb = "") => `/api/agents/sessions/${encodeURIComponent(id)}${verb}`;
  const spawn = async (name: string) => (await services.spawn.spawn(OWNER, { name, harness: "claude", clientRequestId: `sess-${name}-xxxx`, target: "tab", background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" })).node;

  beforeEach(async () => {
    stopped.length = 0;
    human = true;
    fixture = await createAgentsTestDb();
    clock = Date.parse("2026-12-08T05:00:00Z");
    let tab = 0;
    const runner: SpawnRunner = { async run(input) { tab += 1; const ref = { workspaceId: "w1", tabId: `s${tab}` }; input.onStarted?.({ ref, tab: { name: input.name, incarnation: "verified-1" } }); return { ref }; } };
    services = await createAgentOrchestrationServices({
      db: fixture.db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix", now: () => new Date(clock), watchdogAutostart: false,
      sendText: async () => undefined, terminate: async (ref, incarnation) => { stopped.push({ ...ref, incarnation }); },
    });
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  it("renames and pins with revision checks", async () => {
    const node = await spawn("ux-pass");
    const renamed = (await (await post(path(node.id, "/rename"), { name: "ux pass v2", baseRevision: node.revision })).json()).node;
    expect(renamed.name).toBe("ux pass v2");
    expect((await post(path(node.id, "/rename"), { name: "stale", baseRevision: node.revision })).status).toBe(409);
    expect((await post(path(node.id, "/pin"), { pinned: true, baseRevision: renamed.revision })).status).toBe(200);
  });

  it("asks before archiving a running agent, then stops and archives it; archived leaves Running and pages in Archived", async () => {
    const node = await spawn("soak");
    const ask = await post(path(node.id, "/archive"), {});
    expect(ask.status).toBe(409);
    expect(await ask.json()).toEqual({ error: "conflict", needsConfirm: "stop" });
    expect(stopped).toHaveLength(0);
    expect((await post(path(node.id, "/archive"), { confirmStop: true })).status).toBe(200);
    expect(stopped[0]?.incarnation).toBe("verified-1");
    expect(stopped).toEqual([{ workspaceId: node.workspaceId, tabId: node.tabId, incarnation: "verified-1" }]);
    expect((await services.nodes.list(OWNER)).map((entry) => entry.id)).not.toContain(node.id);
    const archived = await (await app().request("/api/agents/sessions/archived")).json();
    expect(archived.nodes.map((entry: { id: string }) => entry.id)).toEqual([node.id]);
    expect((await post(path(node.id, "/restore"))).status).toBe(200);
    expect((await services.nodes.list(OWNER)).map((entry) => entry.id)).toContain(node.id);
  });

  it("soft-deletes a finished session, restores it inside the undo window, and a repeat delete does not refresh the tombstone", async () => {
    const node = await spawn("done-one");
    await services.nodes.track(OWNER, { ref: { workspaceId: node.workspaceId, tabId: node.tabId }, state: "finished", exitCode: 0 });
    expect((await app().request(path(node.id), { method: "DELETE" })).status).toBe(200);
    const first = await fixture.db.selectFrom("agent_nodes").select("deleted_at").where("id", "=", node.id).executeTakeFirstOrThrow();
    clock += 1_000;
    expect((await app().request(path(node.id), { method: "DELETE" })).status).toBe(200);
    const second = await fixture.db.selectFrom("agent_nodes").select("deleted_at").where("id", "=", node.id).executeTakeFirstOrThrow();
    expect(second.deleted_at).toEqual(first.deleted_at);
    expect((await services.nodes.list(OWNER)).map((entry) => entry.id)).not.toContain(node.id);
    expect((await post(path(node.id, "/restore"))).status).toBe(200);
    await app().request(path(node.id), { method: "DELETE" });
    clock += 61_000;
    expect((await post(path(node.id, "/restore"))).status).toBe(409);
    expect(await services.sessions.sweep(OWNER)).toBe(1);
    expect((await post(path(node.id, "/restore"))).status).toBe(404);
  });

  it("refuses non-human callers and deleting a running agent without stopping it", async () => {
    const node = await spawn("guarded");
    expect((await app().request(path(node.id), { method: "DELETE" })).status).toBe(409);
    human = false;
    expect((await post(path(node.id, "/pin"), { pinned: true, baseRevision: node.revision })).status).toBe(403);
  });
});
