import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader } from "@matrix-os/contracts";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { PinnedDirectory } from "../../packages/gateway/src/app-gallery/pinned-directory.js";
import { markAuthContextReady, markDelegatedRunPrincipal, setPlatformVerifiedPrincipal } from "../../packages/gateway/src/request-principal.js";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { createWorkspaceRoutes } from "../../packages/gateway/src/workspace-routes.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";

const owner = "fixture-owner";
const target = { ownerId: owner, machineId: "machine_fixture", runtimeSlot: "laptop" };

async function fixture(database = true) {
  const homePath = await mkdtemp(join(tmpdir(), "matrix-main-project-open-"));
  onTestFinished(async () => { await rm(homePath, { recursive: true, force: true }); });
  const db = database ? new Kysely({ dialect: (await createTestPGlite()).dialect }) : null;
  if (db) onTestFinished(() => db.destroy());
  vi.stubEnv("MATRIX_USER_ID", owner);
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
  registerFileRoutes(app, { homePath });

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
    listFolders: (query: Record<string, string> = {}, expected: typeof target | null = target, flags?: Record<string, string>) =>
      app.request(`/api/files/list?${new URLSearchParams({ view: "folders", computerId: "computer:laptop", ...query })}`, {
        headers: headers(expected, flags),
      }),
    checkout: (id: string, expected: typeof target | null = target, flags?: Record<string, string>) =>
      app.request(`/api/projects/${id}/studio-checkout`, { headers: headers(expected, flags) }),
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

function initializeGit(path: string, branch: string) {
  execFileSync("git", ["init", "-qb", branch], { cwd: path, timeout: 5_000 });
  execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "Initial", "--allow-empty"], {
    cwd: path, timeout: 5_000,
  });
}

describe("main hosted folder picker reads", () => {
  it("lists only verified directories and proves Git branches without registering a Project", async () => {
    const { app, homePath, listFolders, projects } = await fixture();
    for (const name of ["repo", "plain", ".notes", ".ssh", "system"]) await mkdir(join(homePath, name));
    const repo = join(homePath, "repo");
    initializeGit(repo, "qa-topic");
    execFileSync("git", ["worktree", "add", "-qb", "release/next", join(homePath, "linked")], { cwd: repo, timeout: 5_000 });
    await writeFile(join(homePath, "document.txt"), "file content");
    await symlink(repo, join(homePath, "alias"), "dir");

    const response = await listFolders({ includeHidden: "true" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok", computerId: "computer:laptop", path: "", truncated: false, entries: [
      { name: ".notes", isDir: true, isGitRepo: false },
      { name: "linked", isDir: true, isGitRepo: true, branch: "release/next" },
      { name: "plain", isDir: true, isGitRepo: false },
      { name: "repo", isDir: true, isGitRepo: true, branch: "qa-topic" },
    ] });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await projects()).toHaveLength(0);
    const legacy = await app.request("/api/files/list?path=");
    expect(legacy.status).toBe(200);
    expect(await legacy.json()).not.toHaveProperty("computerId");
  });

  it("refuses the wrong computer and scopes bounded cursors to their directory and filter", async () => {
    const { homePath, listFolders } = await fixture(false);
    const parent = join(homePath, "browse");
    await mkdir(parent);
    for (let index = 0; index < 501; index += 1) await mkdir(join(parent, `folder-${String(index).padStart(3, "0")}`));

    expect((await listFolders({ computerId: "computer:primary" })).status).toBe(409);
    expect((await listFolders({}, { ...target, machineId: "replacement" })).status).toBe(409);
    expect((await listFolders({}, { ...target, runtimeSlot: "primary" })).status).toBe(409);
    expect((await listFolders({}, target, { "x-test-other-owner": "yes" })).status).toBe(403);
    expect((await listFolders({}, target, { "x-test-delegated": "yes" })).status).toBe(403);
    expect((await listFolders({}, null)).status).toBe(400);

    const query = { path: "browse" };
    const first = await (await listFolders(query)).json();
    expect(first.entries).toHaveLength(500);
    expect(first).toMatchObject({ status: "ok", truncated: true, nextCursor: expect.any(String) });
    const cursor = { cursor: first.nextCursor };
    for (const changed of [{ ...cursor, path: "" }, { ...query, ...cursor, includeHidden: "true" }]) {
      expect(await (await listFolders(changed)).json()).toEqual({ status: "error", code: "invalid_cursor" });
    }
    expect(await (await listFolders({ ...query, ...cursor })).json()).toMatchObject({
      status: "ok", truncated: false, entries: [{ name: "folder-500", isDir: true, isGitRepo: false }],
    });
  });

  it("opens and reads one checkout on its registered runtime, with a new identity for a replacement at that path", async () => {
    const { homePath, open, location, checkout } = await fixture();
    const path = "work/sample";
    const folder = join(homePath, path);
    await mkdir(folder, { recursive: true });
    initializeGit(folder, "qa-topic");
    const { projectId, projectSlug } = await (await open(path)).json();
    expect(await (await location(projectSlug, projectId)).json()).toEqual({ path });

    const ready = await checkout(projectId);
    expect(ready.status).toBe(200);
    expect(ready.headers.get("cache-control")).toBe("no-store");
    const { project } = await ready.json();
    const { checkoutId } = project.checkouts[0];
    const ref = { projectId, computerId: "computer:laptop", checkoutId };
    expect(project).toMatchObject({
      projectId, homeComputerId: null, homeState: "unset",
      checkouts: [{ ...ref, path, runtimeProjectId: projectId, git: { branch: "qa-topic", status: "unavailable", ahead: null, behind: null } }],
      targets: [{ computerId: "computer:laptop", state: { status: "ready", checkouts: [ref] } }],
    });
    expect(project.targets[0].state).not.toHaveProperty("cloneDestination");
    expect((await checkout(projectId, null)).status).toBe(400);
    expect((await checkout(projectId, { ...target, machineId: "replacement" })).status).toBe(409);
    expect((await checkout(projectId, target, { "x-test-other-owner": "yes" })).status).toBe(403);
    expect((await checkout(projectId, target, { "x-test-delegated": "yes" })).status).toBe(403);
    expect((await checkout("proj_unknown")).status).toBe(404);
    expect((await (await checkout(projectId)).json()).project.checkouts[0].checkoutId).toBe(checkoutId);

    vi.stubEnv("MATRIX_RUNTIME_SLOT", "primary");
    expect((await checkout(projectId, { ...target, runtimeSlot: "primary" })).status).toBe(404);
    vi.stubEnv("MATRIX_RUNTIME_SLOT", target.runtimeSlot);
    await rename(folder, join(homePath, "work", "previous"));
    await mkdir(folder);
    initializeGit(folder, "replacement");
    expect(await (await open(path)).json()).toMatchObject({ projectId, projectSlug });
    const replacement = (await (await checkout(projectId)).json()).project.checkouts[0];
    expect(replacement.checkoutId).not.toBe(checkoutId);
    expect(replacement.git.branch).toBe("replacement");
  });

  it("discards checkout metadata when the named directory changes during the final HEAD read", async () => {
    const { homePath, open, checkout } = await fixture();
    const folder = join(homePath, "sample");
    await mkdir(folder);
    initializeGit(folder, "qa-topic");
    const { projectId } = await (await open("sample")).json();
    expect((await checkout(projectId)).status).toBe(200);

    const readFile = PinnedDirectory.prototype.readFile;
    let heads = 0;
    const spy = vi.spyOn(PinnedDirectory.prototype, "readFile").mockImplementation(async function (
      this: PinnedDirectory, ...args: Parameters<PinnedDirectory["readFile"]>
    ) {
      const bytes = await readFile.call(this, ...args);
      if (args[0] === "HEAD" && ++heads === 2) {
        await rename(folder, join(homePath, "retired"));
        await mkdir(folder);
      }
      return bytes;
    });
    onTestFinished(() => spy.mockRestore());
    const response = await checkout(projectId);
    expect(heads).toBe(2);
    expect(response.status).toBe(409);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("discards a ready checkout when its Project is archived during the final HEAD read", async () => {
    const { app, homePath, open, checkout } = await fixture();
    const folder = join(homePath, "sample");
    await mkdir(folder);
    initializeGit(folder, "qa-topic");
    const { projectId, projectSlug } = await (await open("sample")).json();
    const ready = await checkout(projectId);
    expect(ready.status).toBe(200);
    const { checkoutId } = (await ready.json()).project.checkouts[0];

    function lifecycle(type: "archive" | "restore") {
      return app.request(`/api/projects/${projectSlug}/actions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type }),
      });
    }

    const readFile = PinnedDirectory.prototype.readFile;
    let heads = 0;
    let archived: Response | undefined;
    const spy = vi.spyOn(PinnedDirectory.prototype, "readFile").mockImplementation(async function (
      this: PinnedDirectory, ...args: Parameters<PinnedDirectory["readFile"]>
    ) {
      const bytes = await readFile.call(this, ...args);
      if (args[0] === "HEAD" && ++heads === 2) archived = await lifecycle("archive");
      return bytes;
    });
    onTestFinished(() => spy.mockRestore());

    const response = await checkout(projectId);
    expect(heads).toBe(2);
    expect(archived?.status).toBe(200);
    expect(await archived?.json()).toMatchObject({ ok: true, action: "archive", project: { archivedAt: expect.any(String) } });
    await access(join(folder, ".git", "HEAD"));
    expect((await checkout(projectId)).status).toBe(404);
    expect(response.status).toBe(409);
    expect(response.headers.get("cache-control")).toBe("no-store");

    expect((await lifecycle("restore")).status).toBe(200);
    const restored = await checkout(projectId);
    expect(restored.status).toBe(200);
    expect((await restored.json()).project.checkouts[0].checkoutId).toBe(checkoutId);
  });
});
