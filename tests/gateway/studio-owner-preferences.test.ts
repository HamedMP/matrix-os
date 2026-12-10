import { Hono } from "hono";
import { afterEach, beforeEach, expect, it } from "vitest";
import { registerStudioLifecycleRoutes } from "../../packages/gateway/src/lifecycle/register.js";
import { createStudioPreferencesRoutes } from "../../packages/gateway/src/lifecycle/studio-preferences.js";
import { createCollaborationTestDatabase, createRealCollaborationTestDatabase, type CollaborationTestDatabase } from "./collaboration-test-support.js";

let store: CollaborationTestDatabase;
beforeEach(async () => {
  store = await (process.env.MATRIX_TEST_POSTGRES_URL ? createRealCollaborationTestDatabase() : createCollaborationTestDatabase());
});
afterEach(async () => {
  await store.destroy();
});

function host(owner = "alice", slot = "primary") {
  const app = new Hono();
  app.route("/", createStudioPreferencesRoutes({
    runtimeOwnerId: owner, ownerDb: store.db,
    env: { MATRIX_FLAGS: "all", MATRIX_RUNTIME_SLOT: slot },
    getOwnerId: c => c.req.header("x-test-owner") ?? null,
    isInteractiveOwner: c => c.req.header("x-test-human") === "yes",
  }));
  return (resource: string, update?: object, user = owner, interactive = true) => app.request("/api/studio/" + resource, {
    method: update ? "PUT" : "GET",
    headers: { "content-type": "application/json", "x-test-owner": user, "x-test-human": interactive ? "yes" : "no" },
    ...(update ? { body: JSON.stringify(update) } : {}),
  });
}

// PGlite exposes one connection. Independent transactions need a native server.
async function twoClients(first: () => Promise<Response>, second: () => Promise<Response>) {
  if (process.env.MATRIX_TEST_POSTGRES_URL) return Promise.all([first(), second()]);
  return [await first(), await second()];
}

it("merges independent owner edits and refuses a stale change to the same field", async () => {
  const web = host(), desktop = host();
  expect(await (await web("cli")).json()).toEqual({ revision: 0, openLinks: true, shellIntegration: true });
  const save = (changes: object) => ({ baseRevision: 0, changes });
  const independent = await twoClients(async () => web("cli", save({ openLinks: false })),
    async () => desktop("cli", save({ shellIntegration: false })));
  expect(independent.map(r => r.status)).toEqual([200, 200]);
  expect(await (await desktop("cli")).json()).toEqual({ revision: 2, openLinks: false, shellIntegration: false });
  const stale = await web("cli", save({ openLinks: true }));
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ fields: ["openLinks"], currentRevision: 2 });
  expect(await (await host("bob")("cli")).json()).toMatchObject({ revision: 0, openLinks: true });
  const overlap = await twoClients(async () => web("mcp-approvals", save({ askWrites: false })),
    async () => desktop("mcp-approvals", save({ askWrites: false })));
  expect(overlap.map(r => r.status).sort()).toEqual([200, 409]);
  expect(await (await web("mcp-approvals")).json()).toEqual({ revision: 1, askWrites: false, autoReadOnly: true, coordinators: false });
});

it("reconciles shortcut overrides per command, including unbind and reset to default", async () => {
  const request = host();
  const save = (baseRevision: number, changes: object) => request("keybindings", { baseRevision, changes });
  expect((await save(0, { "chat.new": "mod+n" })).status).toBe(200);
  expect((await save(0, { "terminal.new": "" })).status).toBe(200);
  expect(await (await save(2, { "chat.new": null })).json()).toEqual({ revision: 3, overrides: { "terminal.new": "" } });
  expect((await save(2, { "chat.new": "alt+c", "settings.open": "alt+s" })).status).toBe(409);
  expect(await (await request("keybindings")).json()).toEqual({ revision: 3, overrides: { "terminal.new": "" } });
});

it("requires the interactive Main owner and rejects unknown, oversized and future writes", async () => {
  const request = host();
  const changes = { askWrites: false };
  expect((await request("mcp-approvals", { baseRevision: 0, changes }, "bob")).status).toBe(403);
  expect((await request("mcp-approvals", { baseRevision: 0, changes }, "alice", false)).status).toBe(403);
  expect((await host("alice", "other")("cli")).status).toBe(503);
  expect((await request("cli", { baseRevision: 0, changes })).status).toBe(400);
  expect((await request("mcp-approvals", { baseRevision: 1, changes })).status).toBe(409);
  expect((await request("cli", { baseRevision: 0, changes: {} })).status).toBe(400);
  expect((await request("keybindings", { baseRevision: 0, changes: { constructor: "x" } })).status).toBe(400);
  expect((await request("cli", { baseRevision: 0, changes: { openLinks: "x".repeat(32768) } })).status).toBe(413);
});

it("mounts each owner resource with its gate in the production lifecycle composition", async () => {
  const app = new Hono();
  const lifecycle = registerStudioLifecycleRoutes(app, { homePath: "/unused", getOwnerId: () => "alice" });
  try {
    for (const resource of ["cli", "mcp-approvals", "keybindings"]) {
      expect((await app.request("/api/studio/" + resource)).status).toBe(503);
    }
  } finally { lifecycle.close(); }
});
