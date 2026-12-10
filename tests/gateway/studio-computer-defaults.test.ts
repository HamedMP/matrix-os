import { Hono } from "hono";
import { createCollaborationTestDatabase, createRealCollaborationTestDatabase, type CollaborationTestDatabase } from "./collaboration-test-support.js";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createComputerDefaultsRoutes } from "../../packages/gateway/src/lifecycle/computer-defaults.js";

const path = "/api/studio/computer-defaults";
const nodeId = "9a7df75c-80dc-4f69-be4b-f0fd52c16c5e";
const initial = { revision: 0, defaultComputer: "primary", keepAgentsRunning: true };
const selection = { baseRevision: 0, defaultComputer: nodeId, keepAgentsRunning: false };
let store: CollaborationTestDatabase;
beforeEach(async () => {
  store = await (process.env.MATRIX_TEST_POSTGRES_URL ? createRealCollaborationTestDatabase() : createCollaborationTestDatabase());
});
afterEach(async () => { await store?.destroy(); });

function host(owner = "alice", env = { MATRIX_FLAGS: "all", MATRIX_RUNTIME_SLOT: "primary" }) {
  const app = new Hono();
  app.route("/", createComputerDefaultsRoutes({
    ownerDb: store.db, runtimeOwnerId: owner, env,
    getOwnerId: c => c.req.header("x-test-owner") ?? null,
    isInteractiveOwner: c => c.req.header("x-test-interactive") === "yes",
  }));
  function request(method: string, body?: unknown, user = owner, interactive = true) {
    return app.request(path, { method, headers: { "content-type": "application/json",
      "x-test-owner": user, "x-test-interactive": interactive ? "yes" : "no" },
      ...(body === undefined ? {} : {body: JSON.stringify(body)}) });
  }
  return request;
}

it("shares the owner's saved startup choices across clients and rejects competing writes", async () => {
  const web = host(), desktop = host();
  expect(await (await web("GET")).json()).toEqual(initial);
  const responses = await Promise.all([web("PUT", selection), desktop("PUT", selection)]);
  expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
  expect(await (await desktop("GET")).json()).toEqual({ revision: 1, defaultComputer: nodeId, keepAgentsRunning: false });
  expect((await web("PUT", { ...selection, baseRevision: 1, defaultComputer: "primary" })).status).toBe(200);
  expect((await desktop("PUT", { ...selection, baseRevision: 1 })).status).toBe(409);
  expect(await (await host("bob")("GET")).json()).toEqual(initial);
});

it("accepts only interactive owners, valid settings and the enabled Main gateway", async () => {
  const request = host();
  for (const method of ["GET", "PUT"]) {
    const body = method === "PUT" ? selection : undefined;
    expect((await request(method, body, "bob")).status).toBe(403);
    expect((await request(method, body, "alice", false)).status).toBe(403);
  }
  for (const bad of [{ ...selection, defaultComputer: "ssh:alias" }, { ...selection, owner: "bob" }, { ...selection, keepAgentsRunning: "no" }]) {
    expect((await request("PUT", bad)).status).toBe(400);
  }
  expect((await request("PUT", { ...selection, defaultComputer: "a".repeat(4096) })).status).toBe(413);
  expect((await host("alice", { MATRIX_FLAGS: "", MATRIX_RUNTIME_SLOT: "primary" })("GET")).status).toBe(503);
  expect((await host("alice", { MATRIX_FLAGS: "all", MATRIX_RUNTIME_SLOT: "owned-host" })("PUT", selection)).status).toBe(503);
  expect(await (await request("GET")).json()).toEqual(initial);
});

it("mounts both methods on the Studio lifecycle gateway and reports unavailable when its owner store is absent", async () => {
  const { registerStudioLifecycleRoutes } = await import("../../packages/gateway/src/lifecycle/register.js");
  const app = new Hono();
  const module = registerStudioLifecycleRoutes(app, {
    homePath: "/unused", runtimeOwnerId: "alice", getOwnerId: () => "alice", env: { MATRIX_FLAGS: "all" },
    isInteractiveOwner: () => true,
  });
  try {
    expect((await app.request(path)).status).toBe(503);
    expect((await app.request(path, { method: "PUT", body: JSON.stringify(selection) })).status).toBe(503);
  } finally { module.close(); }
});
