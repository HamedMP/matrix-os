import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createProjectManager } from "../../packages/gateway/src/project-manager.js";
import { createWorkspaceRoutes } from "../../packages/gateway/src/workspace-routes.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { githubClonePrerequisiteResult } from "../helpers/github-clone-prerequisites.js";

const ownerScope = { type: "user", id: "fixture-owner" } as const;

describe("folder-first projects", () => {
  let homePath: string;
  beforeEach(async () => { homePath = await mkdtemp(join(tmpdir(), "matrix-folder-projects-")); });
  afterEach(async () => { await rm(homePath, { recursive: true, force: true }); });

  it("clones once into the selected folder and leaves its project unregistered", async () => {
    const clone = vi.fn(async (destination: string) => {
      await mkdir(join(destination, ".git"), { recursive: true });
      await writeFile(join(destination, "README.md"), "# Fixture");
    });
    const projectManager = createProjectManager({ homePath, runCommand: async (command, args) => {
      if (command === "git" && args[0] === "clone") {
        await clone(args.at(-1)!);
        return { stdout: "", stderr: "" };
      }
      return githubClonePrerequisiteResult(command, args);
    } });
    const app = createWorkspaceRoutes({ homePath, projectManager, getOwnerScope: () => ownerScope });
    const input = {
      url: "https://github.com/example/sample", parentFolder: "", name: "sample", clientRequestId: "req_clone_sample",
    };
    const request = (body: object) => app.request("/api/projects/clone-folder", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const replies = await Promise.all([request(input), request(input)]);
    expect(replies.map(r => r.status).sort()).toEqual([200, 201]);
    expect(await Promise.all(replies.map(r => r.json()))).toEqual([{ folder: "sample" }, { folder: "sample" }]);
    expect(clone).toHaveBeenCalledTimes(1);
    expect(await projectManager.listManagedProjects({ ownerScope })).toEqual({ projects: [], nextCursor: null });
    expect((await request({ ...input, name: "different" })).status).toBe(409);
    expect((await request({ ...input, clientRequestId: "req_another" })).status).toBe(409);
    await mkdir(join(homePath, "data", "browser-profiles"), { recursive: true });
    await symlink(join(homePath, "data"), join(homePath, "alias"), "dir");
    expect((await request({ ...input, parentFolder: "alias/browser-profiles", clientRequestId: "req_protected" })).status).toBe(400);
    expect(clone).toHaveBeenCalledTimes(1);
  });

  it("shows source control on a Git folder and rejects a different signed-in owner", async () => {
    await mkdir(join(homePath, "checkout", ".git"), { recursive: true });
    const manager = createProjectManager({ homePath });
    const owned = createWorkspaceRoutes({
      homePath, projectManager: manager, getOwnerScope: () => ownerScope, folderRuntimeOwnerId: ownerScope.id,
    });
    const path = "/api/projects/folder-metadata?path=checkout";
    expect(await (await owned.request(path)).json()).toEqual({
      path: "checkout", hasMetadata: true, projectId: null, projectSlug: null, tabs: ["files", "source-control"],
    });
    const otherOwner = createWorkspaceRoutes({
      homePath, projectManager: manager, getOwnerScope: () => ({ type: "user", id: "different" }),
      folderRuntimeOwnerId: ownerScope.id,
    });
    expect((await otherOwner.request(path)).status).toBe(403);
  });

  it("reads a plain folder without registering it, then resolves its stable project target", async () => {
    await mkdir(join(homePath, "work", "sample"), { recursive: true });
    const engine = await createTestPGlite();
    const db = new Kysely({ dialect: engine.dialect });
    onTestFinished(() => db.destroy());
    const projectManager = createProjectManager({ homePath, ownerDatabase: () => db });
    const app = createWorkspaceRoutes({ homePath, projectManager, getOwnerScope: () => ownerScope });
    const read = () => app.request("/api/projects/folder-metadata?path=work%2Fsample");
    const plain = await read();
    expect(plain.status).toBe(200);
    expect(await plain.json()).toEqual({
      path: "work/sample", hasMetadata: false, projectId: null, projectSlug: null, tabs: ["files"],
    });
    expect((await projectManager.listManagedProjects({ ownerScope })).projects).toHaveLength(0);
    const target = (path: string) => app.request("/api/projects/folder-target", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path }),
    });
    const secondManager = createProjectManager({ homePath, ownerDatabase: () => db });
    const peer = createWorkspaceRoutes({ homePath, projectManager: secondManager, getOwnerScope: () => ownerScope });
    const replies = await Promise.all([target("work/sample"), peer.request("/api/projects/folder-target", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "work//sample/." }),
    })]);
    expect(replies.map(r => r.status)).toEqual([200, 200]);
    const [first, second] = await Promise.all(replies.map(r => r.json()));
    expect(first).toEqual(second);
    expect(first).toEqual({ path: "work/sample", projectSlug: expect.any(String), projectId: expect.stringMatching(/^proj_/) });
    expect((await projectManager.listManagedProjects({ ownerScope })).projects).toHaveLength(1);
    expect(await projectManager.getProjectById(ownerScope, first.projectId)).toMatchObject({
      ok: true, project: { id: first.projectId, kind: "folder", ownerScope },
    });
    const restarted = createProjectManager({ homePath, ownerDatabase: () => db });
    expect(await restarted.ensureFolderProject({ path: "work/sample", ownerScope })).toMatchObject({
      ok: true, project: { id: first.projectId },
    });
    expect(await (await read()).json()).toEqual({
      ...first, hasMetadata: true, tabs: ["files", "chats", "agents", "terminals", "board"],
    });
  });
});
