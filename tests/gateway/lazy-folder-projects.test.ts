import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { access, copyFile, mkdir, mkdtemp, rename, rm, rmdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kysely } from "kysely";
import { Hono } from "hono";
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader } from "@matrix-os/contracts";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createCanonicalChatRoutes } from "../../packages/gateway/src/chat/routes.js";
import { createCanonicalChatService } from "../../packages/gateway/src/chat/service.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { createTerminalWorkspaceRoutes, createTerminalWorkspaceProjectAdmission } from "../../packages/gateway/src/shell/workspace-routes.js";
import { createTerminalAgentOrchestrationRoutes } from "../../packages/gateway/src/terminal-agent/agent-routes.js";
import { createLaunchProjects } from "../../packages/gateway/src/terminal-agent/launch-project.js";
import { bootstrapProjectTaskDatabase, type ProjectTaskDatabase } from "../../packages/gateway/src/project-tasks/database.js";
import { ProjectTaskCommentRepository } from "../../packages/gateway/src/project-tasks/comments.js";
import { ProjectTaskRepository } from "../../packages/gateway/src/project-tasks/repository.js";
import { createProjectTaskRoutes } from "../../packages/gateway/src/project-tasks/routes.js";
import { ProjectTaskService } from "../../packages/gateway/src/project-tasks/service.js";
import { markAuthContextReady, markDelegatedRunPrincipal, setPlatformVerifiedPrincipal } from "../../packages/gateway/src/request-principal.js";
import { PinnedDirectory } from "../../packages/gateway/src/app-gallery/pinned-directory.js";
import { createProjectRegistry } from "../../packages/gateway/src/project-registry.js";
import { createProjectManager } from "../../packages/gateway/src/project-manager.js";
import { createWorkspaceRoutes } from "../../packages/gateway/src/workspace-routes.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { githubClonePrerequisiteResult } from "../helpers/github-clone-prerequisites.js";

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  const execFile = Object.assign(vi.fn(actual.execFile), {
    [promisify.custom]: vi.fn(promisify(actual.execFile)),
  });
  return { ...actual, execFile, spawn: vi.fn(actual.spawn) };
});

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

    const retry = { ...input, name: "retry", clientRequestId: "req_clone_retry" };
    clone.mockRejectedValueOnce(new Error("Fixture clone failed"));
    expect(await (await request(retry)).json()).toMatchObject({ error: { code: "clone_failed" } });
    await expect(access(join(homePath, "retry"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await (await request(retry)).json()).toEqual({ folder: "retry" });
  });

  it("attests only the selected Git root for an opted-in owner", async () => {
    const checkout = join(homePath, "checkout");
    await mkdir(join(checkout, "nested"), { recursive: true });
    const git = (...args: string[]) => promisify(execFile)("/usr/bin/git", args, { cwd: checkout, timeout: 5_000 });
    await git("init", "--quiet");
    await git("config", "--local", "remote.origin.url", "git@github.com:Owner/Project.git");
    const manager = createProjectManager({ homePath });
    const owned = createWorkspaceRoutes({
      homePath, projectManager: manager, getOwnerScope: () => ownerScope, folderRuntimeOwnerId: ownerScope.id,
    });
    const metadata = "/api/projects/folder-metadata";
    const response = await owned.request(`${metadata}?path=checkout&repo=link-v1`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toMatchObject({ path: "checkout", repoKey: "github.com/owner/project" });
    await expect((await owned.request(`${metadata}?path=checkout/nested&repo=link-v1`)).json())
      .resolves.toMatchObject({ path: "checkout/nested", repoKey: null });
    await expect((await owned.request(`${metadata}?path=checkout`)).json()).resolves.not.toHaveProperty("repoKey");
    await git("config", "--local", "remote.origin.url", "https://github.com/other/project.git");
    await expect((await owned.request(`${metadata}?path=checkout&repo=link-v1`)).json())
      .resolves.toMatchObject({ repoKey: "github.com/other/project" });
    const delegated = new Hono().use("*", (c, next) => { markDelegatedRunPrincipal(c); return next(); }).route("/", owned);
    expect((await delegated.request(`${metadata}?path=checkout&repo=link-v1`)).status).toBe(403);
    const withoutOwner = createWorkspaceRoutes({ homePath, projectManager: manager, getOwnerScope: () => ownerScope });
    expect((await withoutOwner.request(`${metadata}?path=checkout&repo=link-v1`)).status).toBe(403);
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
    const delegated = new Hono().use("*", (c, next) => {
      markDelegatedRunPrincipal(c);
      return next();
    }).route("/", owned);
    expect((await delegated.request(path)).status).toBe(403);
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
    const legacy = await app.request("/api/projects", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "folder", name: "Another name", path: "work/sample" }),
    });
    expect(legacy.status).toBe(409);
    expect((await projectManager.listManagedProjects({ ownerScope })).projects).toHaveLength(1);
    const laptopHome = join(homePath, "laptop");
    await mkdir(join(laptopHome, "work", "sample"), { recursive: true });
    const laptop = createProjectManager({ homePath: laptopHome, runtimeSlot: "owned-fixture", ownerDatabase: () => db });
    const laptopTarget = await laptop.ensureFolderProject({ path: "work/sample", ownerScope });
    expect(laptopTarget.ok).toBe(true);
    if (!laptopTarget.ok) throw new Error("Missing Laptop folder project");
    expect(laptopTarget.project.id).not.toBe(first.projectId);
    expect((await projectManager.listManagedProjects({ ownerScope })).projects).toHaveLength(1);
    expect(await (await read()).json()).toEqual({
      ...first, hasMetadata: true, tabs: ["files", "chats", "agents", "terminals", "board"],
    });
  });

  it("publishes an accepted existing folder only on its exact owner computer", async () => {
    await mkdir(join(homePath, "work", "sample"), { recursive: true });
    await symlink(join(homePath, "work", "sample"), join(homePath, "alias"), "dir");
    const engine = await createTestPGlite();
    const db = new Kysely({ dialect: engine.dialect });
    onTestFinished(() => db.destroy());
    const projectManager = createProjectManager({ homePath, runtimeSlot: "laptop", ownerDatabase: () => db });
    const routes = createWorkspaceRoutes({ homePath, projectManager, folderRuntimeOwnerId: ownerScope.id });
    const app = new Hono().use("*", (context, next) => {
      markAuthContextReady(context);
      if (context.req.header("x-verified-owner") === "yes") setPlatformVerifiedPrincipal(context, ownerScope.id);
      return next();
    }).route("/", routes);
    vi.stubEnv("MATRIX_USER_ID", ownerScope.id);
    vi.stubEnv("MATRIX_MACHINE_ID", "machine_fixture");
    vi.stubEnv("MATRIX_RUNTIME_SLOT", "laptop");
    onTestFinished(() => vi.unstubAllEnvs());
    const here = { ownerId: ownerScope.id, machineId: "machine_fixture", runtimeSlot: "laptop" };
    const open = (path: string, target: typeof here | null, verified = true) => app.request("/api/projects/folder-open", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(verified ? { "x-verified-owner": "yes" } : {}),
        ...(target ? { [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader(target) } : {}),
      },
      body: JSON.stringify({ path }),
    });

    expect((await open("work/sample", { ...here, runtimeSlot: "primary" })).status).toBe(409);
    expect((await open("work/sample", { ...here, machineId: "machine_replaced" })).status).toBe(409);
    expect((await open("work/sample", here, false)).status).toBe(403);
    expect((await open("work/sample", null)).status).toBe(400);
    expect((await open("alias", here)).status).toBe(409);
    expect((await projectManager.listManagedProjects({ ownerScope })).projects).toHaveLength(0);

    const replies = await Promise.all([open("work/sample", here), open("work/sample", here)]);
    expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
    const [first, second] = await Promise.all(replies.map((reply) => reply.json()));
    expect(first).toEqual({ path: "work/sample", projectSlug: expect.any(String), projectId: expect.stringMatching(/^proj_/) });
    expect(second).toEqual(first);
    const inventory = await app.request("/api/workspace/projects", { headers: { "x-verified-owner": "yes" } });
    expect(inventory.status).toBe(200);
    expect(await inventory.json()).toMatchObject({ projects: [{ id: first.projectId, localPath: join(homePath, "work/sample") }] });

    const location = (target: typeof here | null, verified = true, projectId = first.projectId) => app.request(
      `/api/projects/${first.projectSlug}/files-location?${new URLSearchParams({ projectId })}`, {
        headers: {
          ...(verified ? { "x-verified-owner": "yes" } : {}),
          ...(target ? { [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader(target) } : {}),
        },
      },
    );
    expect((await location({ ...here, runtimeSlot: "primary" })).status).toBe(409);
    expect((await location({ ...here, machineId: "machine_replaced" })).status).toBe(409);
    expect((await location(here, false)).status).toBe(403);
    expect((await location(here, true, "proj_other")).status).toBe(404);
    const boundLocation = await location(here);
    expect(boundLocation.headers.get("cache-control")).toBe("no-store");
    expect(await boundLocation.json()).toEqual({ path: "work/sample" });
    expect(await (await location(null)).json()).toEqual({ path: "work/sample" });

    const catalog = (target: typeof here | null, projectId = first.projectId) => app.request(
      `/api/projects/${projectId}/studio-checkout`, {
        headers: {
          "x-verified-owner": "yes",
          ...(target ? { [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader(target) } : {}),
        },
      },
    );
    const folder = join(homePath, "work", "sample");
    await promisify(execFile)("/usr/bin/git", ["init", "--quiet", "-b", "qa-topic", folder], { timeout: 5_000 });
    await writeFile(join(folder, "untracked.txt"), "fixture change");
    const launches = () => [
      vi.mocked(execFile).mock.calls.length,
      vi.mocked(promisify(execFile)).mock.calls.length,
      vi.mocked(spawn).mock.calls.length,
    ];
    const launchesBeforeCatalog = launches();
    const ready = await catalog(here);
    expect(launches()).toEqual(launchesBeforeCatalog);
    expect(ready.status).toBe(200);
    expect(ready.headers.get("cache-control")).toBe("no-store");
    const { project } = await ready.json();
    const ref = { projectId: first.projectId, computerId: "computer:laptop", checkoutId: expect.stringMatching(/^checkout_/) };
    expect(project).toMatchObject({
      projectId: first.projectId, homeComputerId: null, homeState: "unset",
      checkouts: [{ ...ref, runtimeProjectId: first.projectId, path: "work/sample", git: {
        branch: "qa-topic", ahead: null, behind: null, status: "unavailable",
      } }],
      targets: [{ computerId: "computer:laptop", state: { status: "ready", checkouts: [ref] } }],
    });
    expect((await catalog({ ...here, runtimeSlot: "primary" })).status).toBe(409);
    expect((await catalog(null)).status).toBe(400);
    expect((await catalog(here, "proj_other")).status).toBe(404);
    expect((await (await catalog(here)).json()).project.checkouts[0].checkoutId).toBe(project.checkouts[0].checkoutId);

    await rename(folder, join(homePath, "work", "previous"));
    await mkdir(folder);
    const replacement = (await (await catalog(here)).json()).project.checkouts[0];
    expect(replacement.checkoutId).not.toBe(project.checkouts[0].checkoutId);
    expect(replacement.git).toMatchObject({ branch: null, status: "not_git" });
    await mkdir(join(folder, ".git"));
    expect((await catalog(here)).status).toBe(503);
  });

  it("publishes genuine linked metadata and refuses copied or protected Git locators", async () => {
    const exec = promisify(execFile);
    const source = join(homePath, "source");
    const linked = join(homePath, "linked");
    const copied = join(homePath, "copied");
    const protectedRepo = join(homePath, ".ssh", "fixture");
    const protectedLinked = join(homePath, "protected-linked");
    const git = (...args: string[]) => exec("/usr/bin/git", args, { timeout: 5_000 });
    await mkdir(protectedRepo, { recursive: true });
    for (const repo of [source, protectedRepo]) {
      await git("init", "--quiet", "-b", "main", repo);
      await git("-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
        "commit", "--allow-empty", "-qm", "Initial fixture");
    }
    await git("-C", source, "worktree", "add", "-qb", "release/next", linked);
    await git("-C", protectedRepo, "worktree", "add", "-qb", "protected", protectedLinked);
    await mkdir(copied);
    await copyFile(join(linked, ".git"), join(copied, ".git"));

    const engine = await createTestPGlite();
    const db = new Kysely({ dialect: engine.dialect });
    onTestFinished(() => db.destroy());
    const manager = createProjectManager({ homePath, runtimeSlot: "laptop", ownerDatabase: () => db });
    const routes = createWorkspaceRoutes({ homePath, projectManager: manager, folderRuntimeOwnerId: ownerScope.id });
    const app = new Hono().use("*", (context, next) => {
      markAuthContextReady(context);
      setPlatformVerifiedPrincipal(context, ownerScope.id);
      return next();
    }).route("/", routes);
    vi.stubEnv("MATRIX_USER_ID", ownerScope.id);
    vi.stubEnv("MATRIX_MACHINE_ID", "machine_fixture");
    vi.stubEnv("MATRIX_RUNTIME_SLOT", "laptop");
    onTestFinished(() => vi.unstubAllEnvs());
    const headers = { [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader({
      ownerId: ownerScope.id, machineId: "machine_fixture", runtimeSlot: "laptop",
    }) };
    async function catalogFor(path: string) {
      const project = await manager.ensureFolderProject({ path, ownerScope });
      if (!project.ok) throw new Error("Missing registered folder fixture");
      return () => app.request(`/api/projects/${project.project.id}/studio-checkout`, { headers });
    }
    const catalogLinked = await catalogFor("linked");
    const ready = await catalogLinked();
    expect(ready.status).toBe(200);
    expect(ready.headers.get("cache-control")).toBe("no-store");
    const { project } = await ready.json();
    expect(project.checkouts[0]).toMatchObject({
      path: "linked", git: { branch: "release/next", ahead: null, behind: null, status: "unavailable" },
    });
    const copiedReply = await (await catalogFor("copied"))();
    expect(copiedReply.status).toBe(503);
    expect(copiedReply.headers.get("cache-control")).toBe("no-store");
    expect((await (await catalogFor("protected-linked"))()).status).toBe(503);

    const gitDir = join(source, ".git", "worktrees", "linked");
    await writeFile(join(gitDir, "commondir"), `${join(protectedRepo, ".git")}\n`);
    expect((await catalogLinked()).status).toBe(503);
    await writeFile(join(gitDir, "commondir"), "../..\n");
    const getProject = manager.getProject.bind(manager);
    vi.spyOn(manager, "getProject").mockImplementationOnce(async (...args) => {
      await writeFile(join(gitDir, "gitdir"), `${join(copied, ".git")}\n`);
      return getProject(...args);
    });
    const retired = await catalogLinked();
    expect(retired.status).toBe(409);
    expect(retired.headers.get("cache-control")).toBe("no-store");
    await writeFile(join(gitDir, "gitdir"), `${join(linked, ".git")}\n`);
    async function afterFinalHead(replace: () => Promise<void>) {
      const readFile = PinnedDirectory.prototype.readFile;
      let heads = 0;
      const spy = vi.spyOn(PinnedDirectory.prototype, "readFile").mockImplementation(async function (
        this: PinnedDirectory, ...args: Parameters<PinnedDirectory["readFile"]>
      ) {
        const bytes = await readFile.call(this, ...args);
        if (args[0] === "HEAD" && ++heads === 2) await replace();
        return bytes;
      });
      try {
        const response = await catalogLinked();
        expect(heads).toBe(2);
        return response;
      } finally { spy.mockRestore(); }
    }

    expect((await afterFinalHead(async () => { await access(linked); })).status).toBe(200);
    const originalMarker = join(linked, "original-marker");
    const marker = join(linked, ".git");
    const movedMarker = await afterFinalHead(async () => {
      await rename(marker, originalMarker);
      await copyFile(originalMarker, marker);
    });
    expect.soft(movedMarker.status).toBe(409);
    expect(movedMarker.headers.get("cache-control")).toBe("no-store");
    await rename(originalMarker, marker);

    const previousCheckout = join(homePath, "previous-linked");
    const movedCheckout = await afterFinalHead(async () => {
      await rename(linked, previousCheckout);
      await mkdir(linked);
    });
    expect.soft(movedCheckout.status).toBe(409);
    expect(movedCheckout.headers.get("cache-control")).toBe("no-store");
    await rmdir(linked);
    await rename(previousCheckout, linked);
    await writeFile(join(gitDir, "HEAD"), "a".repeat(8192));
    const unknown = await catalogLinked();
    expect(unknown.status).toBe(200);
    expect((await unknown.json()).project.checkouts[0]).toMatchObject({
      checkoutId: project.checkouts[0].checkoutId,
      git: { branch: null, ahead: null, behind: null, status: "unavailable" },
    });
  });

  it("binds first Chat, terminal and agent actions to their folder project IDs", async () => {
    await Promise.all(["chat", "terminal", "agent"].map(name => mkdir(join(homePath, name))));
    const engine = await createTestPGlite();
    const repository = new ChatRepository(engine.dialect);
    onTestFinished(async () => { await repository.release(); await repository.kysely.destroy(); });
    await repository.bootstrap();
    const manager = createProjectManager({ homePath, ownerDatabase: () => repository.kysely });
    const getPrincipal = () => ({ source: "jwt" as const, userId: ownerScope.id });
    const folderProject = { resolve: manager.ensureFolderProject, ownerId: ownerScope.id };
    const chat = createCanonicalChatRoutes({ service: createCanonicalChatService(repository), getPrincipal, folderProject });
    const post = (body: object) => ({
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const openedChat = await chat.request("/api/chats", post({ clientRequestId: "req_first_chat", folderPath: "chat" }));
    expect(openedChat.status).toBe(201);
    const chatProject = await manager.ensureFolderProject({ path: "chat", ownerScope });
    expect(chatProject.ok).toBe(true);
    if (!chatProject.ok) throw new Error("Missing Chat folder project");
    const opened = await openedChat.json();
    expect(opened).toMatchObject({ projectId: chatProject.project.id });
    const replay = await chat.request("/api/chats", post({ clientRequestId: "req_first_chat", folderPath: "chat/." }));
    expect(replay.status).toBe(201);
    expect(await replay.json()).toEqual(opened);
    const helper = createWorkspaceRoutes({ homePath, projectManager: manager, getOwnerScope: () => ownerScope });
    expect(await (await helper.request("/api/projects/folder-metadata?path=chat")).json()).toMatchObject({
      projectId: chatProject.project.id, tabs: expect.arrayContaining(["chats"]),
    });

    const ensureWorkspace = vi.fn(async ({ projectId }: { projectId: string }) => ({ projectId }));
    const runtime = { ensureWorkspace, listWorkspaces: async () => [] };
    const terminal = createTerminalWorkspaceRoutes({
      runtime: runtime as never, getPrincipal, terminalOwnerIds: [ownerScope.id], resolveFolderProject: manager.ensureFolderProject,
    });
    const ensured = await terminal.request("/workspaces/ensure", post({ folderPath: "terminal" }));
    expect(ensured.status).toBe(200);
    const terminalProject = await manager.ensureFolderProject({ path: "terminal", ownerScope });
    expect(terminalProject.ok).toBe(true);
    if (!terminalProject.ok) throw new Error("Missing terminal folder project");
    expect(ensureWorkspace).toHaveBeenCalledWith({ projectId: terminalProject.project.id });

    const run = vi.fn(async () => ({ started: true }));
    const agents = createTerminalAgentOrchestrationRoutes({
      agents: { run } as never, templates: {} as never, getPrincipal, terminalOwnerIds: [ownerScope.id],
      projectAdmission: createTerminalWorkspaceProjectAdmission({ runtime }),
      launchProjects: createLaunchProjects({
        homePath, ensureFolder: (path: string) => manager.ensureFolderProject({ path, ownerScope }),
      }),
    });
    const launched = await agents.request("/agents/run", post({ name: "Fixture", cwd: "agent", argv: ["fixture"] }));
    expect(launched.status).toBe(201);
    const agentProject = await manager.ensureFolderProject({ path: "agent", ownerScope });
    expect(agentProject.ok).toBe(true);
    if (!agentProject.ok) throw new Error("Missing agent folder project");
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ projectId: agentProject.project.id, cwd: "agent" }));
    expect((await manager.listManagedProjects({ ownerScope })).projects).toHaveLength(3);
  });


  it("reads legacy metadata without adopting the config, and uses that ID on first action", async () => {
    const folder = join(homePath, "projects", "legacy");
    await mkdir(folder, { recursive: true });
    const registry = createProjectRegistry({ homePath });
    const record = {
      id: "proj_legacy", name: "Legacy", slug: "legacy", kind: "folder", ownerScope, localPath: folder,
      addedAt: "2026-12-10T00:00:00Z", updatedAt: "2026-12-10T00:00:00Z",
    };
    await writeFile(registry.legacyConfigPath("legacy"), JSON.stringify(record));
    const db = new Kysely({ dialect: (await createTestPGlite()).dialect });
    onTestFinished(() => db.destroy());
    const manager = createProjectManager({ homePath, ownerDatabase: () => db });
    const app = createWorkspaceRoutes({ homePath, projectManager: manager, getOwnerScope: () => ownerScope });
    expect(await (await app.request("/api/projects/folder-metadata?path=projects/legacy")).json()).toMatchObject({
      projectSlug: "legacy", projectId: "proj_legacy",
    });
    await expect(access(registry.configPath("legacy"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await manager.ensureFolderProject({ path: "projects/legacy", ownerScope })).toMatchObject({
      ok: true, project: { id: "proj_legacy", slug: "legacy" },
    });
  });

  it("opens a real Board on an unregistered folder and saves tasks under the resolved project ID", async () => {
    await mkdir(join(homePath, "board"));
    const db = new Kysely<ProjectTaskDatabase>({ dialect: (await createTestPGlite()).dialect });
    onTestFinished(() => db.destroy());
    await bootstrapProjectTaskDatabase(db);
    const manager = createProjectManager({ homePath, ownerDatabase: () => db });
    const tasks = new ProjectTaskService({
      repository: new ProjectTaskRepository(db), comments: new ProjectTaskCommentRepository(db), projects: manager,
      members: async () => [], publish: async () => {},
      legacyTasks: { listTasks: async () => ({ ok: true, tasks: [], nextCursor: null }) },
    });
    const getOwnerScope = () => ownerScope;
    const app = new Hono().route("/", createWorkspaceRoutes({ homePath, projectManager: manager, getOwnerScope }))
      .route("/", createProjectTaskRoutes({ service: tasks, getOwnerScope }));
    const post = (body: object) => ({
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const folder = await app.request("/api/projects/folder-target", post({ path: "board" }));
    expect(folder.status).toBe(200);
    const { projectSlug, projectId } = await folder.json();
    const board = `/api/projects/${projectSlug}/tasks`;
    const created = await app.request(board, post({
      clientRequestId: "req_first_folder_task", title: "First task", status: "todo",
    }));
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ task: { projectId, title: "First task" } });
    expect(await (await app.request(board)).json()).toMatchObject({ tasks: [{ projectId, title: "First task" }] });
  });

});
