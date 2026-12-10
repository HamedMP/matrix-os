import { execFile } from "node:child_process";
import { safeAnalytics, type AgentsAnalytics } from "../analytics.js";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { sql, type Kysely, type Selectable } from "kysely";
import {
  RACE_MAX_CONCURRENT, RACE_PICK_UNDO_MS, RaceBenchmarkSchema, RaceSchema, type CreateRaceRequest, type Race, type RaceBenchmark, type SpawnHarness,
} from "@matrix-os/contracts/agents-orchestration";
import type { AgentRaceEntriesTable, AgentRacesTable, AgentsDatabase } from "../database.js";
import { appendAgentEvent } from "../events.js";
import { AgentsError } from "../errors.js";
import type { SpawnService } from "../spawn-service.js";
import type { NodesService } from "../nodes-service.js";
import { parseTestCommand, runTests, type TestRunResult } from "./test-runner.js";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 10_000;
const MAX_DIFF_FILES = 500;
const MAX_DIFF_BYTES = 2 * 1024 * 1024;

type RaceRow = Selectable<AgentRacesTable>;
type EntryRow = Selectable<AgentRaceEntriesTable>;

/** The worktree manager, narrowed (worktree-manager.ts createWorktree). Paths come only from it, never from input. */
export interface RaceWorktrees {
  create(input: { projectSlug: string; branch: string; baseRef?: string }): Promise<{ ok: true; id: string; path: string } | { ok: false }>;
  /** Removes a losing racer's worktree; its branch stays for 7 days (RAC-6). */
  remove?(input: { projectSlug: string; worktreeId: string }): Promise<void>;
}

/** `git` in a worktree with a timeout and an output cap; nothing from input reaches argv but a commit hash. */
export interface RaceGit {
  headCommit(cwd: string): Promise<string | null>;
  numstat(cwd: string, baseCommit: string): Promise<{ files: number; additions: number; deletions: number } | null>;
}

export const defaultRaceGit: RaceGit = {
  async headCommit(cwd) {
    try {
      const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: 4_096 });
      const commit = stdout.trim();
      return /^[0-9a-f]{40}$/.test(commit) ? commit : null;
    } catch (error: unknown) {
      console.warn("[agents] race head commit failed:", error instanceof Error ? error.name : "unknown_error");
      return null;
    }
  },
  async numstat(cwd, baseCommit) {
    if (!/^[0-9a-f]{40}$/.test(baseCommit)) return null;
    try {
      // Working tree against the base, untracked files included through intent-to-add-free `--` diff of HEAD plus index.
      const { stdout } = await execFileAsync("git", ["diff", "--numstat", baseCommit, "--"], { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_DIFF_BYTES });
      let files = 0, additions = 0, deletions = 0;
      for (const line of stdout.split("\n").slice(0, MAX_DIFF_FILES)) {
        const [add, del] = line.split("\t");
        if (add === undefined || del === undefined || !line.trim()) continue;
        files += 1;
        additions += Number.parseInt(add, 10) || 0;
        deletions += Number.parseInt(del, 10) || 0;
      }
      return { files, additions, deletions };
    } catch (error: unknown) {
      console.warn("[agents] race diff failed:", error instanceof Error ? error.name : "unknown_error");
      return null;
    }
  },
};

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

export interface RaceService {
  create(ownerId: string, input: CreateRaceRequest): Promise<{ race: Race; replayed: boolean }>;
  get(ownerId: string, raceId: string): Promise<Race>;
  list(ownerId: string): Promise<Race[]>;
  cancel(ownerId: string, raceId: string, baseRevision: number): Promise<Race>;
  /** RAC-6: keep one branch; the others' worktrees go after the undo window. */
  pick(ownerId: string, raceId: string, input: { entryId: string; baseRevision: number; confirmNoTests: boolean }): Promise<Race>;
  /** Undo within the window: back to finished, nothing removed. */
  unpick(ownerId: string, raceId: string, baseRevision: number): Promise<Race>;
  /** RAC-8: save task, base commit, test command and entries. */
  saveBenchmark(ownerId: string, raceId: string): Promise<RaceBenchmark>;
  /** RAC-8: a new race from the benchmark (same task, entries and test command). */
  rerunBenchmark(ownerId: string, benchmarkId: string, clientRequestId: string): Promise<Race>;
  /** Startup: an entry left pending by a crash between the race commit and its worktree fails with Retry. */
  reconcile(ownerId: string): Promise<number>;
  close(): Promise<void>;
}

export function createRaceService(options: {
  db: Kysely<AgentsDatabase>;
  spawn: SpawnService;
  nodes: NodesService;
  worktrees: RaceWorktrees;
  git?: RaceGit;
  /** RAC-4 test runs; the default spawns argv in the worktree (tests inject a fake). */
  testRunner?: (input: { argv: readonly string[]; cwd: string; signal: AbortSignal }) => Promise<TestRunResult>;
  homePath?: string;
  now?: () => Date;
  onChange?: (ownerId: string) => void;
  analytics?: AgentsAnalytics;
}): RaceService {
  const capture = safeAnalytics(options.analytics);
  const { db } = options;
  const git = options.git ?? defaultRaceGit;
  const now = options.now ?? (() => new Date());
  const background = new Set<Promise<unknown>>();
  // At most one test run per entry; bounded by 3 races × 4 entries.
  const testing = new Map<string, AbortController>();
  const testRunner = options.testRunner ?? ((input: { argv: readonly string[]; cwd: string; signal: AbortSignal }) =>
    runTests({ ...input, home: options.homePath ?? input.cwd }));

  /** RAC-4: when a racer is done, run the race's test command once in its worktree. */
  function startTests(ownerId: string, race: RaceRow, entry: EntryRow): void {
    if (!race.test_command || !entry.worktree_path || entry.tests_total !== null || testing.has(entry.id)) return;
    const argv = parseTestCommand(race.test_command);
    if (!argv) return;
    const controller = new AbortController();
    testing.set(entry.id, controller);
    const task = testRunner({ argv, cwd: entry.worktree_path, signal: controller.signal }).then(async (result) => {
      if (controller.signal.aborted || !result.counts) return;
      await db.updateTable("agent_race_entries").set({ tests_passed: result.counts.passed, tests_total: result.counts.total }).where("id", "=", entry.id).execute();
      await progress(ownerId, { ...entry, tests_passed: result.counts.passed, tests_total: result.counts.total });
    }).catch((error: unknown) => {
      console.warn("[agents] race tests failed:", error instanceof Error ? error.name : "unknown_error");
    }).finally(() => {
      testing.delete(entry.id);
      background.delete(task);
    });
    background.add(task);
  }
  const changed = (ownerId: string) => {
    try {
      options.onChange?.(ownerId);
    } catch (error: unknown) {
      console.warn("[agents] race change listener failed:", error instanceof Error ? error.name : "unknown_error");
    }
  };

  function toRace(race: RaceRow, entries: EntryRow[]): Race {
    const at = now().getTime();
    return RaceSchema.parse({
      id: race.id, projectId: race.project_id, task: race.task, baseRef: race.base_ref, baseCommit: race.base_commit,
      testCommand: race.test_command, state: race.state, winnerEntryId: race.winner_entry_id, revision: race.revision,
      createdAt: iso(race.created_at as Date)!,
      entries: entries.sort((a, b) => a.position - b.position).map((entry) => ({
        id: entry.id, harness: entry.harness, model: entry.model, branch: entry.branch, nodeId: entry.node_id,
        workspaceId: entry.workspace_id, tabId: entry.tab_id, state: entry.state, failure: entry.failure,
        metrics: {
          timeMs: entry.started_at ? Math.max(0, ((entry.finished_at as Date | null)?.getTime() ?? at) - (entry.started_at as Date).getTime()) : null,
          costUsd: entry.cost_usd === null ? null : Number(entry.cost_usd),
          tokens: entry.tokens, testsPassed: entry.tests_passed, testsTotal: entry.tests_total,
          filesChanged: entry.files_changed, additions: entry.additions, deletions: entry.deletions,
        },
      })),
    });
  }

  async function loadRace(ownerId: string, raceId: string) {
    const race = await db.selectFrom("agent_races").selectAll().where("owner_id", "=", ownerId).where("id", "=", raceId).executeTakeFirst();
    if (!race) throw new AgentsError("not_found");
    const entries = await db.selectFrom("agent_race_entries").selectAll().where("race_id", "=", raceId).execute();
    return { race, entries };
  }

  async function progress(ownerId: string, entry: EntryRow): Promise<void> {
    await db.transaction().execute((trx) => appendAgentEvent(trx, {
      ownerId, type: "race.entry.progress", subjectKind: "race", subjectId: entry.race_id, revision: 0,
      payload: { raceId: entry.race_id, entryId: entry.id, state: entry.state, failure: entry.failure }, at: now(),
    }));
    changed(ownerId);
  }

  /** One entry: worktree, then the agent in it. Failures stay on this entry (RAC-1). */
  async function launch(ownerId: string, race: RaceRow, entry: EntryRow): Promise<void> {
    const worktree = await options.worktrees.create({ projectSlug: race.project_id, branch: entry.branch, baseRef: race.base_ref });
    if (!worktree.ok) {
      const failed = await db.updateTable("agent_race_entries").set({ state: "failed", failure: "worktree" }).where("id", "=", entry.id).where("state", "=", "pending").returningAll().executeTakeFirst();
      if (failed) await progress(ownerId, failed);
      return;
    }
    const commit = await git.headCommit(worktree.path);
    if (commit) await db.updateTable("agent_races").set({ base_commit: commit }).where("id", "=", race.id).where("base_commit", "is", null).execute();
    try {
      const { node } = await options.spawn.spawn(ownerId, {
        target: "tab", harness: entry.harness as SpawnHarness, name: `${entry.harness} · race`, task: race.task,
        labels: { race: race.id.slice(0, 6), racer: entry.harness }, cwd: worktree.path, background: true,
        lifetime: "outlive", keep: true, pinSide: false, clientRequestId: `race-${entry.id.replaceAll("-", "")}`.slice(0, 64),
      }, { kind: "user" });
      const running = await db.updateTable("agent_race_entries").set({
        state: "running", worktree_id: worktree.id, worktree_path: worktree.path, node_id: node.id, workspace_id: node.workspaceId,
        tab_id: node.tabId, started_at: now(),
      }).where("id", "=", entry.id).where("state", "=", "pending").returningAll().executeTakeFirst();
      if (running) await progress(ownerId, running);
    } catch (error: unknown) {
      console.warn("[agents] race entry spawn failed:", error instanceof Error ? error.name : "unknown_error");
      const failed = await db.updateTable("agent_race_entries").set({ state: "failed", failure: "spawn", worktree_id: worktree.id, worktree_path: worktree.path })
        .where("id", "=", entry.id).where("state", "=", "pending").returningAll().executeTakeFirst();
      if (failed) await progress(ownerId, failed);
    }
  }

  /** Entries follow their agents: finished or reporting done → done; diff stats refreshed from git. */
  async function refresh(ownerId: string, race: RaceRow, entries: EntryRow[]): Promise<EntryRow[]> {
    const next: EntryRow[] = [];
    for (const entry of entries) {
      let row = entry;
      if (entry.state === "running" && entry.node_id) {
        const node = await db.selectFrom("agent_nodes").select(["state", "agent_status", "exit_code"]).where("owner_id", "=", ownerId).where("id", "=", entry.node_id).executeTakeFirst();
        const ended = !node || node.state === "finished" || node.state === "removed" || node.agent_status === "done";
        if (ended) {
          row = (await db.updateTable("agent_race_entries").set({ state: "done", finished_at: now() }).where("id", "=", entry.id).where("state", "=", "running")
            .returningAll().executeTakeFirst()) ?? row;
        }
      }
      if (row.state === "done") startTests(ownerId, race, row);
      if ((row.state === "running" || row.state === "done") && row.worktree_path && race.base_commit) {
        const stat = await git.numstat(row.worktree_path, race.base_commit);
        if (stat) {
          row = (await db.updateTable("agent_race_entries").set({ files_changed: stat.files, additions: stat.additions, deletions: stat.deletions })
            .where("id", "=", row.id).returningAll().executeTakeFirst()) ?? row;
        }
      }
      next.push(row);
    }
    if (race.state === "running" && next.every((entry) => entry.state === "done" || entry.state === "failed")) {
      await db.transaction().execute(async (trx) => {
        const updated = await trx.updateTable("agent_races").set({ state: "finished", finished_at: now(), revision: sql<number>`revision + 1` })
          .where("id", "=", race.id).where("state", "=", "running").returningAll().executeTakeFirst();
        if (updated) {
          await appendAgentEvent(trx, { ownerId, type: "race.state", subjectKind: "race", subjectId: race.id, revision: updated.revision, payload: { raceId: race.id, state: "finished" }, at: now() });
          race.state = updated.state;
          race.revision = updated.revision;
        }
      });
    }
    return next;
  }

  return {
    async create(ownerId, input) {
      const at = now();
      const result = await db.transaction().execute(async (trx) => {
        await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`matrix-agents-races:${ownerId}`}, 0))`.execute(trx);
        const existing = await trx.selectFrom("agent_races").selectAll().where("owner_id", "=", ownerId).where("client_request_id", "=", input.clientRequestId).executeTakeFirst();
        if (existing) return { race: existing, fresh: false };
        const running = await trx.selectFrom("agent_races").select(sql<string>`count(*)`.as("n")).where("owner_id", "=", ownerId).where("state", "=", "running").executeTakeFirstOrThrow();
        if (Number(running.n) >= RACE_MAX_CONCURRENT) throw new AgentsError("rate_limited");
        const id = randomUUID();
        const race = await trx.insertInto("agent_races").values({
          id, owner_id: ownerId, client_request_id: input.clientRequestId, project_id: input.projectId, task: input.task,
          base_ref: input.baseRef ?? "main", base_commit: null, test_command: input.testCommand ?? null, state: "running",
          winner_entry_id: null, revision: 1, created_at: at, finished_at: null,
        }).returningAll().executeTakeFirstOrThrow();
        const seen = new Map<string, number>();
        for (const [position, entry] of input.entries.entries()) {
          // Branch names are built here from the race id and the harness enum, never from free text.
          const count = (seen.get(entry.harness) ?? 0) + 1;
          seen.set(entry.harness, count);
          await trx.insertInto("agent_race_entries").values({
            id: randomUUID(), race_id: id, position, harness: entry.harness, model: entry.model ?? null, computer_id: entry.computerId ?? null,
            branch: `race/${id.slice(0, 6)}/${entry.harness}${count > 1 ? `-${count}` : ""}`, worktree_id: null, worktree_path: null,
            node_id: null, workspace_id: null, tab_id: null, state: "pending", failure: null, started_at: null, finished_at: null,
            cost_usd: null, tokens: null, tests_passed: null, tests_total: null, files_changed: null, additions: null, deletions: null,
          }).execute();
        }
        await appendAgentEvent(trx, { ownerId, type: "race.state", subjectKind: "race", subjectId: id, revision: 1, payload: { raceId: id, state: "running" }, at });
        return { race, fresh: true };
      });
      const entries = await db.selectFrom("agent_race_entries").selectAll().where("race_id", "=", result.race.id).execute();
      if (result.fresh) {
        capture("agents_race_created", { entries: entries.length, has_tests: Boolean(result.race.test_command) });
        changed(ownerId);
        // Worktrees and spawns run after the race row commits, never inside its transaction.
        for (const entry of entries) {
          const task = launch(ownerId, result.race, entry).catch((error: unknown) => {
            console.warn("[agents] race entry launch failed:", error instanceof Error ? error.name : "unknown_error");
          }).finally(() => background.delete(task));
          background.add(task);
        }
      }
      return { race: toRace(result.race, entries), replayed: !result.fresh };
    },

    async get(ownerId, raceId) {
      const { race, entries } = await loadRace(ownerId, raceId);
      return toRace(race, await refresh(ownerId, race, entries));
    },

    async list(ownerId) {
      const races = await db.selectFrom("agent_races").selectAll().where("owner_id", "=", ownerId).orderBy("created_at", "desc").limit(50).execute();
      if (races.length === 0) return [];
      const entries = await db.selectFrom("agent_race_entries").selectAll().where("race_id", "in", races.map((race) => race.id)).execute();
      return races.map((race) => toRace(race, entries.filter((entry) => entry.race_id === race.id)));
    },

    async cancel(ownerId, raceId, baseRevision) {
      const updated = await db.transaction().execute(async (trx) => {
        const row = await trx.updateTable("agent_races").set({ state: "cancelled", finished_at: now(), revision: sql<number>`revision + 1` })
          .where("owner_id", "=", ownerId).where("id", "=", raceId).where("state", "=", "running").where("revision", "=", baseRevision)
          .returningAll().executeTakeFirst();
        if (!row) {
          const exists = await trx.selectFrom("agent_races").select("id").where("owner_id", "=", ownerId).where("id", "=", raceId).executeTakeFirst();
          throw new AgentsError(exists ? "stale_revision" : "not_found");
        }
        await appendAgentEvent(trx, { ownerId, type: "race.state", subjectKind: "race", subjectId: raceId, revision: row.revision, payload: { raceId, state: "cancelled" }, at: now() });
        return row;
      });
      const entries = await db.selectFrom("agent_race_entries").selectAll().where("race_id", "=", raceId).execute();
      // Stop the racers outside the transaction; worktrees and branches stay for review.
      await Promise.allSettled(entries.filter((entry) => entry.node_id && entry.state === "running").map((entry) => options.nodes.stop(ownerId, entry.node_id!)));
      changed(ownerId);
      return toRace(updated, entries);
    },

    async pick(ownerId, raceId, input) {
      const { race, entries } = await loadRace(ownerId, raceId);
      const winner = entries.find((entry) => entry.id === input.entryId);
      if (!winner) throw new AgentsError("not_found");
      if (winner.state !== "done" && winner.state !== "running") throw new AgentsError("conflict");
      // Vacuous truth: no "winner" by tests that never ran, unless the person says so.
      if (winner.tests_total === null && !input.confirmNoTests) throw new AgentsError("conflict", { needsConfirm: "no_tests" });
      const updated = await db.transaction().execute(async (trx) => {
        const row = await trx.updateTable("agent_races").set({ state: "picked", winner_entry_id: winner.id, revision: sql<number>`revision + 1` })
          .where("owner_id", "=", ownerId).where("id", "=", raceId).where("state", "in", ["running", "finished"]).where("revision", "=", input.baseRevision)
          .returningAll().executeTakeFirst();
        if (!row) throw new AgentsError("stale_revision");
        await appendAgentEvent(trx, { ownerId, type: "race.state", subjectKind: "race", subjectId: raceId, revision: row.revision, payload: { raceId, state: "picked", winnerEntryId: winner.id }, at: now() });
        return row;
      });
      changed(ownerId);
      capture("agents_race_picked", { entries: entries.length, has_tests: winner.tests_total !== null });
      // After the undo window, if it is still picked: stop the losers and remove their worktrees (branches stay).
      const pickedRevision = updated.revision;
      const cleanup = new Promise((resolve) => setTimeout(resolve, RACE_PICK_UNDO_MS)).then(async () => {
        const current = await db.selectFrom("agent_races").select(["state", "revision"]).where("id", "=", raceId).executeTakeFirst();
        if (!current || current.state !== "picked" || current.revision !== pickedRevision) return;
        for (const loser of entries.filter((entry) => entry.id !== winner.id)) {
          if (loser.node_id && loser.state === "running") await options.nodes.stop(ownerId, loser.node_id).catch((error: unknown) => {
            console.warn("[agents] race loser stop failed:", error instanceof Error ? error.name : "unknown_error");
          });
          if (loser.worktree_id && options.worktrees.remove) await options.worktrees.remove({ projectSlug: race.project_id, worktreeId: loser.worktree_id }).catch((error: unknown) => {
            console.warn("[agents] race worktree removal failed:", error instanceof Error ? error.name : "unknown_error");
          });
        }
      }).catch((error: unknown) => {
        console.warn("[agents] race cleanup failed:", error instanceof Error ? error.name : "unknown_error");
      }).finally(() => background.delete(cleanup));
      background.add(cleanup);
      return toRace(updated, entries);
    },

    async unpick(ownerId, raceId, baseRevision) {
      const updated = await db.transaction().execute(async (trx) => {
        const row = await trx.updateTable("agent_races").set({ state: "finished", winner_entry_id: null, revision: sql<number>`revision + 1` })
          .where("owner_id", "=", ownerId).where("id", "=", raceId).where("state", "=", "picked").where("revision", "=", baseRevision)
          .returningAll().executeTakeFirst();
        if (!row) throw new AgentsError("stale_revision");
        await appendAgentEvent(trx, { ownerId, type: "race.state", subjectKind: "race", subjectId: raceId, revision: row.revision, payload: { raceId, state: "finished" }, at: now() });
        return row;
      });
      changed(ownerId);
      const entries = await db.selectFrom("agent_race_entries").selectAll().where("race_id", "=", raceId).execute();
      return toRace(updated, entries);
    },

    async saveBenchmark(ownerId, raceId) {
      const { race, entries } = await loadRace(ownerId, raceId);
      const row = await db.insertInto("agent_race_benchmarks").values({
        id: randomUUID(), owner_id: ownerId, race_id: race.id, project_id: race.project_id, task: race.task, base_commit: race.base_commit,
        test_command: race.test_command, created_at: now(),
        entries: JSON.stringify(entries.sort((a, b) => a.position - b.position).map((entry) => ({ harness: entry.harness, ...(entry.model ? { model: entry.model } : {}) }))),
      }).returningAll().executeTakeFirstOrThrow();
      return RaceBenchmarkSchema.parse({
        id: row.id, raceId: row.race_id, projectId: row.project_id, task: row.task, baseCommit: row.base_commit, testCommand: row.test_command,
        entries: typeof row.entries === "string" ? JSON.parse(row.entries) : row.entries, createdAt: iso(row.created_at as Date),
      });
    },

    async rerunBenchmark(ownerId, benchmarkId, clientRequestId) {
      const bench = await db.selectFrom("agent_race_benchmarks").selectAll().where("owner_id", "=", ownerId).where("id", "=", benchmarkId).executeTakeFirst();
      if (!bench) throw new AgentsError("not_found");
      const entries = (typeof bench.entries === "string" ? JSON.parse(bench.entries) : bench.entries) as CreateRaceRequest["entries"];
      // Same task from the benchmark's base commit, so the scores compare like for like.
      const { race } = await this.create(ownerId, {
        projectId: bench.project_id, task: bench.task, entries, clientRequestId,
        ...(bench.base_commit ? { baseRef: bench.base_commit } : {}), ...(bench.test_command ? { testCommand: bench.test_command } : {}),
      });
      return race;
    },

    async reconcile(ownerId) {
      const stuck = await db.updateTable("agent_race_entries").set({ state: "failed", failure: "crash" })
        .where("state", "=", "pending")
        .where("race_id", "in", db.selectFrom("agent_races").select("id").where("owner_id", "=", ownerId).where("state", "=", "running"))
        .returning("id").execute();
      if (stuck.length > 0) changed(ownerId);
      return stuck.length;
    },

    async close() {
      // Test processes are killed on shutdown (process group), then their promises settle.
      for (const controller of testing.values()) controller.abort();
      await Promise.allSettled([...background]);
    },
  };
}
