import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader } from "@matrix-os/contracts";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { markAuthContextReady, markDelegatedRunPrincipal, setPlatformVerifiedPrincipal } from "../../packages/gateway/src/request-principal.js";
import { createWorkspaceRoutes } from "../../packages/gateway/src/workspace-routes.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";

const owner = "fixture-owner";
const target = { ownerId: owner, machineId: "machine_fixture", runtimeSlot: "laptop" };

async function fixture(database = true) {
  const homePath = await mkdtemp(join(tmpdir(), "matrix-main-project-open-"));
  onTestFinished(async () => { await rm(homePath, { recursive: true, force: true }); });
  const db = database ? new Kysely({ dialect: (await createTestPGlite()).dialect }) : null;
  if (db) onTestFinished(() => db.destroy());
  vi.stubEnv("MATRIX_MACHINE_ID", target.machineId);
  vi.stubEnv("MATRIX_RUNTIME_SLOT", target.runtimeSlot);
  onTestFinished(() => vi.unstubAllEnvs());
  const routes = createWorkspaceRoutes({ homePath, folderRuntimeOwnerId: owner, folderOwnerDatabase: () => db });
  const app = new Hono().use("*", (c, next) => {
    markAuthContextReady(c);
    setPlatformVerifiedPrincipal(c, c.req.header("x-test-other-owner") ? "different-owner" : owner);
    if (c.req.header("x-test-delegated")) markDelegatedRunPrincipal(c);
    return next();
  }).route("/", routes);

  function headers(expected: typeof target | null, flags?: Record<string, string>) {
    return { ...flags, ...(expected ? { [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader(expected) } : {}) };
  }
  return {
    homePath, app,
    open: (path: string, expected: typeof target | null = target, flags?: Record<string, string>) =>
      app.request("/api/projects/folder-open", {
        method: "POST", headers: { "content-type": "application/json", ...headers(expected, flags) }, body: JSON.stringify({ path }),
      }),
    location: (slug: string, id: string | null, expected: typeof target | null = target, flags?: Record<string, string>) =>
      app.request(`/api/projects/${slug}/files-location${id ? `?projectId=${encodeURIComponent(id)}` : ""}`, {
        headers: headers(expected, flags),
      }),
    async projects() {
      const response = await app.request("/api/workspace/projects");
      expect(response.status).toBe(200);
      return (await response.json()).projects;
    },
  };
}

describe("main hosted explicit Project open", () => {
  it("admits only the interactive owner and exact runtime and canonical folder", async () => {
    const { homePath, open, projects } = await fixture();
    await mkdir(join(homePath, "work", "sample"), { recursive: true });
    await mkdir(join(homePath, ".ssh"));
    await symlink(join(homePath, "work", "sample"), join(homePath, "alias"), "dir");
    expect((await open("work/sample", { ...target, runtimeSlot: "primary" })).status).toBe(409);
    expect((await open("work/sample", { ...target, machineId: "other-machine" })).status).toBe(409);
    expect((await open("work/sample", { ...target, ownerId: "different-owner" })).status).toBe(409);
    expect((await open("work/sample", target, { "x-test-other-owner": "yes" })).status).toBe(403);
    expect((await open("work/sample", target, { "x-test-delegated": "yes" })).status).toBe(403);
    expect((await open("work/sample", null)).status).toBe(400);
    expect((await open(".ssh")).status).toBe(400);
    expect((await open("alias")).status).toBe(409);
    expect(await projects()).toHaveLength(0);
  });

  it("registers one Project and reads its exact location on that same runtime", async () => {
    const { homePath, open, location, projects, app } = await fixture();
    await mkdir(join(homePath, "work", "sample"), { recursive: true });
    const [first, second] = await Promise.all([open("work/sample"), open("work/sample")]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    const result = await first.json();
    expect(result).toEqual({ path: "work/sample", projectId: expect.stringMatching(/^proj_/), projectSlug: expect.any(String) });
    expect(await second.json()).toEqual(result);
    expect(await projects()).toHaveLength(1);
    const legacy = await app.request("/api/projects", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "folder", name: "Other name", path: "work/sample" }),
    });
    expect(legacy.status).toBe(409);
    expect((await location(result.projectSlug, result.projectId, { ...target, runtimeSlot: "primary" })).status).toBe(409);
    expect((await location(result.projectSlug, result.projectId, { ...target, machineId: "other-machine" })).status).toBe(409);
    const delegated = await location(result.projectSlug, result.projectId, target, { "x-test-delegated": "yes" });
    expect(delegated.status).toBe(403);
    expect(delegated.headers.get("cache-control")).toBe("no-store");
    expect((await location(result.projectSlug, result.projectId, target, { "x-test-other-owner": "yes" })).status).toBe(403);
    expect((await location(result.projectSlug, null)).status).toBe(400);
    expect((await location(result.projectSlug, "proj_other")).status).toBe(404);
    const reply = await location(result.projectSlug, result.projectId);
    expect(reply.status).toBe(200);
    expect(reply.headers.get("cache-control")).toBe("no-store");
    expect(await reply.json()).toEqual({ path: "work/sample" });
    expect(await (await location(result.projectSlug, null, null)).json()).toEqual({ path: "work/sample" });
    vi.stubEnv("MATRIX_RUNTIME_SLOT", "primary");
    expect((await location(result.projectSlug, result.projectId, { ...target, runtimeSlot: "primary" })).status).toBe(404);
  });

  it("preserves legacy creation when the configured database callback returns null", async () => {
    const { homePath, open, location, projects, app } = await fixture(false);
    await mkdir(join(homePath, "work"));
    expect((await open("work")).status).toBe(503);
    expect(await projects()).toHaveLength(0);

    const legacy = await app.request("/api/projects", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "folder", name: "Old client folder", path: "work" }),
    });
    expect(legacy.status).toBe(201);
    const { project } = await legacy.json();
    expect(await projects()).toMatchObject([{ id: project.id, localPath: join(homePath, "work") }]);
    expect(await (await location(project.slug, null, null)).json()).toEqual({ path: "work" });
    expect((await open("work")).status).toBe(503);
  });
});
