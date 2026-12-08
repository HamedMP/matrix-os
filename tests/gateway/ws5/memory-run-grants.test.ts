import { afterEach, beforeEach, expect, it } from "vitest";
import { Hono } from "hono";
import { MemoryRepository } from "../../../packages/gateway/src/memory/repository.js";
import { MemoryLearningService } from "../../../packages/gateway/src/memory/learning.js";
import { createMemoryLearningRoutes } from "../../../packages/gateway/src/memory/memory-learning-routes.js";
import { createMemoryPort } from "../../../packages/gateway/src/memory/port.js";
import {
  MATRIX_CORE_MCP_DISCOVERY_TOOLS, MATRIX_MCP_RUN_CONTEXT_KEY, createMatrixMcpCapabilityRegistry, openCodeMatrixMcpConfig,
  type MatrixMcpCapabilityRegistry, type MatrixMcpRunScope,
} from "../../../packages/gateway/src/chat/matrix-mcp-launch.js";
import { createWs5TestApp } from "./ws5-test-app.js";

const ownerId = "user_ws5_owner";
const owner = { type: "personal" as const, ownerId };
let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let memory: MemoryRepository;
let registry: MatrixMcpCapabilityRegistry;
beforeEach(async () => {
  h = await createWs5TestApp();
  memory = new MemoryRepository(h.fixture.db as never);
  registry = createMatrixMcpCapabilityRegistry({ configuredOwnerId: ownerId });
});
afterEach(async () => { registry.close(); await h?.destroy(); });

/** The memory routes behind the same bearer resolution gateway auth performs for a scoped run token. */
function gateway() {
  const app = new Hono();
  app.use("*", async (c, next) => {
    const token = c.req.header("authorization")?.replace(/^Bearer /, "") ?? "";
    const context = registry.resolveRunContext(token, c.req.method, c.req.path);
    if (!context) return c.json({ error: { code: "unauthorized" } }, 401);
    c.set(MATRIX_MCP_RUN_CONTEXT_KEY as never, context as never);
    await next();
  });
  app.route("/", createMemoryLearningRoutes({
    learning: new MemoryLearningService(h.fixture.db as never, memory, { MATRIX_FLAGS: "all" }),
    port: createMemoryPort(memory), getPrincipal: () => ({ source: "jwt", userId: ownerId }), env: { MATRIX_FLAGS: "all" },
  }));
  return (token: string, path: string, body: unknown) => app.request(path, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body),
  });
}

// Fault: a Plan (review) run holds a discovery grant, yet the gateway lets it write a durable memory.
it.each(["chat_discovery", "discovery"] as const)("refuses memory_remember on a %s grant and still lets it recall", async (scope) => {
  const grant = registry.issue({ owner, runId: "run_plan_mode", scope })!;
  const call = gateway();
  const refused = await call(grant.token, "/api/memory/remember", { content: "Prefers tabs over spaces" });
  expect(refused.status).toBe(401);
  expect([...(await memory.list(h.owner(), {})).items, ...(await memory.list(h.owner(), { state: "suggested" })).items]).toEqual([]);
  expect((await call(grant.token, "/api/memory/recall", {})).status).toBe(200);
});

it.each(["chat_call", "call"] as const)("lets a %s grant reach remember and recall", (scope) => {
  const grant = registry.issue({ owner, runId: "run_action", scope })!;
  expect(registry.resolve(grant.token, "POST", "/api/memory/remember")).toBe(ownerId);
  expect(registry.resolve(grant.token, "POST", "/api/memory/recall")).toBe(ownerId);
});

// Fault: the route trusts whatever run context reaches it, so a second allowlist slip is enough to write from Plan mode.
it("refuses remember in the route for a run context that is not an action grant", async () => {
  for (const scope of ["chat_discovery", "discovery", "integration_read", "preview_drive_call"] satisfies MatrixMcpRunScope[]) {
    const app = new Hono();
    app.use("*", async (c, next) => { c.set(MATRIX_MCP_RUN_CONTEXT_KEY as never, { actorId: ownerId, runId: "run_plan_mode", scope } as never); await next(); });
    app.route("/", createMemoryLearningRoutes({
      learning: new MemoryLearningService(h.fixture.db as never, memory, { MATRIX_FLAGS: "all" }),
      port: createMemoryPort(memory), getPrincipal: () => ({ source: "jwt", userId: ownerId }), env: { MATRIX_FLAGS: "all" },
    }));
    const response = await app.request("/api/memory/remember", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: "Prefers tabs over spaces" }),
    });
    expect(response.status).toBe(403);
  }
  expect([...(await memory.list(h.owner(), {})).items, ...(await memory.list(h.owner(), { state: "suggested" })).items]).toEqual([]);
});

// Fault: discovery runs are still offered a tool the gateway refuses (or worse, auto-approve it).
it("offers memory_remember only on action tool lists", () => {
  expect(MATRIX_CORE_MCP_DISCOVERY_TOOLS).toContain("mcp__matrix-integrations__memory_recall");
  expect(MATRIX_CORE_MCP_DISCOVERY_TOOLS).not.toContain("mcp__matrix-integrations__memory_remember");
  const discovery = Object.keys(openCodeMatrixMcpConfig("discovery").permission);
  expect(discovery).toContain("matrix-integrations_memory_recall");
  expect(discovery).not.toContain("matrix-integrations_memory_remember");
  expect(Object.keys(openCodeMatrixMcpConfig("call").permission)).toContain("matrix-integrations_memory_remember");
});
