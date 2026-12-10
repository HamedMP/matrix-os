import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bestEntryIds, RaceResponseSchema } from "@matrix-os/contracts/agents-orchestration";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { createAgentsRaceRoutes } from "../../../packages/gateway/src/agents/routes/races.js";
import { defaultRaceGit, type RaceWorktrees } from "../../../packages/gateway/src/agents/race/service.js";
import type { SpawnRunner } from "../../../packages/gateway/src/agents/spawn-service.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const BASE = "a".repeat(40);

describe("race (B1)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  const branches: string[] = [];
  const removed: string[] = [];
  let failBranch: string | null = null;

  function app() {
    const hono = new Hono();
    hono.route("/api/agents", createAgentsRaceRoutes(createAgentsRouteContext({ enabled: true, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "jwt" }), ownerIds: [OWNER] })));
    return hono;
  }
  const create = (body: Record<string, unknown> = {}) => app().request("/api/agents/races", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId: "site", task: "make the sidebar faster", entries: [{ harness: "claude" }, { harness: "codex" }, { harness: "claude" }], clientRequestId: `race-${Math.random().toString(16).slice(2, 12)}`, ...body }),
  });
  async function settle() {
    await new Promise((resolve) => setTimeout(resolve, 30));
  }

  beforeEach(async () => {
    branches.length = 0;
    removed.length = 0;
    failBranch = null;
    fixture = await createAgentsTestDb();
    let tab = 0;
    const runner: SpawnRunner = { async run(input) { tab += 1; const ref = { workspaceId: "w1", tabId: `r${tab}` }; input.onStarted?.({ ref, tab: { name: input.name } }); return { ref }; } };
    const worktrees: RaceWorktrees = {
      async create(input) {
        branches.push(input.branch);
        return failBranch && input.branch.endsWith(failBranch) ? { ok: false } : { ok: true, id: `wt_${branches.length}`.padEnd(16, "x"), path: `/home/matrix/projects/site/worktrees/${branches.length}` };
      },
      async remove(input) { removed.push(input.worktreeId); return true; },
    };
    services = await createAgentOrchestrationServices({
      db: fixture.db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix", worktrees, watchdogAutostart: false,
      // A loser's worktree goes only after its agent is confirmed stopped.
      terminate: async () => undefined,
      testRunner: async () => ({ exitCode: 1, timedOut: false, counts: { passed: 17, total: 18 } }),
      git: { headCommit: async () => BASE, numstat: async (cwd) => (cwd.endsWith("/1") ? { files: 3, additions: 40, deletions: 2 } : { files: 1, additions: 5, deletions: 0 }) },
    });
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  it("creates one worktree and race/<id6>/<harness> branch per entry, a repeated harness gets -2, and spawns each racer", async () => {
    const response = await create();
    expect(response.status).toBe(200);
    const { race } = RaceResponseSchema.parse(await response.json());
    expect(race.entries.map((entry) => entry.state)).toEqual(["pending", "pending", "pending"]);
    await settle();
    const id6 = race.id.slice(0, 6);
    expect(branches.sort()).toEqual([`race/${id6}/claude`, `race/${id6}/claude-2`, `race/${id6}/codex`].sort());
    const fresh = (await (await app().request(`/api/agents/races/${race.id}`)).json()).race;
    expect(fresh.entries.every((entry: { state: string }) => entry.state === "running")).toBe(true);
    expect(fresh.baseCommit).toBe(BASE);
    // RAC-3: diff stats from git; unknown cost, tokens and tests stay null ("—").
    expect(fresh.entries[0].metrics).toMatchObject({ filesChanged: 3, additions: 40, deletions: 2, costUsd: null, tokens: null, testsTotal: null });
  });

  it("runs the test command once a racer is done and records passed/total (RAC-4)", async () => {
    const race = (await (await create({ testCommand: "pnpm exec vitest run" })).json()).race;
    await settle();
    const entry = (await services.races.get(OWNER, race.id)).entries[0]!;
    await services.nodes.track(OWNER, { ref: { workspaceId: entry.workspaceId!, tabId: entry.tabId! }, state: "finished", exitCode: 0 });
    await services.races.get(OWNER, race.id);
    await settle();
    const fresh = await services.races.get(OWNER, race.id);
    expect(fresh.entries[0]).toMatchObject({ state: "done", metrics: { testsPassed: 17, testsTotal: 18 } });
    expect(fresh.entries[1]!.metrics.testsTotal).toBeNull();
  });

  it("picks a winner only with tests run or an explicit 'No tests ran', keeps it on undo, and removes the losers' worktrees after 5 s (RAC-6)", async () => {
    const race = (await (await create({ entries: [{ harness: "claude" }, { harness: "codex" }] })).json()).race;
    await settle();
    const current = await services.races.get(OWNER, race.id);
    const [winner, loser] = current.entries;
    const pick = (body: Record<string, unknown>) => app().request(`/api/agents/races/${race.id}/pick`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const ask = await pick({ entryId: winner!.id, baseRevision: current.revision });
    expect(ask.status).toBe(409);
    expect(await ask.json()).toEqual({ error: "conflict", needsConfirm: "no_tests" });
    expect((await pick({ entryId: winner!.id, baseRevision: current.revision + 5, confirmNoTests: true })).status).toBe(409);
    const picked = (await (await pick({ entryId: winner!.id, baseRevision: current.revision, confirmNoTests: true })).json()).race;
    expect(picked).toMatchObject({ state: "picked", winnerEntryId: winner!.id });
    const undone = await services.races.unpick(OWNER, race.id, picked.revision);
    expect(undone.state).toBe("finished");
    await new Promise((resolve) => setTimeout(resolve, 5_300));
    expect(removed).toEqual([]);
    const again = await services.races.pick(OWNER, race.id, { entryId: winner!.id, baseRevision: undone.revision, confirmNoTests: true });
    expect(again.state).toBe("picked");
    await new Promise((resolve) => setTimeout(resolve, 5_300));
    const loserRow = await fixture.db.selectFrom("agent_race_entries").select("worktree_id").where("id", "=", loser!.id).executeTakeFirstOrThrow();
    expect(removed).toEqual([loserRow.worktree_id]);
  }, 20_000);

  it("saves a benchmark and reruns it as a new race from the same base commit (RAC-8)", async () => {
    const race = (await (await create({ testCommand: "pnpm test" })).json()).race;
    await settle();
    await services.races.get(OWNER, race.id);
    const bench = (await (await app().request(`/api/agents/races/${race.id}/benchmark`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json()).benchmark;
    expect(bench).toMatchObject({ raceId: race.id, task: "make the sidebar faster", baseCommit: BASE, testCommand: "pnpm test", entries: [{ harness: "claude" }, { harness: "codex" }, { harness: "claude" }] });
    const rerun = (await (await app().request(`/api/agents/benchmarks/${bench.id}/rerun`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clientRequestId: "rerun-bench-1" }) })).json()).race;
    expect(rerun.id).not.toBe(race.id);
    expect(rerun).toMatchObject({ baseRef: BASE, testCommand: "pnpm test", task: "make the sidebar faster" });
  });

  it("is idempotent on clientRequestId", async () => {
    const first = (await (await create({ clientRequestId: "same-race-1" })).json()).race;
    const again = await (await create({ clientRequestId: "same-race-1" })).json();
    expect(again).toMatchObject({ replayed: true, race: { id: first.id } });
    await settle();
    expect(branches).toHaveLength(3);
  });

  it("a failed worktree fails only its entry; the others keep running", async () => {
    failBranch = "/pi";
    const race = (await (await create({ entries: [{ harness: "opencode" }, { harness: "pi" }] })).json()).race;
    await settle();
    const fresh = (await (await app().request(`/api/agents/races/${race.id}`)).json()).race;
    expect(fresh.entries.map((entry: { harness: string; state: string; failure: string | null }) => [entry.harness, entry.state, entry.failure]))
      .toEqual([["opencode", "running", null], ["pi", "failed", "worktree"]]);
  });

  it("caps concurrent races at three and frees a slot when one is cancelled", async () => {
    const ids: Array<{ id: string; revision: number }> = [];
    for (let index = 0; index < 3; index += 1) ids.push((await (await create()).json()).race);
    expect((await create()).status).toBe(429);
    const cancel = await app().request(`/api/agents/races/${ids[0]!.id}/cancel`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ baseRevision: 1 }) });
    expect((await cancel.json()).race.state).toBe("cancelled");
    expect((await create()).status).toBe(200);
  });

  it("validates input: 2 to 4 entries, no shell racer, safe base ref", async () => {
    expect((await create({ entries: [{ harness: "claude" }] })).status).toBe(400);
    expect((await create({ entries: Array.from({ length: 5 }, () => ({ harness: "codex" })) })).status).toBe(400);
    expect((await create({ entries: [{ harness: "shell" }, { harness: "codex" }] })).status).toBe(400);
    expect((await create({ baseRef: "../../etc" })).status).toBe(400);
  });

  it("reconciles entries left pending by a crash as failed", async () => {
    await fixture.db.updateTable("agent_race_entries").set({ state: "pending" }).execute();
    const race = (await (await create()).json()).race;
    await settle();
    // A crash between the race commit and any launch: no claim, no agent (an entry whose launch was saved runs on instead, see review2-race).
    await fixture.db.updateTable("agent_race_entries").set({ state: "pending", launch_claimed_at: null, node_id: null }).where("race_id", "=", race.id).execute();
    expect(await services.races.reconcile(OWNER)).toBe(3);
    const fresh = (await (await app().request(`/api/agents/races/${race.id}`)).json()).race;
    expect(fresh.entries.map((entry: { failure: string }) => entry.failure)).toEqual(["crash", "crash", "crash"]);
  });

  it("highlights a best value only when at least two entries have one (RAC-5)", () => {
    const entry = (id: string, additions: number | null) => ({ id, harness: "claude" as const, model: null, branch: "b", nodeId: null, workspaceId: null, tabId: null, state: "done" as const, failure: null,
      metrics: { timeMs: null, costUsd: null, tokens: null, testsPassed: null, testsTotal: null, filesChanged: null, additions, deletions: null } });
    expect(bestEntryIds([entry("00000000-0000-4000-8000-000000000001", 5), entry("00000000-0000-4000-8000-000000000002", null)], "additions", "min")).toEqual([]);
    expect(bestEntryIds([entry("00000000-0000-4000-8000-000000000001", 5), entry("00000000-0000-4000-8000-000000000002", 9)], "additions", "min")).toEqual(["00000000-0000-4000-8000-000000000001"]);
  });
});

describe("race git (real repository)", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ws4-race-git-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } });
    git("init", "-q");
    await writeFile(join(dir, "a.txt"), "one\ntwo\n");
    git("add", ".");
    git("commit", "-qm", "base");
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it("reads files and +/- from git diff --numstat against the base commit", async () => {
    const base = await defaultRaceGit.headCommit(dir);
    expect(base).toMatch(/^[0-9a-f]{40}$/);
    await writeFile(join(dir, "a.txt"), "one\nthree\nfour\n");
    expect(await defaultRaceGit.numstat(dir, base!)).toEqual({ files: 1, additions: 2, deletions: 1 });
    expect(await defaultRaceGit.numstat(dir, "not-a-commit")).toBeNull();
  });
});
