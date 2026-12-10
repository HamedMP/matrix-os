import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kysely, sql } from "kysely";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createProjectManager } from "../../packages/gateway/src/project-manager.js";
import { createTerminalAgentOrchestrationRoutes } from "../../packages/gateway/src/terminal-agent/agent-routes.js";
import { createLaunchProjects } from "../../packages/gateway/src/terminal-agent/launch-project.js";
import { createTerminalWorkspaceProjectAdmission } from "../../packages/gateway/src/shell/workspace-routes.js";
import { createWorkspaceRoutes } from "../../packages/gateway/src/workspace-routes.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";

const reads = vi.hoisted(() => ({ registry: 0 }));
vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, opendir: ((path, options) => {
    if (typeof path === "string" && path.endsWith("/system/projects")) reads.registry += 1;
    return fs.opendir(path, options);
  }) as typeof fs.opendir };
});

const ownerScope = { type: "user", id: "index-owner" } as const;

async function fixture() {
  const homePath = await mkdtemp(join(tmpdir(), "matrix-folder-index-"));
  const db = new Kysely({ dialect: (await createTestPGlite()).dialect });
  onTestFinished(async () => { await db.destroy(); await rm(homePath, { recursive: true, force: true }); });
  const createManager = () => createProjectManager({
    homePath, ownerDatabase: () => db, folderProjectLimit: 2,
  });
  const manager = createManager();
  const app = createWorkspaceRoutes({ homePath, projectManager: manager, getOwnerScope: () => ownerScope });
  const postTarget = (path: string) => app.request("/api/projects/folder-target", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path }),
  });
  await Promise.all(["one", "two", "three", "four"].map(name => mkdir(join(homePath, name))));
  return { app, db, homePath, manager, createManager, postTarget };
}

describe("folder project path index", () => {
  it("caps concurrent meaningful registrations, keeps identity on retry, and frees quota on removal", async () => {
    const { homePath, manager, postTarget } = await fixture();
    const first = await postTarget("one");
    expect(first.status).toBe(200);
    const original = await first.json();
    const outcomes = await Promise.all([postTarget("two"), postTarget("three")]);
    expect(outcomes.map(r => r.status).sort()).toEqual([200, 409]);
    expect(await outcomes.find(r => r.status === 409)!.json()).toMatchObject({
      error: { code: "folder_project_limit", message: expect.stringContaining("2") },
    });
    const run = vi.fn();
    const routes = createTerminalAgentOrchestrationRoutes({
      agents: { run } as never, templates: {} as never,
      getPrincipal: () => ({ source: "jwt", userId: ownerScope.id }), terminalOwnerIds: [ownerScope.id],
      projectAdmission: createTerminalWorkspaceProjectAdmission({ runtime: { listWorkspaces: async () => [] } }),
      launchProjects: createLaunchProjects({
        homePath, ensureFolder: path => manager.ensureFolderProject({ path, ownerScope }),
      }),
    });
    const blockedRun = await routes.request("/agents/run", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Run", cwd: "four", argv: ["fixture"] }),
    });
    expect(blockedRun.status).toBe(409);
    expect(await blockedRun.json()).toMatchObject({
      error: "folder_project_limit", message: expect.stringContaining("Remove"),
    });
    expect(run).not.toHaveBeenCalled();
    expect(await (await postTarget("one/.")).json()).toEqual(original);
    expect(await manager.removeManagedProject({ ownerScope, slug: original.projectSlug })).toEqual({ ok: true });
    expect((await postTarget("four")).status).toBe(200);
  });

  it("finds old and new folder identities by canonical path without rescanning the registry on reads or retries", async () => {
    const { app, homePath, manager, createManager, postTarget } = await fixture();
    const existing = await manager.createProject({ mode: "folder", name: "One", path: "one", ownerScope });
    expect(existing.ok).toBe(true);
    if (!existing.ok) throw new Error("Missing registered folder");
    const fresh = await postTarget("two");
    expect(fresh.status).toBe(200);
    const registered = await fresh.json();

    reads.registry = 0;
    expect(await (await app.request("/api/projects/folder-metadata?path=one/.")).json()).toMatchObject({
      projectId: existing.project.id, projectSlug: existing.project.slug,
    });
    const restart = createManager();
    expect(await restart.ensureFolderProject({ ownerScope, path: "two/." })).toMatchObject({
      ok: true, project: { id: registered.projectId },
    });
    expect(await (await app.request("/api/projects/folder-metadata?path=three")).json()).toMatchObject({
      projectId: null, tabs: ["files"],
    });
    await mkdir(join(homePath, "one", "subfolder"));
    const launchProjects = createLaunchProjects({
      homePath, findIndexedProject: path => restart.findIndexedFolderProject({ ownerScope, path }),
    });
    expect(await launchProjects.ofPath("one/subfolder")).toBe(existing.project.id);
    expect(reads.registry).toBe(0);
  });

  it("recovers a committed legacy registry file after the index transaction is lost", async () => {
    const { db, manager, createManager, postTarget } = await fixture();
    const legacy = await manager.createProject({ mode: "folder", name: "One", path: "one", ownerScope });
    expect(legacy.ok).toBe(true);
    if (!legacy.ok) throw new Error("Missing registered folder");
    // The registry file is durable, but a crash can lose the committed lookup row.
    await sql`DELETE FROM project_folder_index WHERE slug = ${legacy.project.slug}`.execute(db);
    const restarted = createManager();
    const found = await restarted.ensureFolderProject({ ownerScope, path: "one" });
    expect(found).toMatchObject({ ok: true, project: { id: legacy.project.id } });
    expect((await postTarget("two")).status).toBe(200);
    expect((await postTarget("three")).status).toBe(409);
  });


  it("fails closed when the owner gateway cannot enforce its quota", async () => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-folder-index-unavailable-"));
    onTestFinished(() => rm(homePath, { recursive: true, force: true }));
    await mkdir(join(homePath, "project"));
    const manager = createProjectManager({ homePath, ownerDatabase: () => null });
    const app = createWorkspaceRoutes({ homePath, projectManager: manager, getOwnerScope: () => ownerScope });
    const result = await app.request("/api/projects", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "folder", name: "Project", path: "project" }),
    });
    expect(result.status).toBe(503);
    expect((await manager.listManagedProjects({ ownerScope })).projects).toHaveLength(0);
  });

});
