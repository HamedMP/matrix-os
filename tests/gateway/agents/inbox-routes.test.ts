import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InboxListResponseSchema } from "@matrix-os/contracts/agents-orchestration";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { createAgentsInboxRoutes } from "../../../packages/gateway/src/agents/routes/inbox.js";
import { readAgentsFlags } from "../../../packages/gateway/src/agents/flags.js";
import { createAgentsTestDb, OWNER, terminalItem } from "./support.js";
import { maybeInputSourceRef } from "../../../packages/gateway/src/agents/maybe-input.js";

describe("agents inbox routes", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let caller: string;

  function appWith(options: { enabled?: boolean; services?: AgentOrchestrationServices | null; owners?: string[] } = {}) {
    const app = new Hono();
    app.route("/api/agents", createAgentsInboxRoutes(createAgentsRouteContext({
      enabled: options.enabled ?? true,
      services: async () => (options.services === undefined ? services : options.services),
      getPrincipal: () => ({ userId: caller, source: "jwt" }),
      ownerIds: options.owners ?? [OWNER],
    })));
    return app;
  }
  const post = (app: Hono, path: string, body: unknown) => app.request(path, {
    method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body),
  });

  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    services = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main" });
    caller = OWNER;
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  it("lists, counts and acts for the owner, with responses the client schema accepts", async () => {
    const item = (await services.inbox.upsert(OWNER, terminalItem("w1:a")))!;
    const app = appWith();
    const list = await app.request("/api/agents/inbox?filter=agents&limit=10");
    expect(list.status).toBe(200);
    const parsed = InboxListResponseSchema.parse(await list.json());
    expect(parsed.items.map((row) => row.id)).toEqual([item.id]);
    expect((await (await app.request("/api/agents/inbox/counts")).json()).needsYou).toBe(1);
    const act = await post(app, `/api/agents/inbox/${item.id}/actions`, { type: "dismiss", baseRevision: 1 });
    expect(act.status).toBe(200);
    const stale = await post(app, `/api/agents/inbox/${item.id}/actions`, { type: "dismiss", baseRevision: 1 });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: "stale_revision" });
    const read = await post(app, "/api/agents/inbox/read", { upToSeq: 100, device: "mac" });
    expect(read.status).toBe(200);
  });

  it("validates query, path and body at the boundary with generic codes", async () => {
    const app = appWith();
    for (const path of ["/api/agents/inbox?limit=0", "/api/agents/inbox?limit=101", "/api/agents/inbox?filter=everything", "/api/agents/inbox?cursor=%24%24", "/api/agents/inbox?extra=1"]) {
      const response = await app.request(path);
      expect(response.status, path).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_request" });
    }
    expect((await post(app, "/api/agents/inbox/not-a-uuid/actions", { type: "dismiss", baseRevision: 1 })).status).toBe(400);
    expect((await post(app, "/api/agents/inbox/00000000-0000-4000-8000-000000000000/actions", { type: "explode", baseRevision: 1 })).status).toBe(400);
    expect((await post(app, "/api/agents/inbox/00000000-0000-4000-8000-000000000000/actions", "{nope")).status).toBe(400);
    expect((await post(app, "/api/agents/inbox/read", { device: "mac" })).status).toBe(400);
    expect((await post(app, "/api/agents/inbox/00000000-0000-4000-8000-000000000000/actions", { type: "dismiss", baseRevision: 1 })).status).toBe(404);
  });

  it("accepts Not blocked for the observed revision and never sends input for a guess", async () => {
    const app = appWith();
    const item = (await services.inbox.upsert(OWNER, { source: "watchdog", sourceRef: maybeInputSourceRef("node-1"),
      kind: "agents.maybe_input", target: { kind: "node", nodeId: "node-1" }, title: "Maybe waiting" }))!;
    const path = `/api/agents/inbox/${item.id}/actions`;
    for (const type of ["nudge", "interrupt"]) expect((await post(app, path, { type, baseRevision: 1 })).status).toBe(400);
    const response = await post(app, path, { type: "not_blocked", baseRevision: 1 });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ item: { state: "dismissed", revision: 2 } });
  });

  it("rejects bodies over 16 KiB with 413", async () => {
    const response = await post(appWith(), "/api/agents/inbox/read", { device: "x".repeat(20 * 1024), upToSeq: 1 });
    expect(response.status).toBe(413);
  });

  it("answers 503 unavailable when the flag is off, 503 unavailable without a database, 404 for anyone else", async () => {
    expect(await (await appWith({ enabled: false }).request("/api/agents/inbox")).json()).toEqual({ error: "unavailable" });
    expect((await appWith({ enabled: false }).request("/api/agents/inbox")).status).toBe(503);
    const missing = await appWith({ services: null }).request("/api/agents/inbox/counts");
    expect(missing.status).toBe(503);
    expect(await missing.json()).toEqual({ error: "unavailable" });
    expect((await appWith({ owners: ["a", "b"] }).request("/api/agents/inbox")).status).toBe(503);
    caller = "preview_viewer";
    expect((await appWith().request("/api/agents/inbox")).status).toBe(404);
  });

  it("reads the gate like WS-2 featureGate: MATRIX_FLAGS with parents, env kill switch wins", () => {
    expect(readAgentsFlags({}).enabled).toBe(false);
    expect(readAgentsFlags({ MATRIX_FLAGS: "studio_v2,studio_v2_agents" }).enabled).toBe(true);
    expect(readAgentsFlags({ MATRIX_FLAGS: "all" }).enabled).toBe(true);
    expect(readAgentsFlags({ MATRIX_FLAGS: "all,-studio_v2_agents" }).enabled).toBe(false);
    expect(readAgentsFlags({ MATRIX_FLAGS: "studio_v2_agents" }).enabled).toBe(false);
    expect(readAgentsFlags({ MATRIX_FLAGS: "all", MATRIX_STUDIO_V2_AGENTS: "off" }).enabled).toBe(false);
    expect(readAgentsFlags({ MATRIX_FLAGS: "all", MATRIX_STUDIO_V2_AGENTS: "1" }).enabled).toBe(true);
  });
});
