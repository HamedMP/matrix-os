import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Hono } from "hono";
import { createAgentsTestDb } from "./agents/support.js";
import { mountAgentOrchestration } from "../../packages/gateway/src/server/agents-routes.js";
import { afterEach, beforeEach, expect, it } from "vitest";
import { SpawnRequestSchema } from "@matrix-os/contracts/agents-orchestration";
import { createStudioSourceControl } from "../../packages/gateway/src/studio-source-control/git-repo.js";
import { createWorkspaceRoutes } from "../../packages/gateway/src/workspace-routes.js";
import { createTerminalAgentServices } from "../../packages/gateway/src/terminal-agent/services.js";

const exec = promisify(execFile);
const owner = "user_project_owner";
let home: string;
const closers: Array<() => Promise<void>> = [];
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "matrix-task-policy-")); });
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  await rm(home, { recursive: true, force: true });
});

function projects(user = owner) {
  const app = createWorkspaceRoutes({ homePath: home, getOwnerScope: () => ({ type: "user", id: user }) });
  return (path: string, method: string, data: unknown) => app.request(path, {
    method, headers: { "content-type": "application/json" }, body: JSON.stringify(data),
  });
}

function launcher(user = owner) {
  const folders: string[] = [];
  const runtime = {
    listWorkspaces: async () => [], listAgentStatuses: async () => [],
    terminateTab: async () => {}, ensureWorkspace: async () => ({ id: "tws_" + "0".repeat(32) }),
    createTab: async (_workspace: string, tab: { cwd: string; tabId: string }) => {
      folders.push(tab.cwd);
      return { id: tab.tabId, incarnation: "ti_" + "a".repeat(32), name: "Task" };
    },
  };
  const services = createTerminalAgentServices({
    runtime: runtime as never, terminalOwnerIds: [user], homePath: home,
    projectAdmission: { withProject: async (_owner, _project, _kind, run) => run() } as Parameters<typeof createTerminalAgentServices>[0]["projectAdmission"],
  });
  closers.push(() => services.close());
  return {
    services, folders,
    run: async (projectId: string, requestId: string, cwd = home, worktreePrepared?: true) => {
      await services.admitted.run({ projectId, requestId, ...(worktreePrepared ? { worktreePrepared } : {}), noParent: true, name: "Task", cwd });
      return folders.at(-1)!;
    },
  };
}

it.each([undefined, false, true])("creates a scratch project with an owner-authored empty main commit (worktreePerTask=%s)", async (worktreePerTask) => {
  await writeFile(join(home, ".gitconfig"), "[user]\n name = Project Owner\n email = owner@example.invalid\n[init]\n defaultBranch = custom\n");
  const request = projects();
  const body = { mode: "scratch", name: "Alpha", clientRequestId: "req_first_alpha", worktreePerTask };
  const created = await request("/api/projects", "POST", body);
  expect(created.status).toBe(201);
  const { project } = await created.json();
  const git = async (...args: string[]) => (await exec("git", args, { cwd: project.localPath })).stdout.trimEnd();
  expect(await createStudioSourceControl({ homePath: home }).status(project.localPath)).toMatchObject({
    branch: "main", hasRemote: false, files: [],
  });
  expect(project.defaultBranch).toBe("main");
  expect(await git("remote")).toBe("");
  const first = await git("rev-parse", "HEAD");
  expect(await git("rev-list", "--count", "HEAD")).toBe("1");
  expect(await git("ls-tree", "-r", "--name-only", "HEAD")).toBe("");
  expect(await git("log", "-1", "--format=%an <%ae> | %cn <%ce>")).toBe("Project Owner <owner@example.invalid> | Project Owner <owner@example.invalid>");
  expect((await request("/api/projects", "POST", body)).status).toBe(200);
  expect(await git("rev-parse", "HEAD")).toBe(first);
});

it("keeps a failed scratch name available for retry and uses the bootstrap identity in a fresh home", async () => {
  const request = projects();
  const body = { mode: "scratch", name: "Retry", clientRequestId: "req_init_retry" };
  const config = join(home, ".gitconfig");
  await writeFile(config, "[invalid config");
  const failed = await request("/api/projects", "POST", body);
  expect(failed.status).toBe(503);
  expect(await readdir(join(home, "projects"))).toEqual([]);

  await rm(config);
  const retry = await request("/api/projects", "POST", body);
  expect(retry.status).toBe(201);
  const { project } = await retry.json();
  const { stdout } = await exec("git", ["log", "-1", "--format=%an <%ae>"], { cwd: project.localPath });
  expect(stdout.trim()).toBe("Matrix <matrix@localhost>");
});

it("creates and edits the owner project policy, binding it to idempotent project creation", async () => {
  const request = projects();
  const body = { mode: "scratch", name: "Alpha", clientRequestId: "req_first_alpha", worktreePerTask: true };
  const created = await request("/api/projects", "POST", body);
  expect(created.status).toBe(201);
  expect(await created.json()).toMatchObject({ project: { worktreePerTask: true } });
  expect((await request("/api/projects", "POST", body)).status).toBe(200);
  expect((await request("/api/projects", "POST", { ...body, worktreePerTask: false })).status).toBe(409);
  expect((await projects("other")("/api/projects/alpha", "PATCH", { worktreePerTask: false })).status).toBe(404);
  expect((await request("/api/projects/alpha", "PATCH", { worktreePerTask: "yes" })).status).toBe(400);
  const updated = await request("/api/projects/alpha", "PATCH", { worktreePerTask: false });
  expect(await updated.json()).toMatchObject({ project: { worktreePerTask: false } });
});

it("launches distinct real branches for distinct project tasks and resumes the same checkout on retry", async () => {
  const request = projects();
  const created = await request("/api/projects", "POST", { mode: "scratch", name: "Alpha", worktreePerTask: true });
  const { project } = await created.json();
  const launches = launcher();
  const first = await launches.run("alpha", "req_task_one");
  expect(first).not.toBe(home);
  expect(first).not.toBe(project.localPath);
  await writeFile(join(first, "unfinished.txt"), "keep this edit");
  const second = await launches.run(project.id, "req_task_two");
  expect(await launches.run(project.id, "req_task_one")).toBe(first);
  const branch = async (cwd: string) => (await exec("git", ["branch", "--show-current"], { cwd })).stdout.trim();
  expect(await branch(first)).not.toBe(await branch(second));
  expect((await exec("git", ["status", "--short"], { cwd: second })).stdout).toBe("");
  expect((await exec("git", ["status", "--short"], { cwd: first })).stdout).toContain("unfinished.txt");
  const foreign = launcher("other");
  await expect(foreign.run(project.id, "req_foreign")).rejects.toThrow();
  expect(foreign.folders).toEqual([]);
  await request("/api/projects/alpha", "PATCH", { worktreePerTask: false });
  expect(await launches.run("alpha", "req_task_three")).toBe(project.localPath);
});

it("accepts the project identity returned by Create project as an Agents spawn target", async () => {
  const created = await projects()("/api/projects", "POST", { mode: "scratch", name: "Alpha" });
  const { project } = await created.json();
  expect(SpawnRequestSchema.safeParse({ name: "Task", projectId: project.id, clientRequestId: "req_first_task" }).success).toBe(true);
});

it("refuses a redirected managed worktrees directory before creating a checkout", async () => {
  const created = await projects()("/api/projects", "POST", { mode: "scratch", name: "Alpha", worktreePerTask: true });
  const { project } = await created.json();
  const unrelated = join(home, "unrelated");
  await mkdir(unrelated);
  await symlink(unrelated, join(home, "worktrees"));
  const launches = launcher();
  await expect(launches.run(project.id, "req_redirected")).rejects.toThrow();
  expect(await readdir(unrelated)).toEqual([]);
  expect(launches.folders).toEqual([]);
});

it("refuses a stale checkout and preserves an explicitly allocated race workspace", async () => {
  const created = await projects()("/api/projects", "POST", { mode: "scratch", name: "Alpha", worktreePerTask: true });
  const { project } = await created.json();
  const launches = launcher();
  const checkout = await launches.run("alpha", "req_stale");
  await exec("git", ["worktree", "remove", "--", checkout], { cwd: project.localPath });
  await expect(launches.run("alpha", "req_stale")).rejects.toMatchObject({ code: "conflict" });
  expect(launches.folders).toEqual([checkout]);
  const race = join(home, "race-checkout");
  await exec("git", ["worktree", "add", "-b", "race-one", "--", race], { cwd: project.localPath });
  expect(await launches.run("alpha", "req_race", race, true)).toBe(race);
});

it("replays a project-bound goal worker through the mounted spawn route without creating a second tab or checkout", async () => {
  const created = await projects()("/api/projects", "POST", { mode: "scratch", name: "Alpha", worktreePerTask: true });
  const { project } = await created.json();
  const launches = launcher();
  const fixture = await createAgentsTestDb();
  const app = new Hono();
  const mount = mountAgentOrchestration({
    app, upgradeWebSocket: (() => () => new Response(null)) as never, db: fixture.db, ownerIds: [owner],
    getPrincipal: () => ({ userId: owner, source: "jwt" }), env: { MATRIX_FLAGS: "all" }, homePath: home,
    terminalAgents: launches.services,
  });
  const spawn = () => app.request("/api/agents/spawn", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId: project.id, name: "Goal worker", harness: "shell", labels: { goal: "goal-a" }, clientRequestId: "req_goal_worker" }),
  });
  try {
    const first = await spawn();
    expect(first.status).toBe(200);
    const { node } = await first.json();
    expect(await (await spawn()).json()).toMatchObject({ node: { id: node.id }, replayed: true });
    expect(launches.folders).toHaveLength(1);
    expect((await exec("git", ["branch", "--show-current"], { cwd: launches.folders[0] })).stdout).toContain("matrix-task/");
  } finally {
    await mount.close();
    await fixture.close();
  }
});

it("starts a task from the empty custom folder that both New project hosts register after mkdir", async () => {
  const request = projects();
  await mkdir(join(home, "code"));
  const made = await request("/api/projects/mkdir", "POST", { name: "site", parent: "code", clientRequestId: "req_make_folder" });
  expect(made.status).toBe(201);
  const { path } = await made.json();
  const created = await request("/api/projects", "POST", { name: "Site", path, mode: "folder", worktreePerTask: true });
  expect(created.status).toBe(201);
  const { project } = await created.json();
  const checkout = await launcher().run(project.id, "req_custom_folder");
  expect(checkout).not.toBe(project.localPath);
  expect((await exec("git", ["rev-parse", "HEAD"], { cwd: checkout })).stdout).toBe((await exec("git", ["rev-parse", "HEAD"], { cwd: project.localPath })).stdout);
});

it("enables an empty legacy scratch project without importing a populated non-Git folder into Git", async () => {
  const request = projects();
  const created = await request("/api/projects", "POST", { name: "Old", mode: "scratch" });
  const { project } = await created.json();
  // Recreate the empty, uninitialized repository directory written by older gateways.
  await rm(join(project.localPath, ".git"), { recursive: true, force: true });
  expect((await request("/api/projects/old", "PATCH", { worktreePerTask: true })).status).toBe(200);
  expect(await launcher().run("old", "req_existing_scratch")).not.toBe(home);
  await mkdir(join(home, "original"));
  await writeFile(join(home, "original", "untracked"), "owner data");
  const imported = await request("/api/projects", "POST", { name: "Original", path: "original", mode: "folder", worktreePerTask: true });
  expect(imported.status).toBe(409);
  expect(await readdir(join(home, "original"))).toEqual(["untracked"]);
});
