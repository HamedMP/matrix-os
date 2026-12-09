import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { createAgentsRaceRoutes } from "../../../packages/gateway/src/agents/routes/races.js";
import { defaultRaceGit, type RaceGit, type RaceWorktrees } from "../../../packages/gateway/src/agents/race/service.js";
import { createRaceWorktrees } from "../../../packages/gateway/src/agents/race/worktrees.js";
import { parseTestOutput } from "../../../packages/gateway/src/agents/race/test-parsers.js";
import { createProjectTestsService } from "../../../packages/gateway/src/agents/project-tests/service.js";
import type { SpawnRunner, TabRef } from "../../../packages/gateway/src/agents/spawn-service.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const BASE = "a".repeat(40);

function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
const settle = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));

/** Review findings on races (Codex P0-4, P1-4, P1-5, P1-6; Greptile #4180). */
describe("race review findings", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let clock: number | null;
  let created: Array<{ branch: string; baseRef?: string }>;
  let removed: Array<{ worktreeId: string; discardChanges?: boolean }>;
  let launches: number;
  let stopped: TabRef[];
  let worktreeGate: Promise<void> | null;
  let spawnGate: Promise<void> | null;
  let stopFails: boolean;
  let removeRefuses: boolean;
  let snapshot: "clean" | "saved" | "failed";
  let snapshots: string[];
  let testRuns: Array<{ cwd: string; signal: AbortSignal }>;
  let testResult: (input: { cwd: string; signal: AbortSignal }) => Promise<{ exitCode: number | null; timedOut: boolean; counts: { passed: number; total: number } | null }>;

  async function boot(overrides: { defaultBaseRef?: string } = {}) {
    let tab = 0;
    const runner: SpawnRunner = {
      async run(input) {
        if (spawnGate) await spawnGate;
        launches += 1;
        tab += 1;
        const ref = { workspaceId: "w1", tabId: `r${tab}` };
        input.onStarted?.({ ref, tab: { name: input.name } });
        return { ref };
      },
    };
    const worktrees: RaceWorktrees = {
      async create(input) {
        created.push({ branch: input.branch, ...(input.baseRef ? { baseRef: input.baseRef } : {}) });
        const index = created.length;
        if (worktreeGate) await worktreeGate;
        return { ok: true, id: `wt_${index}`.padEnd(16, "x"), path: `/home/matrix/projects/site/worktrees/${index}` };
      },
      async remove(input) {
        if (removeRefuses && !input.discardChanges) return false;
        removed.push({ worktreeId: input.worktreeId, ...(input.discardChanges ? { discardChanges: true } : {}) });
        return true;
      },
      ...(overrides.defaultBaseRef ? { defaultBaseRef: async () => overrides.defaultBaseRef! } : {}),
    };
    const git: RaceGit = {
      headCommit: async () => BASE,
      numstat: async () => ({ files: 1, additions: 5, deletions: 0 }),
      snapshot: async (cwd) => { snapshots.push(cwd); return snapshot; },
    };
    services = await createAgentOrchestrationServices({
      db: fixture.db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix", worktrees, git, watchdogAutostart: false,
      terminate: async (ref) => { if (stopFails) throw new Error("terminal runtime down"); stopped.push(ref); },
      testRunner: (input) => { testRuns.push({ cwd: input.cwd, signal: input.signal }); return testResult(input); },
      now: () => (clock === null ? new Date() : new Date(clock)),
    });
  }

  function app() {
    const hono = new Hono();
    hono.route("/api/agents", createAgentsRaceRoutes(createAgentsRouteContext({ enabled: true, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "jwt" }), ownerIds: [OWNER] })));
    return hono;
  }
  const post = (path: string, body: unknown) => app().request(`/api/agents${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const create = (body: Record<string, unknown> = {}) => post("/races", {
    projectId: "site", task: "make the sidebar faster", entries: [{ harness: "claude" }, { harness: "codex" }],
    clientRequestId: `race-${Math.random().toString(16).slice(2, 12)}`, ...body,
  });
  async function finishNode(entry: { workspaceId: string | null; tabId: string | null }, exitCode: number) {
    await services.nodes.track(OWNER, { ref: { workspaceId: entry.workspaceId!, tabId: entry.tabId! }, state: "finished", exitCode });
  }
  const entryEvents = async (raceId: string) => (await fixture.db.selectFrom("agent_events").select(["type", "payload"]).where("subject_id", "=", raceId).orderBy("seq", "asc").execute())
    .map((row) => ({ type: row.type, payload: (typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload) as Record<string, unknown> }));

  beforeEach(async () => {
    clock = null;
    created = [];
    removed = [];
    launches = 0;
    stopped = [];
    worktreeGate = null;
    spawnGate = null;
    stopFails = false;
    removeRefuses = false;
    snapshot = "clean";
    snapshots = [];
    testRuns = [];
    testResult = async () => ({ exitCode: 0, timedOut: false, counts: { passed: 3, total: 3 } });
    fixture = await createAgentsTestDb();
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  describe("Codex P1-4 / Greptile service.ts:193, :310: cancellation fences launches and tests", () => {
    it("a race cancelled while its worktrees are being created starts no agent", async () => {
      await boot();
      const gate = deferred();
      worktreeGate = gate.promise;
      const race = (await (await create()).json()).race;
      try {
        await expect.poll(() => created.length).toBe(1);
        const cancelled = await services.races.cancel(OWNER, race.id, race.revision);
        expect(cancelled.state).toBe("cancelled");
      } finally {
        gate.resolve();
      }
      await expect.poll(() => removed).toEqual([{ worktreeId: "wt_1".padEnd(16, "x") }]);
      expect(launches).toBe(0);
      const fresh = await services.races.get(OWNER, race.id);
      expect(fresh.entries.map((entry) => entry.state)).toEqual(["pending", "pending"]);
      // The first checkout is cleaned up and cancellation prevents the second checkout.
      expect(created).toHaveLength(1);
    });

    it("an agent whose registration loses to cancellation is stopped, never left running", async () => {
      await boot();
      const gate = deferred();
      spawnGate = gate.promise;
      const race = (await (await create()).json()).race;
      await settle();
      // Round 2 P1-1: cancel now waits for launches that already hold their claim, so it settles after the gate opens.
      const cancelling = services.races.cancel(OWNER, race.id, race.revision);
      await settle();
      gate.resolve();
      await cancelling;
      await settle(120);
      expect(launches).toBe(2);
      expect(stopped.map((ref) => ref.tabId).sort()).toEqual(["r1", "r2"]);
      const fresh = await services.races.get(OWNER, race.id);
      expect(fresh.entries.every((entry) => entry.state !== "running")).toBe(true);
    });

    it("cancelling aborts the race's running test commands", async () => {
      await boot();
      testResult = (input) => new Promise((resolve) => input.signal.addEventListener("abort", () => resolve({ exitCode: null, timedOut: false, counts: null }), { once: true }));
      const race = (await (await create({ testCommand: "pnpm test" })).json()).race;
      await settle();
      const running = await services.races.get(OWNER, race.id);
      await finishNode(running.entries[0]!, 0);
      await services.races.advance();
      expect(testRuns).toHaveLength(1);
      const current = await services.races.get(OWNER, race.id);
      await services.races.cancel(OWNER, race.id, current.revision);
      expect(testRuns[0]!.signal.aborted).toBe(true);
    });
  });

  describe("Codex P1-5 / Greptile service.ts:292, :120, :122: progress does not need a detail read", () => {
    it("finishes the race and runs tests from the service's own sweep; the list alone shows it", async () => {
      await boot();
      const race = (await (await create({ testCommand: "pnpm test" })).json()).race;
      await settle();
      const rows = await fixture.db.selectFrom("agent_race_entries").select(["workspace_id", "tab_id"]).where("race_id", "=", race.id).orderBy("position").execute();
      for (const row of rows) await finishNode({ workspaceId: row.workspace_id, tabId: row.tab_id }, 0);
      // No get(): only the periodic sweep and list().
      await settle(2_600);
      const listed = (await services.races.list(OWNER)).find((entry) => entry.id === race.id)!;
      expect(listed.state).toBe("finished");
      expect(listed.entries.map((entry) => [entry.state, entry.metrics.testsPassed, entry.metrics.testsTotal])).toEqual([["done", 3, 3], ["done", 3, 3]]);
    }, 10_000);

    it("a nonzero exit is failed, not done, and every entry change carries its stream event", async () => {
      await boot();
      const race = (await (await create()).json()).race;
      await settle();
      const running = await services.races.get(OWNER, race.id);
      await finishNode(running.entries[0]!, 0);
      await finishNode(running.entries[1]!, 2);
      await services.races.advance();
      const fresh = (await services.races.list(OWNER))[0]!;
      expect(fresh.entries.map((entry) => [entry.state, entry.failure])).toEqual([["done", null], ["failed", "exit"]]);
      expect(fresh.state).toBe("finished");
      const progress = (await entryEvents(race.id)).filter((event) => event.type === "race.entry.progress").map((event) => [event.payload.entryId, event.payload.state]);
      expect(progress).toEqual(expect.arrayContaining([
        [fresh.entries[0]!.id, "running"], [fresh.entries[1]!.id, "running"], [fresh.entries[0]!.id, "done"], [fresh.entries[1]!.id, "failed"],
      ]));
    });

    it("a test run without parsed counts is saved with its exit code and runs once", async () => {
      await boot();
      testResult = async () => ({ exitCode: 1, timedOut: false, counts: null });
      const race = (await (await create({ testCommand: "make check" })).json()).race;
      await settle();
      const running = await services.races.get(OWNER, race.id);
      await finishNode(running.entries[0]!, 0);
      for (let round = 0; round < 3; round += 1) {
        await services.races.get(OWNER, race.id);
        await services.races.advance();
        await settle();
      }
      expect(testRuns).toHaveLength(1);
      const fresh = await services.races.get(OWNER, race.id);
      expect(fresh.entries[0]!.metrics).toMatchObject({ testsPassed: null, testsTotal: null, testsRan: true, testsExitCode: 1 });
      expect(fresh.entries[1]!.metrics).toMatchObject({ testsRan: false, testsExitCode: null });
      const events = (await entryEvents(race.id)).filter((event) => event.type === "race.entry.progress" && event.payload.tests === "finished");
      expect(events).toHaveLength(1);
    });

    it("refuses a test command it cannot run instead of never running it", async () => {
      await boot();
      expect((await create({ testCommand: "npm test && rm -rf /" })).status).toBe(400);
    });
  });

  describe("Codex P1-6: test runs are capped while they share the gateway's resources", () => {
    it("runs at most two race test commands at once and starts the rest as slots free", async () => {
      await boot();
      const gates: Array<() => void> = [];
      testResult = () => new Promise((resolve) => gates.push(() => resolve({ exitCode: 0, timedOut: false, counts: { passed: 1, total: 1 } })));
      const race = (await (await create({ testCommand: "pnpm test", entries: [{ harness: "claude" }, { harness: "codex" }, { harness: "pi" }] })).json()).race;
      await settle();
      const running = await services.races.get(OWNER, race.id);
      for (const entry of running.entries) await finishNode(entry, 0);
      await services.races.advance();
      await services.races.advance();
      expect(testRuns).toHaveLength(2);
      gates[0]!();
      await settle();
      await services.races.advance();
      expect(testRuns).toHaveLength(3);
      gates.forEach((open) => open());
      await settle();
      const fresh = await services.races.get(OWNER, race.id);
      expect(fresh.entries.map((entry) => entry.metrics.testsTotal)).toEqual([1, 1, 1]);
    });
  });

  describe("Codex P0-4 / Greptile service.ts:354, agents-routes.ts:91: picking never loses work", () => {
    async function pickedRace() {
      clock = Date.parse("2026-12-08T10:00:00.000Z");
      await boot();
      const race = (await (await create()).json()).race;
      await settle();
      const current = await services.races.get(OWNER, race.id);
      const picked = await services.races.pick(OWNER, race.id, { entryId: current.entries[0]!.id, baseRevision: current.revision, confirmNoTests: true });
      return { picked, winner: current.entries[0]!, loser: current.entries[1]! };
    }

    it("persists the undo deadline; undo fails once cleanup has claimed the race", async () => {
      const { picked, loser } = await pickedRace();
      const row = await fixture.db.selectFrom("agent_races").select(["undo_until", "cleanup_claimed_at"]).where("id", "=", picked.id).executeTakeFirstOrThrow();
      expect(new Date(row.undo_until as Date).getTime()).toBe(clock! + 5_000);
      expect(row.cleanup_claimed_at).toBeNull();
      // Inside the window nothing is touched, however often the sweep runs.
      clock! += 4_000;
      await services.races.advance();
      expect(removed).toEqual([]);
      clock! += 2_000;
      await services.races.advance();
      const loserRow = await fixture.db.selectFrom("agent_race_entries").select(["worktree_id", "cleanup"]).where("id", "=", loser.id).executeTakeFirstOrThrow();
      expect(removed).toEqual([{ worktreeId: loserRow.worktree_id }]);
      expect(loserRow.cleanup).toBe("removed");
      expect(stopped.map((ref) => ref.tabId)).toEqual([loser.tabId]);
      await expect(services.races.unpick(OWNER, picked.id, picked.revision)).rejects.toMatchObject({ code: "conflict" });
      expect((await services.races.get(OWNER, picked.id)).state).toBe("picked");
      // Claimed once: another sweep removes nothing twice.
      await services.races.advance();
      expect(removed).toHaveLength(1);
    });

    it("an undo before the deadline wins: a later cleanup claims nothing", async () => {
      const { picked } = await pickedRace();
      const undone = await services.races.unpick(OWNER, picked.id, picked.revision);
      expect(undone.state).toBe("finished");
      clock! += 60_000;
      await services.races.advance();
      expect(removed).toEqual([]);
      expect(stopped).toEqual([]);
    });

    it("keeps the worktree when the loser could not be stopped", async () => {
      const { picked, loser } = await pickedRace();
      stopFails = true;
      clock! += 6_000;
      await services.races.advance();
      expect(removed).toEqual([]);
      expect(snapshots).toEqual([]);
      const fresh = await services.races.get(OWNER, picked.id);
      expect(fresh.entries.find((entry) => entry.id === loser.id)!.worktreeState).toBe("kept");
    });

    it("saves uncommitted work onto the loser's branch before removing, and keeps the worktree when that fails", async () => {
      const first = await pickedRace();
      snapshot = "saved";
      clock! += 6_000;
      await services.races.advance();
      expect(snapshots).toHaveLength(1);
      expect(removed).toHaveLength(1);
      expect(removed[0]!.discardChanges).toBeUndefined();
      await services.close();
      await fixture.close();

      fixture = await createAgentsTestDb();
      removed = [];
      snapshots = [];
      const second = await pickedRace();
      snapshot = "failed";
      clock! += 6_000;
      await services.races.advance();
      expect(snapshots).toHaveLength(1);
      expect(removed).toEqual([]);
      const fresh = await services.races.get(OWNER, second.picked.id);
      expect(fresh.entries.find((entry) => entry.id === second.loser.id)!.worktreeState).toBe("kept");
      expect(first.picked.id).not.toBe(second.picked.id);
    });

    it("keeps the worktree when the worktree manager refuses to remove it", async () => {
      const { picked, loser } = await pickedRace();
      removeRefuses = true;
      clock! += 6_000;
      await services.races.advance();
      expect(removed).toEqual([]);
      expect((await services.races.get(OWNER, picked.id)).entries.find((entry) => entry.id === loser.id)!.worktreeState).toBe("kept");
    });

    it("a loser still being created when the winner is picked never starts", async () => {
      clock = Date.parse("2026-12-08T10:00:00.000Z");
      await boot();
      const first = (await (await create()).json()).race;
      await settle();
      // A second race whose worktrees hang: pick is not possible there, so use entry state directly.
      const gate = deferred();
      worktreeGate = gate.promise;
      const slow = (await (await create()).json()).race;
      await settle();
      await fixture.db.updateTable("agent_races").set({ state: "picked", winner_entry_id: slow.entries[0].id, undo_until: new Date(clock!) }).where("id", "=", slow.id).execute();
      gate.resolve();
      await settle(80);
      expect(launches).toBe(2);
      expect((await services.races.get(OWNER, slow.id)).entries.map((entry) => entry.state)).toEqual(["pending", "pending"]);
      expect(first.id).not.toBe(slow.id);
    });

    it("the worktree adapter never forces a dirty worktree away, except a scratch one", async () => {
      const calls: Array<{ worktreeId: string; confirmDirtyDelete?: boolean }> = [];
      const adapter = createRaceWorktrees({
        manager: {
          createWorktree: async () => ({ ok: false as const, status: 500, error: { code: "x", message: "x" } }),
          deleteWorktree: async (input) => {
            calls.push({ worktreeId: input.worktreeId, ...(input.confirmDirtyDelete === undefined ? {} : { confirmDirtyDelete: input.confirmDirtyDelete }) });
            return input.confirmDirtyDelete ? { ok: true as const } : { ok: false as const, status: 409, error: { code: "dirty_worktree_confirmation_required", message: "x" } };
          },
        },
      });
      expect(await adapter.remove!({ projectSlug: "site", worktreeId: "wt_loser" })).toBe(false);
      expect(await adapter.remove!({ projectSlug: "site", worktreeId: "wt_scratch", discardChanges: true })).toBe(true);
      expect(calls).toEqual([{ worktreeId: "wt_loser", confirmDirtyDelete: false }, { worktreeId: "wt_scratch", confirmDirtyDelete: true }]);
    });
  });

  describe("Greptile service.ts:188, :251: the chosen setup is applied or refused", () => {
    it("uses the project's default branch when the request names no base", async () => {
      await boot({ defaultBaseRef: "develop" });
      const race = (await (await create()).json()).race;
      expect(race.baseRef).toBe("develop");
      await expect.poll(() => created.map((entry) => entry.baseRef)).toEqual(["develop", BASE]);
      const explicit = (await (await create({ baseRef: "release/2" })).json()).race;
      expect(explicit.baseRef).toBe("release/2");
      await expect.poll(() => created.slice(2).map((entry) => entry.baseRef)).toEqual(["release/2", BASE]);
    });

    it("refuses a per-entry model it cannot apply, and another computer fails only its own entry", async () => {
      await boot();
      expect((await create({ entries: [{ harness: "claude", model: "opus" }, { harness: "codex" }] })).status).toBe(400);
      const race = (await (await create({ entries: [{ harness: "claude" }, { harness: "codex", computerId: "elsewhere" }] })).json()).race;
      await settle(80);
      const fresh = await services.races.get(OWNER, race.id);
      expect(fresh.entries.map((entry) => [entry.state, entry.failure])).toEqual([["running", null], ["failed", "spawn"]]);
    });
  });
});

describe("race git and parsers (real repository)", () => {
  let dir: string;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } });
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ws4-race-review-"));
    git("init", "-q");
    await writeFile(join(dir, "a.txt"), "one\ntwo\n");
    git("add", ".");
    git("commit", "-qm", "base");
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it("Greptile service.ts:51: new untracked files count in the change totals", async () => {
    const base = (await defaultRaceGit.headCommit(dir))!;
    await writeFile(join(dir, "a.txt"), "one\nthree\n");
    await mkdir(join(dir, "src"));
    await writeFile(join(dir, "src/new.ts"), "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n");
    expect(await defaultRaceGit.numstat(dir, base)).toEqual({ files: 2, additions: 4, deletions: 1 });
  });

  it("Codex P0-4: a snapshot commits modified and untracked files, so removing the worktree loses nothing", async () => {
    expect(await defaultRaceGit.snapshot!(dir)).toBe("clean");
    await writeFile(join(dir, "a.txt"), "one\nchanged\n");
    await writeFile(join(dir, "untracked.txt"), "keep me\n");
    expect(await defaultRaceGit.snapshot!(dir)).toBe("saved");
    expect(git("status", "--porcelain")).toBe("");
    expect(git("show", "--stat", "--format=%s", "HEAD")).toMatch(/uncommitted work[\s\S]*a\.txt[\s\S]*untracked\.txt/);
  });

  it("Greptile test-parsers.ts:44: pytest totals include skipped and expected-failure tests", () => {
    expect(parseTestOutput("==== 12 passed, 1 failed, 2 skipped in 0.52s ====\n")).toEqual({ passed: 12, total: 15 });
    expect(parseTestOutput("==== 3 passed, 1 xfailed, 1 xpassed, 1 error in 0.10s ====\n")).toEqual({ passed: 3, total: 6 });
  });
});

/** Codex P1-13, Greptile #4190 project-tests/service.ts:97 and :124. */
describe("project tests review findings", () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "ws4-ptests-review-"));
    await mkdir(join(home, "projects/site"), { recursive: true });
    await writeFile(join(home, "projects/site/pytest.ini"), "");
  });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  it("two requests at once start one run and both get it", async () => {
    let runs = 0;
    const gate = deferred();
    const service = createProjectTestsService({ homePath: home, runner: async () => { runs += 1; await gate.promise; return { exitCode: 0, output: "", timedOut: false }; } });
    const [first, second] = await Promise.all([
      service.run({ projectPath: "projects/site", failedOnly: false }),
      service.run({ projectPath: "projects/site", failedOnly: false }),
    ]);
    expect(runs).toBe(1);
    expect(second.id).toBe(first.id);
    gate.resolve();
    await service.close();
  });

  it("a shutdown during command detection starts nothing", async () => {
    let runs = 0;
    const service = createProjectTestsService({ homePath: home, runner: async () => { runs += 1; return { exitCode: 0, output: "", timedOut: false }; } });
    const pending = service.run({ projectPath: "projects/site", failedOnly: false });
    const closing = service.close();
    await expect(pending).rejects.toMatchObject({ code: "unavailable" });
    await closing;
    expect(runs).toBe(0);
  });

  it("a failed-only run keeps the failures it did not re-run", async () => {
    const outputs = [
      `${Array.from({ length: 60 }, (_, index) => `FAILED tests/test_${index}.py::test_it - boom`).join("\n")}\n===== 60 failed, 1 passed in 1.0s =====\n`,
      "===== 50 passed in 1.0s =====\n",
    ];
    const commands: string[][] = [];
    const service = createProjectTestsService({ homePath: home, runner: async (input) => { commands.push([...input.argv]); return { exitCode: 0, output: outputs.shift() ?? "", timedOut: false }; } });
    const done = async () => { for (let i = 0; i < 50 && (await service.state("projects/site")).latest?.state === "running"; i += 1) await settle(5); };
    await service.run({ projectPath: "projects/site", failedOnly: false });
    await done();
    await service.run({ projectPath: "projects/site", failedOnly: true });
    await done();
    expect(commands[1]).toHaveLength(51);
    await service.run({ projectPath: "projects/site", failedOnly: true });
    await done();
    expect(commands[2]).toEqual(["pytest", ...Array.from({ length: 10 }, (_, index) => `tests/test_${index + 50}.py::test_it`)]);
    await service.close();
  });
});
