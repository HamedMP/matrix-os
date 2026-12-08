import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mountAgentOrchestration, type AgentOrchestrationMount } from "../../../packages/gateway/src/server/agents-routes.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const UUID = "00000000-0000-4000-8000-000000000abc";
/** Every mutating WS-4 route that reads a JSON body. */
const POSTS = [
  "/api/agents/spawn", "/api/agents/races", `/api/agents/races/${UUID}/cancel`, `/api/agents/races/${UUID}/pick`,
  "/api/agents/decisions", `/api/agents/decisions/${UUID}/choose`, "/api/agents/broadcasts", `/api/agents/broadcasts/${UUID}/send-again`,
  "/api/agents/review-batches", `/api/agents/review-batches/${UUID}/comments`, `/api/agents/review-batches/${UUID}/send`,
  `/api/agents/review-comments/${UUID}/addressed`, "/api/agents/handoffs", "/api/agents/project-tests/run",
  "/api/agents/nodes/main:w1:t1:1/send", "/api/agents/children/send", "/api/agents/nodes/main:w1:t1:1/notes",
  "/api/agents/sessions/main:w1:t1:1/rename", "/api/agents/sessions/main:w1:t1:1/pin",
  `/api/agents/races/${UUID}/unpick`, `/api/agents/benchmarks/${UUID}/rerun`, `/api/agents/races/${UUID}/merge`,
];
const BAD_IDS = [
  ["GET", "/api/agents/races/not-a-uuid"], ["POST", "/api/agents/races/not-a-uuid/cancel"], ["GET", "/api/agents/decisions/not-a-uuid"],
  ["GET", "/api/agents/broadcasts/not-a-uuid"], ["GET", "/api/agents/review-batches/not-a-uuid"], ["DELETE", "/api/agents/wait-graph/edges/not-a-uuid"],
  ["GET", "/api/agents/nodes/bad%21id/notes"], ["POST", "/api/agents/nodes/bad%21id/stop"], ["POST", "/api/agents/sessions/bad%21id/archive"],
  ["POST", "/api/agents/sessions/bad%21id/restore"], ["DELETE", "/api/agents/sessions/bad%21id"], ["GET", `/api/agents/decisions/${UUID}/await?timeoutMs=-1`], ["GET", "/api/agents/races/not-a-uuid/diff"],
] as const;

// Fault detected: a WS-4 route that buffers bad JSON into a 500, takes unvalidated path ids,
// answers while the flag is off, or serves someone other than the owner.
describe("agents route boundaries", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let mount: AgentOrchestrationMount | null = null;
  let user = OWNER;
  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    user = OWNER;
  });
  afterEach(async () => {
    await mount?.close();
    mount = null;
    await fixture.close();
  });
  function app(env: Record<string, string>) {
    const hono = new Hono();
    mount = mountAgentOrchestration({
      app: hono, upgradeWebSocket: (() => () => new Response(null)) as never, db: fixture.db, ownerIds: [OWNER],
      // A browser session the platform proxied: the human-only routes parse their body before answering.
      getPrincipal: () => ({ userId: user, source: "platform-verified" }), env,
    });
    return hono;
  }

  it("malformed JSON is 400 on every mutating route, bad path ids are 400", async () => {
    const hono = app({ MATRIX_FLAGS: "all" });
    for (const path of POSTS) {
      const res = await hono.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: "{oops" });
      expect(res.status, path).toBe(400);
    }
    for (const [method, path] of BAD_IDS) {
      const res = await hono.request(path, { method, headers: { "content-type": "application/json" }, body: method === "GET" ? undefined : JSON.stringify({ baseRevision: 1 }) });
      expect(res.status, `${method} ${path}`).toBe(400);
    }
  });

  it("503 for every route while the flag is off, 404 for anyone but the owner", async () => {
    const off = app({});
    for (const path of [...POSTS, "/api/agents/inbox", "/api/agents/nodes", "/api/agents/races", "/api/agents/wait-graph"]) {
      const res = await off.request(path, { method: POSTS.includes(path) ? "POST" : "GET", headers: { "content-type": "application/json" }, body: POSTS.includes(path) ? "{}" : undefined });
      expect(res.status, path).toBe(503);
    }
    await mount!.close();
    const on = app({ MATRIX_FLAGS: "all" });
    user = "someone_else";
    expect((await on.request("/api/agents/inbox")).status).toBe(404);
    expect((await on.request("/api/agents/broadcasts", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(404);
  });
});
