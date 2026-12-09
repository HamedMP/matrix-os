import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectFenceError } from "../../../packages/gateway/src/collaboration/project-fence.js";
import { createProjectRegistry } from "../../../packages/gateway/src/project-registry.js";
import { createWorktreeManager } from "../../../packages/gateway/src/worktree-manager.js";
import { createTerminalAgentServices } from "../../../packages/gateway/src/terminal-agent/services.js";
import { createTerminalAgentOrchestrationRoutes } from "../../../packages/gateway/src/terminal-agent/agent-routes.js";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { createAgentsProjectTestsRoutes } from "../../../packages/gateway/src/agents/routes/project-tests.js";
import { defaultRaceGit, type RaceGit, type RaceWorktrees } from "../../../packages/gateway/src/agents/race/service.js";
import { createRaceWorktrees } from "../../../packages/gateway/src/agents/race/worktrees.js";
import { parseUnifiedDiff } from "../../../packages/gateway/src/agents/race/merge-hunks.js";
import { createProjectTestsService } from "../../../packages/gateway/src/agents/project-tests/service.js";
import type { SpawnRunner, TabRef } from "../../../packages/gateway/src/agents/spawn-service.js";
import type { TerminalEventFrame } from "../../../packages/gateway/src/terminal-agent/events.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const BASE = "a".repeat(40);
const MAIN_WORKSPACE = `tws_${"0".repeat(32)}`;
const PROJECT_WORKSPACE = `tws_${"1".repeat(32)}`;
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const gitIn = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV });
const settle = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
const exists = (path: string) => access(path).then(() => true, () => false);

/** A home with registered projects: `site` (managed checkout) and `notes` (a folder project elsewhere in the home). */
async function projectHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "ws4-review2-"));
  const registry = createProjectRegistry({ homePath: home });
  const record = (slug: string, localPath: string) => ({
    id: `proj_${slug}1`, slug, name: slug, localPath, addedAt: "2026-12-08T00:00:00.000Z", updatedAt: "2026-12-08T00:00:00.000Z",
    ownerScope: { type: "user" as const, id: "user_owner" },
  });
  await mkdir(join(home, "projects/site/repo/src"), { recursive: true });
  await mkdir(join(home, "worktrees/site/wt_0123456789abcdef"), { recursive: true });
  await mkdir(join(home, "code/notes/docs"), { recursive: true });
  await mkdir(join(home, "scratch"), { recursive: true });
  await registry.createConfig("site", record("site", join(home, "projects/site/repo")));
  await registry.createConfig("notes", { ...record("notes", join(home, "code/notes")), kind: "folder" as const });
  return home;
}

/**
 * The project fence as production has it: one queue per project that is not re-entrant, so a
 * second admission of the same project inside the first never returns.
 */
function queueingAdmission(fenced: Set<string>) {
  const calls: Array<{ projectId: string | undefined; kind: string }> = [];
  const tails = new Map<string, Promise<void>>();
  async function withProject<T>(_owner: string, projectId: string | undefined, kind: string, operation: () => Promise<T>): Promise<T> {
    calls.push({ projectId, kind });
    if (!projectId) return operation();
    const previous = tails.get(projectId) ?? Promise.resolve();
    let release!: () => void;
    tails.set(projectId, new Promise<void>((done) => { release = done; }));
    await previous;
    try {
      if (fenced.has(projectId)) throw new ProjectFenceError("fenced");
      return await operation();
    } finally {
      release();
    }
  }
  return { calls, withProject, withWorkspace: async <T>(_owner: string, _workspace: string, _kind: string, operation: () => Promise<T>) => operation() };
}

// Fault detected (Codex round 2, P0-3): a launch that names only a folder runs in a fenced or
// shared project, because admission looked at `projectId` alone.
describe("round 2 P0-3: the project fence follows the folder", () => {
  const roots: string[] = [];
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  async function terminalServices(fenced: string[] = [], readiness?: Promise<void>) {
    const home = await projectHome();
    roots.push(home);
    const created: Array<{ workspace: string; cwd: string }> = [];
    const ensured: Array<string | undefined> = [];
    const writes: string[] = [];
    const tabId = `tt_${"0".repeat(31)}1`;
    const runtime = {
      listWorkspaces: async () => readiness && created[0] ? [{
        id: PROJECT_WORKSPACE, scope: "project", projectId: "proj_site1",
        tabs: [{ id: tabId, name: "racer", cwd: created[0].cwd, status: "running", accessScope: "owner" }],
      }] : [],
      getSnapshot: async () => undefined,
      writeInput: async (_ref: TabRef, text: string) => { writes.push(text); },
      listAgentStatuses: async () => {
        if (!readiness || !created[0]) return [];
        await readiness;
        return [{ ref: { workspaceId: PROJECT_WORKSPACE, tabId }, status: "idle", reportedAt: new Date().toISOString() }];
      },
      ensureWorkspace: async (input: { projectId?: string } = {}) => { ensured.push(input.projectId); return { id: input.projectId ? PROJECT_WORKSPACE : MAIN_WORKSPACE }; },
      createTab: async (workspace: string, input: { cwd: string }) => { created.push({ workspace, cwd: input.cwd }); return { id: `tt_${String(created.length).padStart(32, "0")}`, incarnation: `ti_${"a".repeat(32)}` }; },
      terminateTab: async () => undefined,
    };
    const fencedProjects = new Set(fenced);
    const admission = queueingAdmission(fencedProjects);
    const built = createTerminalAgentServices({ runtime: runtime as never, homePath: home, terminalOwnerIds: ["user_owner"], projectAdmission: admission as never });
    closers.push(() => built.close());
    return { home, built, created, ensured, admission, fencedProjects, writes };
  }
  const launch = (cwd: string, projectId?: string) => ({ name: "racer", cwd, argv: ["claude"], noParent: true, ...(projectId ? { projectId } : {}) });

  it("a launch in a project's checkout, managed worktree or folder passes that project's admission and lands in its workspace", async () => {
    const { home, built, ensured, admission } = await terminalServices();
    await built.admitted.run(launch(join(home, "projects/site/repo/src")));
    await built.admitted.run(launch(join(home, "worktrees/site/wt_0123456789abcdef")));
    await built.admitted.run(launch(join(home, "code/notes/docs")));
    expect(admission.calls).toEqual([{ projectId: "proj_site1", kind: "run" }, { projectId: "proj_site1", kind: "run" }, { projectId: "proj_notes1", kind: "run" }]);
    // The tab lives in the project's workspace, so later sends and stops are fenced with it.
    expect(ensured).toEqual(["proj_site1", "proj_site1", "proj_notes1"]);
  });

  it("a fenced project refuses a folder-only launch; a folder outside every project still launches", async () => {
    const { home, built, created, admission } = await terminalServices(["proj_site1"]);
    await expect(built.admitted.run(launch(join(home, "worktrees/site/wt_0123456789abcdef")))).rejects.toBeInstanceOf(ProjectFenceError);
    await expect(built.admitted.run(launch(join(home, "projects/site/repo")))).rejects.toBeInstanceOf(ProjectFenceError);
    expect(created).toEqual([]);
    await built.admitted.run(launch(join(home, "scratch")));
    expect(created).toEqual([{ workspace: MAIN_WORKSPACE, cwd: join(home, "scratch") }]);
    expect(admission.calls.at(-1)).toEqual({ projectId: undefined, kind: "run" });
  });

  it("refuses a folder-only HTTP run in a fenced checkout", async () => {
    const { home, built, created, admission } = await terminalServices(["proj_site1"]);
    const app = new Hono();
    app.route("/api/terminal", createTerminalAgentOrchestrationRoutes({
      agents: built.agents, templates: built.templates,
      launchProjects: built.launchProjects,
      getPrincipal: () => ({ userId: "user_owner", source: "configured-container" }),
      terminalOwnerIds: ["user_owner"], projectAdmission: admission,
    }));
    const run = (cwd: string) => app.request("/api/terminal/agents/run", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(launch(cwd)),
    });
    expect((await run(join(home, "worktrees/site/wt_0123456789abcdef"))).status).toBe(409);
    expect(created).toEqual([]);
    expect((await run(join(home, "scratch"))).status).toBe(201);
    expect(created).toEqual([{ workspace: MAIN_WORKSPACE, cwd: join(home, "scratch") }]);
  });

  it("refuses a folder-only kernel terminal run in a fenced checkout", async () => {
    const { home, built, created } = await terminalServices(["proj_site1"]);
    await expect(built.kernelTools.run(launch(join(home, "worktrees/site/wt_0123456789abcdef")))).rejects.toBeInstanceOf(ProjectFenceError);
    expect(created).toEqual([]);
    await built.kernelTools.run(launch(join(home, "scratch")));
    expect(created).toEqual([{ workspace: MAIN_WORKSPACE, cwd: join(home, "scratch") }]);
  });

  it("keeps valid dot-prefixed directories inside a folder project's fence", async () => {
    const { home, built, created } = await terminalServices(["proj_notes1"]);
    const cwd = join(home, "code/notes/..drafts");
    await mkdir(cwd);
    await expect(built.admitted.run(launch(cwd))).rejects.toBeInstanceOf(ProjectFenceError);
    expect(created).toEqual([]);
  });

  it("a project named by slug is admitted under its registered id; a folder of another project is refused", async () => {
    const { home, built, created, admission } = await terminalServices();
    await built.admitted.run(launch(join(home, "projects/site/repo"), "site"));
    expect(admission.calls).toEqual([{ projectId: "proj_site1", kind: "run" }]);
    await expect(built.admitted.run(launch(join(home, "code/notes"), "site"))).rejects.toMatchObject({ code: "invalid_request" });
    expect(created).toHaveLength(1);
  });

  it("checks the project fence again before sending a delayed first task", async () => {
    const ready = deferred();
    const started = deferred();
    const { home, built, admission, fencedProjects, writes } = await terminalServices([], ready.promise);
    const running = built.admitted.run({
      ...launch(join(home, "projects/site/repo")), task: "Review the changes", onStarted: started.resolve,
    });
    try {
      await started.promise;
      await admission.withProject("user_owner", "proj_site1", "write", async () => { fencedProjects.add("proj_site1"); });
      ready.resolve();
      expect((await running).firstMessage).toEqual({ sent: false, reason: "failed" });
      expect(writes).toEqual([]);
    } finally {
      ready.resolve();
      await running;
    }
  });

  it("worktree operations and test runs are admitted by project and by folder", async () => {
    const { home, built, admission } = await terminalServices(["proj_notes1"]);
    expect(await built.admitted.forProject("site", "write", async () => "made")).toBe("made");
    expect(await built.admitted.forPath(join(home, "worktrees/site/wt_0123456789abcdef"), "run", async () => "ran")).toBe("ran");
    await expect(built.admitted.forPath(join(home, "code/notes"), "run", async () => "ran")).rejects.toBeInstanceOf(ProjectFenceError);
    expect(admission.calls).toEqual([{ projectId: "proj_site1", kind: "write" }, { projectId: "proj_site1", kind: "run" }, { projectId: "proj_notes1", kind: "run" }]);
  });

  it("the kernel's spawn, already inside the project's admission, launches instead of waiting on itself", async () => {
    const { home, built } = await terminalServices();
    built.setOrchestration({
      spawn: async (input: { projectId?: string }) => {
        await built.admitted.run(launch(join(home, "projects/site/repo"), input.projectId));
        return { nodeId: "n1" };
      },
    } as never);
    const spawned = built.kernelTools.orchestration!.spawn({ name: "x", projectId: "proj_site1" } as never);
    const outcome = await Promise.race([spawned.then(() => "launched"), settle(1_500).then(() => "stuck")]);
    expect(outcome).toBe("launched");
  });
});

describe("round 2: races", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let clock: number | null;
  let created: string[];
  let createdBases: Array<string | undefined>;
  let removed: string[];
  let launches: number;
  let stopped: TabRef[];
  let spawnGate: Promise<void> | null;
  let codexSpawnGate: Promise<void> | null;
  let testAdmission: (() => Promise<void>) | null;
  let headGate: ((path: string) => Promise<void>) | null;
  let snapshot: "clean" | "saved" | "failed" | "uncaptured";
  let beforeNumstat: (() => Promise<void>) | null;
  let testRunGate: Promise<void> | null;
  let testRuns: string[];
  let fencedProjects: Set<string>;
  let admissions: Array<{ project: string; kind: string }>;
  let send: ((frame: TerminalEventFrame) => void) | null;

  async function boot(options: { admission?: boolean; events?: boolean; movingBase?: boolean } = {}) {
    let tab = 0;
    const checkoutCommits = new Map<string, string>();
    const runner: SpawnRunner = {
      async run(input) {
        if (spawnGate) await spawnGate;
        if (input.argv?.[0] === "codex") await codexSpawnGate;
        launches += 1;
        tab += 1;
        const ref = { workspaceId: "w1", tabId: `r${tab}` };
        input.onStarted?.({ ref, tab: { name: input.name } });
        return { ref };
      },
    };
    const worktrees: RaceWorktrees = {
      async create(input) {
        created.push(input.branch);
        createdBases.push(input.baseRef);
        const path = `/home/matrix/worktrees/site/${created.length}`;
        if (options.movingBase) checkoutCommits.set(path, input.baseRef === BASE || created.length === 1 ? BASE : "2".repeat(40));
        return { ok: true, id: `wt_${created.length}`.padEnd(16, "x"), path };
      },
      async remove(input) {
        removed.push(input.worktreeId);
        return true;
      },
    };
    const git: RaceGit = {
      headCommit: async (path) => { await headGate?.(path); return checkoutCommits.get(path) ?? BASE; },
      numstat: async () => {
        await beforeNumstat?.();
        return { files: 1, additions: 5, deletions: 0 };
      },
      snapshot: async () => snapshot,
    };
    const hub = { subscribe: (subscriber: { send(frame: TerminalEventFrame): void }) => { send = subscriber.send; return { touch() {}, close() {}, markSeen: () => false }; } };
    services = await createAgentOrchestrationServices({
      db: fixture.db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix", worktrees, git, watchdogAutostart: false,
      terminate: async (ref) => { stopped.push(ref); },
      testRunner: async (input) => {
        testRuns.push(input.cwd);
        if (testRunGate) await testRunGate;
        return { exitCode: 0, timedOut: false, counts: { passed: 3, total: 3 } };
      },
      now: () => (clock === null ? new Date() : new Date(clock)),
      ...(options.events ? { terminalEvents: hub as never } : {}),
      ...(options.admission ? { projectAdmission: {
        async forProject<T>(project: string, kind: "write" | "run", operation: () => Promise<T>) {
          admissions.push({ project, kind });
          if (fencedProjects.has(project)) throw new ProjectFenceError("fenced");
          if (kind === "run") await testAdmission?.();
          return operation();
        },
        async forPath<T>(_path: string, _kind: "write" | "run", operation: () => Promise<T>) { return operation(); },
      } } : {}),
    });
  }
  const createRace = async (body: Record<string, unknown> = {}) => (await services.races.create(OWNER, {
    projectId: "site", task: "make the sidebar faster", entries: [{ harness: "claude" }, { harness: "codex" }],
    clientRequestId: `race-${Math.random().toString(16).slice(2, 12)}`, ...body,
  } as never)).race;
  const entryRows = (raceId: string) => fixture.db.selectFrom("agent_race_entries").selectAll().where("race_id", "=", raceId).orderBy("position").execute();

  beforeEach(async () => {
    clock = null;
    created = [];
    createdBases = [];
    removed = [];
    launches = 0;
    stopped = [];
    spawnGate = null;
    codexSpawnGate = null;
    testAdmission = null;
    headGate = null;
    snapshot = "clean";
    beforeNumstat = null;
    testRunGate = null;
    testRuns = [];
    fencedProjects = new Set();
    admissions = [];
    send = null;
    fixture = await createAgentsTestDb();
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  describe("P0-3: worktrees and race tests pass the project fence", () => {
    it("a fenced project gets no worktree and no racer", async () => {
      fencedProjects.add("site");
      await boot({ admission: true });
      const race = await createRace();
      await settle(80);
      expect(created).toEqual([]);
      expect(launches).toBe(0);
      expect((await entryRows(race.id)).map((row) => [row.state, row.failure])).toEqual([["failed", "worktree"], ["failed", "worktree"]]);
      expect(admissions).toEqual([{ project: "site", kind: "write" }, { project: "site", kind: "write" }]);
    });

    it("a project fenced after the racers finished runs no test command and keeps the losers' worktrees", async () => {
      clock = Date.parse("2026-12-08T10:00:00.000Z");
      await boot({ admission: true });
      const race = await createRace({ testCommand: "pnpm test" });
      await settle(80);
      fencedProjects.add("site");
      const rows = await entryRows(race.id);
      for (const row of rows) await services.nodes.track(OWNER, { ref: { workspaceId: row.workspace_id!, tabId: row.tab_id! }, state: "finished", exitCode: 0 });
      await services.races.advance();
      await settle();
      await services.races.advance();
      expect(testRuns).toEqual([]);
      // The refusal is recorded as a run that could not start, so the sweep does not retry it forever.
      const current = await services.races.get(OWNER, race.id);
      expect(current.entries.map((entry) => [entry.metrics.testsRan, entry.metrics.testsExitCode])).toEqual([[true, null], [true, null]]);
      await services.races.pick(OWNER, race.id, { entryId: current.entries[0]!.id, baseRevision: current.revision, confirmNoTests: true });
      clock += 6_000;
      await services.races.advance();
      expect(removed).toEqual([]);
      expect((await services.races.get(OWNER, race.id)).entries[1]!.worktreeState).toBe("kept");
    });
  });

  describe("P0-4: a pick never removes a worktree that still holds uncaptured files", () => {
    it("keeps the loser's worktree when the snapshot left files behind", async () => {
      clock = Date.parse("2026-12-08T10:00:00.000Z");
      await boot();
      const race = await createRace();
      await settle(80);
      const current = await services.races.get(OWNER, race.id);
      await services.races.pick(OWNER, race.id, { entryId: current.entries[0]!.id, baseRevision: current.revision, confirmNoTests: true });
      snapshot = "uncaptured";
      clock += 6_000;
      await services.races.advance();
      expect(removed).toEqual([]);
      expect((await services.races.get(OWNER, race.id)).entries[1]!.worktreeState).toBe("kept");
    });

    it("a racer's worktree is removed without force; only the scratch merge worktree may be forced", async () => {
      const calls: Array<Record<string, unknown>> = [];
      const worktrees = createRaceWorktrees({ manager: {
        createWorktree: async () => ({ ok: false }),
        deleteWorktree: async (input) => { calls.push(input); return { ok: true }; },
      } });
      await worktrees.remove!({ projectSlug: "site", worktreeId: "wt_0123456789abcdef" });
      await worktrees.remove!({ projectSlug: "site", worktreeId: "wt_fedcba9876543210", discardChanges: true });
      expect(calls).toEqual([
        { projectSlug: "site", worktreeId: "wt_0123456789abcdef", confirmDirtyDelete: false, neverForce: true },
        { projectSlug: "site", worktreeId: "wt_fedcba9876543210", confirmDirtyDelete: true },
      ]);
    });
  });

  it("accepts Undo with the Pick revision when a loser fails afterward", async () => {
    await boot();
    const race = await createRace();
    await vi.waitFor(async () => expect((await entryRows(race.id)).map((row) => row.state)).toEqual(["running", "running"]));
    const [winner, loser] = await entryRows(race.id);
    const picked = await services.races.pick(OWNER, race.id, { entryId: winner!.id, baseRevision: race.revision, confirmNoTests: true });
    await services.nodes.track(OWNER, { ref: { workspaceId: loser!.workspace_id!, tabId: loser!.tab_id! }, state: "finished", exitCode: 17 });
    await services.races.advance();
    await expect(services.races.unpick(OWNER, race.id, picked.revision)).resolves.toMatchObject({
      state: "finished", winnerEntryId: null, entries: [expect.anything(), { id: loser!.id, state: "failed" }],
    });
  });

  it("rejects a stale Pick when the selected racer fails before the write", async () => {
    await boot();
    const race = await createRace();
    await vi.waitFor(async () => expect((await entryRows(race.id)).map((row) => row.state)).toEqual(["running", "running"]));
    const [first] = await entryRows(race.id);
    await services.nodes.track(OWNER, { ref: { workspaceId: first!.workspace_id!, tabId: first!.tab_id! }, state: "finished", exitCode: 17 });
    const transaction = fixture.db.transaction.bind(fixture.db);
    const intercept = vi.spyOn(fixture.db, "transaction").mockImplementationOnce(() => {
      const builder = transaction();
      const execute = builder.execute.bind(builder);
      vi.spyOn(builder, "execute").mockImplementationOnce(async (callback) => {
        await services.races.advance();
        return execute(callback);
      });
      return builder;
    });
    try {
      await expect(services.races.pick(OWNER, race.id, { entryId: first!.id, baseRevision: race.revision, confirmNoTests: true }))
        .rejects.toMatchObject({ code: "stale_revision" });
      const current = await services.races.get(OWNER, race.id);
      expect(current.state).toBe("running");
      expect(current.entries[0]!.state).toBe("failed");
    } finally {
      intercept.mockRestore();
    }
  });

  it("keeps a losing checkout while its claimed launch is still starting", async () => {
    clock = Date.parse("2026-12-08T10:00:00Z");
    await boot();
    const starting = deferred();
    codexSpawnGate = starting.promise;
    try {
      const race = await createRace();
      await vi.waitFor(async () => {
        const [winner, loser] = await entryRows(race.id);
        expect(winner?.state).toBe("running");
        expect(loser).toMatchObject({ state: "pending", node_id: null, launch_claimed_at: expect.any(Date) });
      });
      await services.races.pick(OWNER, race.id, { entryId: race.entries[0]!.id, baseRevision: race.revision, confirmNoTests: true });
      clock += 6_000;
      await services.races.advance();
      expect(removed).toEqual([]);
    } finally {
      starting.resolve();
    }
  });

  it("does not start tests from a sweep resumed after Cancel", async () => {
    await boot();
    const race = await createRace({ testCommand: "pnpm test" });
    await vi.waitFor(async () => expect((await entryRows(race.id)).map((row) => row.state)).toEqual(["running", "running"]));
    const [first, second] = await entryRows(race.id);
    await services.nodes.track(OWNER, { ref: { workspaceId: first!.workspace_id!, tabId: first!.tab_id! }, state: "finished", exitCode: 17 });
    await services.nodes.track(OWNER, { ref: { workspaceId: second!.workspace_id!, tabId: second!.tab_id! }, state: "finished", exitCode: 0 });
    const paused = deferred();
    const resume = deferred();
    beforeNumstat = () => { paused.resolve(); return resume.promise; };
    const sweep = services.races.advance();
    try {
      await paused.promise;
      const current = (await services.races.list(OWNER)).find(({ id }) => id === race.id)!;
      expect((await services.races.cancel(OWNER, race.id, current.revision)).state).toBe("cancelled");
    } finally {
      resume.resolve();
      await sweep;
    }
    expect(testRuns).toEqual([]);
  });

  it("retries saving a completed race test without running its command again", async () => {
    await boot();
    const race = await createRace({ testCommand: "pnpm test" });
    await vi.waitFor(async () => expect((await entryRows(race.id)).map((row) => row.state)).toEqual(["running", "running"]));
    const [entry] = await entryRows(race.id);
    await sql`CREATE FUNCTION refuse_race_test_result() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'temporarily unavailable'; END; $$`.execute(fixture.db);
    await sql`CREATE TRIGGER refuse_race_test_result BEFORE UPDATE OF tests_finished_at ON agent_race_entries
      FOR EACH ROW EXECUTE FUNCTION refuse_race_test_result()`.execute(fixture.db);
    const warned = vi.spyOn(console, "warn");
    try {
      await services.nodes.track(OWNER, { ref: { workspaceId: entry!.workspace_id!, tabId: entry!.tab_id! }, state: "finished", exitCode: 0 });
      await services.races.advance();
      await vi.waitFor(() => expect(warned).toHaveBeenCalledWith("[agents] race tests failed:", expect.any(String)));
      expect((await entryRows(race.id))[0]!.tests_finished_at).toBeNull();
      await sql`DROP TRIGGER refuse_race_test_result ON agent_race_entries`.execute(fixture.db);
      await services.races.advance();
      await vi.waitFor(async () => expect((await entryRows(race.id))[0]).toMatchObject({ tests_passed: 3, tests_total: 3 }));
      expect(testRuns).toEqual([entry!.worktree_path]);
    } finally {
      warned.mockRestore();
    }
  });

  it("keeps the launched test's result when admission loses its transaction", async () => {
    await boot();
    const race = await createRace({ testCommand: "pnpm test" });
    await vi.waitFor(async () => expect((await entryRows(race.id)).map((row) => row.state)).toEqual(["running", "running"]));
    const [entry] = await entryRows(race.id);
    await fixture.db.updateTable("agent_race_entries").set({ state: "done", finished_at: new Date() }).where("id", "=", entry!.id).execute();

    const run = deferred();
    testRunGate = run.promise;
    const transaction = fixture.db.transaction.bind(fixture.db);
    const intercept = vi.spyOn(fixture.db, "transaction").mockImplementationOnce(() => {
      const builder = transaction();
      const execute = builder.execute.bind(builder);
      vi.spyOn(builder, "execute").mockImplementationOnce((callback) => execute(async (trx) => {
        await callback(trx);
        throw new Error("admission transaction lost after process start");
      }));
      return builder;
    });
    try {
      await services.races.advance();
      expect(testRuns).toEqual([entry!.worktree_path]);
      run.resolve();
      await vi.waitFor(async () => expect((await entryRows(race.id))[0]).toMatchObject({ tests_passed: 3, tests_total: 3, tests_exit_code: 0 }));
      expect(testRuns).toEqual([entry!.worktree_path]);
    } finally {
      intercept.mockRestore();
      run.resolve();
    }
  });

  it("does not start a race test cancelled while queued for admission", async () => {
    await boot({ admission: true });
    const admission = deferred();
    const queued = deferred();
    testAdmission = () => { queued.resolve(); return admission.promise; };
    const race = await createRace({ testCommand: "pnpm test" });
    await vi.waitFor(async () => expect((await entryRows(race.id)).map((row) => row.state)).toEqual(["running", "running"]));
    const [entry] = await entryRows(race.id);
    await services.nodes.track(OWNER, { ref: { workspaceId: entry!.workspace_id!, tabId: entry!.tab_id! }, state: "finished", exitCode: 0 });
    await services.races.advance();
    await queued.promise;
    const abort = vi.spyOn(AbortController.prototype, "abort");
    const cancelled = services.races.cancel(OWNER, race.id, race.revision);
    try {
      await vi.waitFor(() => expect(abort).toHaveBeenCalled());
      admission.resolve();
      await cancelled;
      expect(testRuns).toEqual([]);
    } finally {
      abort.mockRestore();
      admission.resolve();
      await cancelled;
    }
  });

  it("starts every racer at the first checkout's commit even after the base branch advances", async () => {
    await boot({ movingBase: true });
    const race = await createRace({ baseRef: "main" });
    await vi.waitFor(async () => expect((await entryRows(race.id)).map((row) => row.state)).toEqual(["running", "running"]));

    expect(createdBases).toEqual(["main", BASE]);
    expect((await services.races.get(OWNER, race.id)).baseCommit).toBe(BASE);
  });

  it.each([
    { column: "base_commit", failure: "worktree" },
    { column: "launch_claimed_at", failure: "spawn" },
  ])("settles a launch when saving $column fails before the terminal starts", async ({ column, failure }) => {
    await boot();
    await sql`CREATE FUNCTION refuse_race_write() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'temporarily unavailable'; END; $$`.execute(fixture.db);
    if (column === "base_commit") {
      await sql`CREATE SEQUENCE race_launch_attempts`.execute(fixture.db);
      await sql`CREATE FUNCTION refuse_first_race_base() RETURNS trigger LANGUAGE plpgsql
        AS $$ BEGIN
          IF nextval('race_launch_attempts') = 1 THEN RAISE EXCEPTION 'temporarily unavailable'; END IF;
          RETURN NEW;
        END; $$`.execute(fixture.db);
      await sql`CREATE TRIGGER refuse_first_race_launch BEFORE UPDATE OF base_commit ON agent_races
        FOR EACH ROW EXECUTE FUNCTION refuse_first_race_base()`.execute(fixture.db);
    } else {
      await sql`CREATE TRIGGER refuse_first_race_launch BEFORE UPDATE OF launch_claimed_at ON agent_race_entries
        FOR EACH ROW WHEN (NEW.position = 0) EXECUTE FUNCTION refuse_race_write()`.execute(fixture.db);
    }
    // The database also loses the first attempt to store the failed launch's outcome.
    await sql`CREATE TRIGGER refuse_first_race_failure BEFORE UPDATE OF state ON agent_race_entries
      FOR EACH ROW WHEN (NEW.state = 'failed' AND NEW.position = 0) EXECUTE FUNCTION refuse_race_write()`.execute(fixture.db);

    // PGlite has one connection. Hold the second claim while the first transaction rolls back.
    const secondCheckout = deferred();
    headGate = (path) => path.endsWith("/2") ? secondCheckout.promise : Promise.resolve();
    const warned = vi.spyOn(console, "warn");
    try {
      const race = await createRace();
      await vi.waitFor(() => expect(warned).toHaveBeenCalledWith("[agents] race launch failure not saved:", expect.any(String)));
      expect((await entryRows(race.id))[0]?.state).toBe("pending");
      await sql`DROP TRIGGER refuse_first_race_failure ON agent_race_entries`.execute(fixture.db);
      await services.races.advance();
      const [failed] = await entryRows(race.id);
      expect(failed).toMatchObject({ state: "failed", failure, node_id: null,
        worktree_id: expect.any(String), worktree_path: "/home/matrix/worktrees/site/1", cleanup: "kept" });

      secondCheckout.resolve();
      await vi.waitFor(async () => expect((await entryRows(race.id))[1]?.state).toBe("running"));
      const [, running] = await entryRows(race.id);
      expect(launches).toBe(1);
      await services.nodes.track(OWNER, { ref: { workspaceId: running!.workspace_id!, tabId: running!.tab_id! }, state: "finished", exitCode: 0 });
      await services.races.advance();
      await expect(services.races.get(OWNER, race.id)).resolves.toMatchObject({ state: "finished" });
    } finally {
      secondCheckout.resolve();
      warned.mockRestore();
    }
  });

  it("a paused detail read does not run a test that the sweep already finished", async () => {
    await boot();
    const race = await createRace({ testCommand: "pnpm test" });
    await vi.waitFor(async () => expect((await entryRows(race.id)).map((row) => row.state)).toEqual(["running", "running"]));
    const [, finished] = await entryRows(race.id);
    await fixture.db.updateTable("agent_race_entries").set({ state: "done", finished_at: new Date() }).where("id", "=", finished!.id).execute();

    // The detail read captured the second entry before the sweep began its tests.
    const paused = deferred();
    const resume = deferred();
    beforeNumstat = () => { paused.resolve(); return resume.promise; };
    const staleView = services.races.get(OWNER, race.id);
    try {
      await paused.promise;
      await services.races.advance();
      await vi.waitFor(async () => expect((await entryRows(race.id))[1]!.tests_finished_at).not.toBeNull());
      expect(testRuns).toEqual([finished!.worktree_path]);
    } finally {
      resume.resolve();
      await staleView;
    }
    expect(testRuns).toEqual([finished!.worktree_path]);
  });

  describe("P1-1: cancel and launch share a claim", () => {
    it("a race cancelled while a racer's base commit is being read starts no agent after cancel returns", async () => {
      await boot();
      const gate = deferred();
      headGate = () => gate.promise;
      const race = await createRace();
      await settle(80);
      const cancelled = await services.races.cancel(OWNER, race.id, race.revision);
      expect(cancelled.state).toBe("cancelled");
      gate.resolve();
      await settle(150);
      expect(launches).toBe(0);
      expect(stopped).toEqual([]);
      expect((await entryRows(race.id)).map((row) => [row.state, row.launch_claimed_at])).toEqual([["pending", null], ["pending", null]]);
    });

    it("cancel waits for a launch that already holds its claim and reports only once that agent is stopped", async () => {
      await boot();
      const gate = deferred();
      spawnGate = gate.promise;
      const race = await createRace();
      await settle(80);
      // Both entries hold a launch claim, saved before any terminal starts.
      expect((await entryRows(race.id)).every((row) => row.launch_claimed_at !== null && row.worktree_id !== null)).toBe(true);
      let returned = false;
      const cancelling = services.races.cancel(OWNER, race.id, race.revision).then((result) => { returned = true; return result; });
      await settle(150);
      expect(returned).toBe(false);
      gate.resolve();
      expect((await cancelling).state).toBe("cancelled");
      // By the time cancel answers, every racer that started is stopped: nothing launches afterwards.
      expect(launches).toBe(2);
      expect(stopped.map((ref) => ref.tabId).sort()).toEqual(["r1", "r2"]);
      await settle(100);
      expect(launches).toBe(2);
      expect(stopped).toHaveLength(2);
    });
  });

  describe("P1-2: a failed racer is failed", () => {
    const tabFacts = (tabId: string, extra: Record<string, unknown> = {}) => ({ ref: { workspaceId: "w1", tabId }, name: "claude · race", cwd: "/home/matrix", state: "live" as const, ...extra });

    it("terminal event → node → race: an agent tab that exits 17 fails its entry and runs no tests", async () => {
      await boot({ events: true });
      const race = await createRace({ testCommand: "pnpm test" });
      await settle(80);
      const [first, second] = await entryRows(race.id);
      send!({ type: "snapshot", seq: 1, tabs: [tabFacts(first!.tab_id!), tabFacts(second!.tab_id!)] } as never);
      // The tab reported a status before it ended (the case that lost the exit code).
      send!({ type: "event", seq: 2, event: { kind: "status", ref: { workspaceId: "w1", tabId: first!.tab_id! }, status: "working" } } as never);
      send!({ type: "event", seq: 3, event: { kind: "finished", ref: { workspaceId: "w1", tabId: first!.tab_id! }, exitCode: 17 } } as never);
      send!({ type: "event", seq: 4, event: { kind: "finished", ref: { workspaceId: "w1", tabId: second!.tab_id! }, exitCode: 0 } } as never);
      await settle(150);
      const node = await fixture.db.selectFrom("agent_nodes").select(["state", "exit_code"]).where("id", "=", first!.node_id!).executeTakeFirstOrThrow();
      expect(node).toEqual({ state: "finished", exit_code: 17 });
      await services.races.advance();
      await settle();
      const current = await services.races.get(OWNER, race.id);
      expect(current.entries.map((entry) => [entry.state, entry.failure])).toEqual([["failed", "exit"], ["done", null]]);
      expect(testRuns).toEqual([second!.worktree_path]);
    });

    it("a startup snapshot of a tab that ended while the gateway was down finishes its node with the exit code", async () => {
      await boot({ events: true });
      const race = await createRace();
      await settle(80);
      const [first] = await entryRows(race.id);
      send!({ type: "snapshot", seq: 1, tabs: [tabFacts(first!.tab_id!, { state: "finished", exitCode: 3 })] } as never);
      await settle(150);
      const node = await fixture.db.selectFrom("agent_nodes").select(["state", "exit_code"]).where("id", "=", first!.node_id!).executeTakeFirstOrThrow();
      expect(node).toEqual({ state: "finished", exit_code: 3 });
      await services.races.advance();
      expect((await services.races.get(OWNER, race.id)).entries[0]).toMatchObject({ state: "failed", failure: "exit" });
    });

    it("after a restart a pending racer whose launch was saved runs on; one that never launched fails", async () => {
      await boot();
      const race = await createRace();
      await settle(80);
      const [first, second] = await entryRows(race.id);
      // A crash after the agent started but before the entry was marked running, and one before any launch.
      await fixture.db.updateTable("agent_race_entries").set({ state: "pending", node_id: null, workspace_id: null, tab_id: null, started_at: null }).where("id", "=", first!.id).execute();
      await fixture.db.updateTable("agent_race_entries").set({ state: "pending", node_id: null, workspace_id: null, tab_id: null, started_at: null, launch_claimed_at: null, worktree_id: null, worktree_path: null }).where("id", "=", second!.id).execute();
      await services.close();
      await boot();
      const rows = await entryRows(race.id);
      expect(rows.map((row) => [row.state, row.failure, row.node_id, row.tab_id])).toEqual([
        ["running", null, first!.node_id, first!.tab_id],
        ["failed", "crash", null, null],
      ]);
      // The recovered racer still has its worktree, so its diff and cleanup work.
      expect(rows[0]!.worktree_path).toBe(first!.worktree_path);
    });

    it("keeps a peer gateway's live launch pending while it waits for its terminal", async () => {
      await boot();
      const peer = services;
      await boot();
      const gate = deferred();
      spawnGate = gate.promise;
      try {
        const race = await createRace();
        await vi.waitFor(async () => expect((await entryRows(race.id)).every((row) => row.launch_claimed_at !== null)).toBe(true));
        await peer.races.advance();
        expect((await entryRows(race.id)).map((row) => row.state)).toEqual(["pending", "pending"]);
        gate.resolve();
        await vi.waitFor(async () => expect((await entryRows(race.id)).map((row) => row.state)).toEqual(["running", "running"]));
        expect(stopped).toEqual([]);
      } finally {
        gate.resolve();
        await peer.close();
      }
    });

    it("recovers an interrupted live race launch during the next sweep without restarting", async () => {
      await boot();
      const race = await createRace();
      await vi.waitFor(async () => expect((await entryRows(race.id)).map((row) => row.state)).toEqual(["running", "running"]));
      const [interrupted] = await entryRows(race.id);
      // The terminal spawn committed, but its registration on the race entry did not.
      await fixture.db.updateTable("agent_race_entries")
        .set({ state: "pending", node_id: null, workspace_id: null, tab_id: null, started_at: null })
        .where("id", "=", interrupted!.id).execute();
      await services.races.advance();
      expect((await entryRows(race.id))[0]).toMatchObject({
        state: "running", node_id: interrupted!.node_id, worktree_path: interrupted!.worktree_path,
      });
    });

    it("after a restart a racer launched for a race that was cancelled meanwhile is stopped", async () => {
      await boot();
      const race = await createRace();
      await settle(80);
      const [first] = await entryRows(race.id);
      await fixture.db.updateTable("agent_race_entries").set({ state: "pending", node_id: null, workspace_id: null, tab_id: null, started_at: null }).where("id", "=", first!.id).execute();
      await fixture.db.updateTable("agent_races").set({ state: "cancelled" }).where("id", "=", race.id).execute();
      await services.close();
      stopped = [];
      await boot();
      expect(stopped.map((ref) => ref.tabId)).toEqual([first!.tab_id]);
      const [row] = await entryRows(race.id);
      expect([row!.state, row!.node_id]).toEqual(["failed", first!.node_id]);
      expect(await services.races.reconcile(OWNER)).toBe(0);
      expect(stopped.map((ref) => ref.tabId)).toEqual([first!.tab_id]);
    });

    it("recovers a running race even when old cancelled launch claims fill the first page", async () => {
      await boot();
      const recent = await createRace();
      await vi.waitFor(async () => expect((await entryRows(recent.id)).map((row) => row.state)).toEqual(["running", "running"]));
      const [interrupted] = await entryRows(recent.id);
      await services.close();
      await fixture.db.updateTable("agent_race_entries").set({ state: "pending", node_id: null, workspace_id: null, tab_id: null, started_at: null })
        .where("id", "=", interrupted!.id).execute();

      const old = new Date("2026-01-01T10:00:00Z");
      await fixture.db.transaction().execute(async (trx) => {
        const cancelled = await trx.insertInto("agent_races").values(Array.from({ length: 51 }, (_, index) => ({
          id: randomUUID(), owner_id: OWNER, client_request_id: `old-race-${index}`, project_id: "site", task: "old race",
          base_ref: "main", base_commit: BASE, test_command: null, state: "cancelled", winner_entry_id: null,
          revision: 2, created_at: old, finished_at: old,
        }))).returning("id").execute();
        await trx.insertInto("agent_race_entries").values(cancelled.flatMap(({ id }) => ["claude", "codex", "pi", "opencode"].map((harness, position) => ({
          id: randomUUID(), race_id: id, position, harness, model: null, computer_id: null, branch: `race/${id.slice(0, 6)}/${harness}`,
          worktree_id: `wt_${randomUUID().replaceAll("-", "").slice(0, 16)}`, worktree_path: `/home/matrix/worktrees/site/${id}-${position}`,
          node_id: null, workspace_id: null, tab_id: null, state: "pending", failure: null, launch_claimed_at: old,
          started_at: null, finished_at: null, cost_usd: null, tokens: null, tests_passed: null, tests_total: null,
          files_changed: null, additions: null, deletions: null,
        })))).execute();
      });
      await boot();
      expect((await entryRows(recent.id))[0]).toMatchObject({ state: "running", node_id: interrupted!.node_id });
    });
  });
});

describe("round 2: race git (real repository)", () => {
  let dir: string;
  const git = (...args: string[]) => gitIn(dir, ...args);
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ws4-review2-git-"));
    git("init", "-q");
    await writeFile(join(dir, ".gitignore"), "*.local\nbuild/\n");
    await writeFile(join(dir, "a.txt"), "one\ntwo\n");
    git("add", ".");
    git("commit", "-qm", "base");
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it("P0-4: a snapshot reports the ignored files it cannot save instead of calling the worktree clean", async () => {
    expect(await defaultRaceGit.snapshot!(dir)).toBe("clean");
    await writeFile(join(dir, "secrets.local"), "API_KEY=only-copy\n");
    expect(await defaultRaceGit.snapshot!(dir)).toBe("uncaptured");
    await writeFile(join(dir, "untracked.txt"), "keep me\n");
    await mkdir(join(dir, "build"));
    await writeFile(join(dir, "build/out.bin"), "artifact");
    // Tracked and untracked work is still committed; the ignored files keep the worktree.
    expect(await defaultRaceGit.snapshot!(dir)).toBe("uncaptured");
    expect(git("show", "--stat", "--format=%s", "HEAD")).toMatch(/uncommitted work[\s\S]*untracked\.txt/);
    expect(await readFile(join(dir, "secrets.local"), "utf8")).toBe("API_KEY=only-copy\n");
  });

  it("P2: totals and the comparison come from the same diff, new files included", async () => {
    const base = (await defaultRaceGit.headCommit(dir))!;
    await mkdir(join(dir, "src"));
    await writeFile(join(dir, "src/new.ts"), "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n");
    const onlyNew = parseUnifiedDiff((await defaultRaceGit.diff!(dir, base))!);
    expect(onlyNew.map((file) => [file.path, file.hunks.map((hunk) => hunk.additions)])).toEqual([["src/new.ts", [3]]]);
    expect(onlyNew[0]!.header).toContain("new file mode");
    expect(await defaultRaceGit.numstat(dir, base)).toEqual({ files: 1, additions: 3, deletions: 0 });

    await writeFile(join(dir, "a.txt"), "one\nthree\n");
    await writeFile(join(dir, "blob.bin"), Buffer.from([0, 1, 2, 0, 255]));
    const files = parseUnifiedDiff((await defaultRaceGit.diff!(dir, base))!);
    // Whatever the comparison cannot show (a binary file) is not counted either.
    expect(files.map((file) => file.path).sort()).toEqual(["a.txt", "src/new.ts"]);
    const stat = await defaultRaceGit.numstat(dir, base);
    expect(stat).toEqual({
      files: files.length,
      additions: files.flatMap((file) => file.hunks).reduce((sum, hunk) => sum + hunk.additions, 0),
      deletions: files.flatMap((file) => file.hunks).reduce((sum, hunk) => sum + hunk.deletions, 0),
    });
    expect(stat).toEqual({ files: 2, additions: 4, deletions: 1 });
  });

  it("P2: a new file picked in Merge applies onto the base", async () => {
    const base = (await defaultRaceGit.headCommit(dir))!;
    await writeFile(join(dir, "added.txt"), "first\nsecond\n");
    const patch = (await defaultRaceGit.diff!(dir, base))!;
    await rm(join(dir, "added.txt"));
    const applied = await defaultRaceGit.applyAndCommit!(dir, patch, "merge");
    expect(applied.ok).toBe(true);
    expect(git("show", "HEAD:added.txt")).toBe("first\nsecond\n");
  });
});

describe("round 2 P0-4: the worktree manager never forces a racer's worktree away (real git)", () => {
  let home: string;
  let repo: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "ws4-review2-wt-"));
    repo = join(home, "projects/site/repo");
    await mkdir(repo, { recursive: true });
    gitIn(repo, "init", "-q", "-b", "main");
    await writeFile(join(repo, ".gitignore"), "*.local\n");
    await writeFile(join(repo, "a.txt"), "one\n");
    gitIn(repo, "add", ".");
    gitIn(repo, "commit", "-qm", "base");
    await createProjectRegistry({ homePath: home }).createConfig("site", {
      id: "proj_site1", slug: "site", name: "site", localPath: repo, addedAt: "2026-12-08T00:00:00.000Z", updatedAt: "2026-12-08T00:00:00.000Z",
      ownerScope: { type: "user", id: "user_owner" },
    });
  });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  async function racerWorktree(branch: string) {
    const manager = createWorktreeManager({ homePath: home });
    const made = await manager.createWorktree({ projectSlug: "site", branch, createBranch: true, baseRef: "main" });
    if (!made.ok) throw new Error("worktree not created");
    return { manager, worktrees: createRaceWorktrees({ manager }), id: made.worktree.id, path: made.worktree.path };
  }

  it("keeps a worktree that holds an ignored file, an untracked file or an uncommitted edit", async () => {
    for (const [branch, file, body] of [["race/a/claude", "secrets.local", "only copy\n"], ["race/a/codex", "notes.txt", "untracked\n"], ["race/a/pi", "a.txt", "edited\n"]] as const) {
      const { worktrees, id, path } = await racerWorktree(branch);
      await writeFile(join(path, file), body);
      expect(await worktrees.remove!({ projectSlug: "site", worktreeId: id })).toBe(false);
      expect(await readFile(join(path, file), "utf8")).toBe(body);
    }
  });

  it("removes a worktree with nothing left in it, and keeps its branch", async () => {
    const { worktrees, id, path } = await racerWorktree("race/b/claude");
    await writeFile(join(path, "work.txt"), "done\n");
    expect(await defaultRaceGit.snapshot!(path)).toBe("saved");
    expect(await worktrees.remove!({ projectSlug: "site", worktreeId: id })).toBe(true);
    expect(await exists(path)).toBe(false);
    expect(gitIn(repo, "show", "race/b/claude:work.txt")).toBe("done\n");
  });

  it("when git refuses the removal the folder stays: nothing is deleted behind it", async () => {
    const { id, path } = await racerWorktree("race/c/claude");
    await writeFile(join(path, "late.txt"), "written after the check\n");
    const manager = createWorktreeManager({
      homePath: home,
      // The status check sees a clean tree; the file "arrives" between the check and the removal.
      runCommand: async (command, args, options) => {
        if (args[0] === "status") return { stdout: "", stderr: "" };
        const stdout = execFileSync(command, args, { cwd: options.cwd, encoding: "utf8", env: GIT_ENV, stdio: ["ignore", "pipe", "pipe"] });
        return { stdout, stderr: "" };
      },
    });
    const result = await manager.deleteWorktree({ projectSlug: "site", worktreeId: id, neverForce: true });
    expect(result.ok).toBe(false);
    expect(await readFile(join(path, "late.txt"), "utf8")).toBe("written after the check\n");
  });
});

describe("round 2 P0-3: project tests pass the project fence", () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "ws4-review2-ptests-"));
    await mkdir(join(home, "projects/site"), { recursive: true });
    await writeFile(join(home, "projects/site/pytest.ini"), "");
  });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  it("a fenced project's tests do not start and the route answers 409; an admitted run starts under admission", async () => {
    let fenced = true;
    const admitted: string[] = [];
    let runs = 0;
    const projectTests = createProjectTestsService({
      homePath: home,
      runner: async () => { runs += 1; return { exitCode: 0, output: "", timedOut: false }; },
      admit: async (dir, operation) => {
        if (fenced) throw new ProjectFenceError("fenced");
        admitted.push(dir);
        return operation();
      },
    });
    const app = new Hono();
    app.route("/api/agents", createAgentsProjectTestsRoutes(createAgentsRouteContext({
      enabled: true, services: async () => ({ projectTests, ownerId: OWNER }) as never, getPrincipal: () => ({ userId: OWNER, source: "jwt" }), ownerIds: [OWNER],
    })));
    const run = () => app.request("/api/agents/project-tests/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ projectPath: "projects/site" }) });
    const refused = await run();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "conflict", reason: "project_unavailable" });
    expect(runs).toBe(0);
    // Reading the last result stays available.
    expect((await app.request("/api/agents/project-tests?projectPath=projects/site")).status).toBe(200);
    fenced = false;
    expect((await run()).status).toBe(200);
    await settle();
    expect(runs).toBe(1);
    expect(admitted).toEqual([join(home, "projects/site")]);
    await projectTests.close();
  });
});
