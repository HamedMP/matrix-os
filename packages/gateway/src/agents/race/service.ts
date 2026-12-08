import { execFile, spawn as spawnProcess } from "node:child_process";
import { safeAnalytics, type AgentsAnalytics } from "../analytics.js";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readlink, realpath } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { sql, type Kysely, type Selectable, type Transaction, type Updateable } from "kysely";
import {
  RACE_MAX_CONCURRENT, RACE_PICK_UNDO_MS, RaceBenchmarkSchema, RaceSchema, type CreateRaceRequest, type MergeRaceRequest, type MergeRaceResult,
  type Race, type RaceBenchmark, type RaceDiff, type SpawnHarness,
} from "@matrix-os/contracts/agents-orchestration";
import { buildPatch, findOverlaps, parseUnifiedDiff, type DiffFile, type PickedHunk } from "./merge-hunks.js";
import type { AgentRaceEntriesTable, AgentRacesTable, AgentsDatabase } from "../database.js";
import { appendAgentEvent } from "../events.js";
import { AgentsError } from "../errors.js";
import { fenceAgentsError } from "../terminal-errors.js";
import type { SpawnService } from "../spawn-service.js";
import type { NodesService } from "../nodes-service.js";
import { parseTestCommand, runTests, type TestRunResult } from "./test-runner.js";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 10_000;
const MAX_DIFF_FILES = 500;
const MAX_DIFF_BYTES = 2 * 1024 * 1024;
/** New (untracked) files shown and counted as part of a racer's diff; larger, binary or oddly named ones are left out of both. */
const MAX_UNTRACKED_FILES = 200;
const MAX_UNTRACKED_BYTES = 1024 * 1024;
const PLAIN_PATH = /^[^\u0000-\u001f\u007f"\\]+$/;
/** How long a cancel waits for launches that already hold their claim; after it they stop themselves. */
const LAUNCH_DRAIN_MS = 15_000;
const RECONCILE_MAX_ENTRIES = 200;
/** Staging and committing a loser's uncommitted work may touch many files. */
const SNAPSHOT_TIMEOUT_MS = 60_000;
/** The service's own reconcile: entries follow their agents, tests start, due cleanups run. */
const RACE_SWEEP_MS = 2_000;
const SWEEP_MAX_RACES = 50;
/**
 * Race test commands at once. They still run in the gateway's resource domain (the terminal
 * runtime has no bounded-job API yet), so the cap keeps a few heavy suites from starving it.
 */
const MAX_CONCURRENT_TESTS = 2;
/** A cleanup claimed by a process that died is taken over after this long. */
const CLEANUP_RECLAIM_MS = 60_000;
const SAFE_REF = /^[A-Za-z0-9._/-]{1,200}$/;

type RaceRow = Selectable<AgentRacesTable>;
type EntryRow = Selectable<AgentRaceEntriesTable>;
type Trx = Transaction<AgentsDatabase>;

/** The worktree manager, narrowed (race/worktrees.ts). Paths come only from it, never from input. */
export interface RaceWorktrees {
  create(input: { projectSlug: string; branch: string; baseRef?: string }): Promise<{ ok: true; id: string; path: string } | { ok: false }>;
  /**
   * Removes a worktree; its branch stays (RAC-6). Resolves false when the worktree was kept:
   * without `discardChanges` one that still has uncommitted work is never removed.
   */
  remove?(input: { projectSlug: string; worktreeId: string; discardChanges?: boolean }): Promise<boolean>;
  /** The project's configured default branch, for a race that names no base. */
  defaultBaseRef?(projectSlug: string): Promise<string | null>;
}

/** `git` in a worktree with a timeout and an output cap; nothing from input reaches argv but a commit hash. */
export interface RaceGit {
  headCommit(cwd: string): Promise<string | null>;
  /** The totals of `diff`: what the race counts is exactly what Compare and Merge can show. */
  numstat(cwd: string, baseCommit: string): Promise<{ files: number; additions: number; deletions: number } | null>;
  /**
   * RAC-6: commits everything uncommitted (untracked files included) onto the worktree's own
   * branch. "clean" and "saved" mean nothing is left in the worktree that its branch does not
   * hold; "uncaptured" means files a commit cannot take (ignored ones) remain, and "failed"
   * that the work is not saved. Only the first two allow removing the worktree.
   */
  snapshot?(cwd: string): Promise<"clean" | "saved" | "failed" | "uncaptured">;
  /** RAC-5: the unified diff of the worktree against the base, new files included (2 MiB cap), or null. */
  diff?(cwd: string, baseCommit: string): Promise<string | null>;
  /** RAC-7: apply a patch to the index and commit; leaves the worktree untouched when it does not apply. */
  applyAndCommit?(cwd: string, patch: string, message: string): Promise<{ ok: true; commit: string } | { ok: false }>;
}

/** git with stdin, a timeout and an output cap (no shell). */
function gitWithInput(cwd: string, args: readonly string[], input: string): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawnProcess("git", [...args], { cwd, stdio: ["pipe", "ignore", "ignore"] });
    const timer = setTimeout(() => child.kill("SIGKILL"), GIT_TIMEOUT_MS);
    child.on("error", (error) => {
      clearTimeout(timer);
      console.warn("[agents] git failed to start:", (error as NodeJS.ErrnoException).code ?? error.name);
      resolve(null);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
    child.stdin.on("error", (error) => console.warn("[agents] git stdin failed:", (error as NodeJS.ErrnoException).code ?? error.name));
    child.stdin.end(input);
  });
}

export const defaultRaceGit: RaceGit = {
  async diff(cwd, baseCommit) {
    if (!/^[0-9a-f]{40}$/.test(baseCommit)) return null;
    try {
      const { stdout } = await execFileAsync("git", ["diff", "--no-color", "--no-ext-diff", "--unified=3", baseCommit, "--"], { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_DIFF_BYTES });
      // `git diff` leaves out files git does not track yet: a racer that only adds files is not "no changes".
      return stdout + await untrackedDiff(cwd, MAX_DIFF_BYTES - Buffer.byteLength(stdout));
    } catch (error: unknown) {
      console.warn("[agents] race diff failed:", error instanceof Error ? error.name : "unknown_error");
      return null;
    }
  },
  async applyAndCommit(cwd, patch, message) {
    if (patch.length > MAX_DIFF_BYTES) return { ok: false };
    // Check first so a patch that does not apply leaves nothing half-applied.
    if (await gitWithInput(cwd, ["apply", "--check", "--index", "-"], patch) !== 0) return { ok: false };
    if (await gitWithInput(cwd, ["apply", "--index", "-"], patch) !== 0) return { ok: false };
    try {
      await execFileAsync("git", ["-c", "user.name=Matrix race", "-c", "user.email=race@matrix.invalid", "commit", "--no-verify", "-q", "-m", message], { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 1024 });
      const commit = await this.headCommit(cwd);
      return commit ? { ok: true, commit } : { ok: false };
    } catch (error: unknown) {
      console.warn("[agents] race merge commit failed:", error instanceof Error ? error.name : "unknown_error");
      return { ok: false };
    }
  },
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
    // Counted from the same diff Compare and Merge read, so the totals never name a change they cannot show.
    const text = await defaultRaceGit.diff!(cwd, baseCommit);
    if (text === null) return null;
    const files = parseUnifiedDiff(text).slice(0, MAX_DIFF_FILES);
    const hunks = files.flatMap((file) => file.hunks);
    return {
      files: files.length,
      additions: hunks.reduce((sum, hunk) => sum + hunk.additions, 0),
      deletions: hunks.reduce((sum, hunk) => sum + hunk.deletions, 0),
    };
  },
  async snapshot(cwd) {
    try {
      const status = await execFileAsync("git", ["status", "--porcelain"], { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_DIFF_BYTES });
      const dirty = status.stdout.trim().length > 0;
      if (dirty) {
        await execFileAsync("git", ["add", "-A"], { cwd, timeout: SNAPSHOT_TIMEOUT_MS, maxBuffer: 64 * 1024 });
        await execFileAsync("git", ["-c", "user.name=Matrix race", "-c", "user.email=race@matrix.invalid", "commit", "--no-verify", "-q", "-m", "Race snapshot: uncommitted work"],
          { cwd, timeout: SNAPSHOT_TIMEOUT_MS, maxBuffer: 64 * 1024 });
      }
      // A commit never takes ignored files, and something may have been written meanwhile: whatever is left keeps the worktree.
      const left = await execFileAsync("git", ["status", "--porcelain", "--ignored"], { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_DIFF_BYTES });
      if (left.stdout.trim().length > 0) return "uncaptured";
      return dirty ? "saved" : "clean";
    } catch (error: unknown) {
      console.warn("[agents] race snapshot failed:", error instanceof Error ? error.name : "unknown_error");
      return "failed";
    }
  },
};

/** New files as new-file hunks, within `budget` bytes; regular, small text files with plain names only. */
async function untrackedDiff(cwd: string, budget: number): Promise<string> {
  const listed = await execFileAsync("git", ["ls-files", "--others", "--exclude-standard", "-z"], { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_DIFF_BYTES });
  const root = await realpath(cwd);
  let out = "";
  for (const path of listed.stdout.split("\0").filter(Boolean).slice(0, MAX_UNTRACKED_FILES)) {
    const text = PLAIN_PATH.test(path) ? await newFileDiff(root, path) : null;
    if (text === null) continue;
    budget -= Buffer.byteLength(text);
    if (budget < 0) break;
    out += text;
  }
  return out;
}

/** One untracked file as the patch `git diff` would print for it once added; null when it is not a small text file. */
async function newFileDiff(cwd: string, path: string): Promise<string | null> {
  try {
    const target = join(cwd, path);
    const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let data: Buffer;
    let mode: number;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size === 0 || stat.size > MAX_UNTRACKED_BYTES) return null;
      // O_NOFOLLOW protects the leaf. Verify the opened file's path as well, since a
      // directory in the checkout may have been replaced while Git was listing files.
      if (process.platform === "linux") {
        if (await readlink(`/proc/self/fd/${file.fd}`) !== target) return null;
      } else {
        if (await realpath(target) !== target) return null;
        const current = await lstat(target);
        if (current.dev !== stat.dev || current.ino !== stat.ino) return null;
      }
      mode = stat.mode;
      data = Buffer.allocUnsafe(stat.size + 1);
      let offset = 0;
      while (offset < data.length) {
        const { bytesRead } = await file.read(data, offset, data.length - offset, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      if (offset !== stat.size) return null;
      data = data.subarray(0, offset);
    } finally {
      await file.close();
    }
    const text = data.toString("utf8");
    // Binary or not UTF-8: a text patch would not reproduce the file.
    if (data.includes(0) || !Buffer.from(text, "utf8").equals(data)) return null;
    const lines = text.split("\n");
    const endsWithNewline = lines.at(-1) === "";
    if (endsWithNewline) lines.pop();
    return `${[
      `diff --git a/${path} b/${path}`, `new file mode ${mode & 0o111 ? "100755" : "100644"}`, "--- /dev/null", `+++ b/${path}`,
      `@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`), ...(endsWithNewline ? [] : ["\\ No newline at end of file"]),
    ].join("\n")}\n`;
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ELOOP") console.warn("[agents] race untracked file unreadable:", code ?? "unknown_error");
    return null;
  }
}

/** The spawn request id of an entry's one launch: a restart finds the node that launch saved by it. */
function launchRequestId(entryId: string): string {
  return `race-${entryId.replaceAll("-", "")}`.slice(0, 64);
}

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
  /** RAC-5: each racer's hunks per file against the base commit. */
  diff(ownerId: string, raceId: string): Promise<RaceDiff>;
  /** RAC-7: the picked hunks onto the base as race/<id6>/merged; overlaps are a conflict, never resolved. */
  merge(ownerId: string, raceId: string, input: MergeRaceRequest): Promise<MergeRaceResult>;
  /** Startup: an entry left pending by a crash between the race commit and its worktree fails with Retry. */
  reconcile(ownerId: string): Promise<number>;
  /**
   * One reconcile pass (the service also runs it on a timer): entries follow their agents, tests
   * start, races finish and due pick cleanups run, whether or not anyone reads a race.
   */
  advance(): Promise<void>;
  close(): Promise<void>;
}

/** What a race needs from a test run (the captured output stays with the runner). */
export type RaceTestRunner = (input: { argv: readonly string[]; cwd: string; signal: AbortSignal }) => Promise<Pick<TestRunResult, "exitCode" | "counts" | "timedOut">>;

/**
 * The project's execution fence (collaboration), by project slug: runs `operation` once the
 * project admits it and throws when the project refuses. It is one queue per project and not
 * re-entrant, so nothing admitted here calls it again (terminal launches and stops admit themselves).
 */
export type RaceProjectAdmission = <T>(projectId: string, kind: "write" | "run", operation: () => Promise<T>) => Promise<T>;

export function createRaceService(options: {
  db: Kysely<AgentsDatabase>;
  spawn: SpawnService;
  nodes: NodesService;
  worktrees: RaceWorktrees;
  git?: RaceGit;
  /** RAC-4 test runs; the default spawns argv in the worktree (tests inject a fake). */
  testRunner?: RaceTestRunner;
  /** Worktree operations and test starts pass it; without it (no collaboration database) they run unfenced. */
  admitProject?: RaceProjectAdmission;
  /** How long a cancel waits for launches that hold their claim (tests shorten it). */
  launchDrainMs?: number;
  homePath?: string;
  now?: () => Date;
  onChange?: (ownerId: string) => void;
  analytics?: AgentsAnalytics;
  /** How often the service reconciles on its own; 0 turns the timer off (tests call `advance`). */
  sweepMs?: number;
}): RaceService {
  const capture = safeAnalytics(options.analytics);
  const { db } = options;
  const git = options.git ?? defaultRaceGit;
  const now = options.now ?? (() => new Date());
  const background = new Set<Promise<unknown>>();
  // At most MAX_CONCURRENT_TESTS runs, one per entry.
  const testing = new Map<string, { raceId: string; controller: AbortController; done: Promise<void> }>();
  // One per pick still inside its undo window; bounded by the 50 races an owner keeps listed.
  const undoTimers = new Set<NodeJS.Timeout>();
  // Launches this process is running, by entry; an entry lives only while its launch does (at most 3 races × 4 entries).
  const launching = new Map<string, Promise<void>>();
  let closed = false;
  const testRunner: RaceTestRunner = options.testRunner ?? ((input) => runTests({ ...input, home: options.homePath ?? input.cwd }));
  const admit: RaceProjectAdmission = options.admitProject ?? ((_projectId, _kind, operation) => operation());
  const NOT_STARTED = { exitCode: null, counts: null, timedOut: false } as const;

  /** Starts the test command under the project's fence (the start, not the whole run); a refusal is a run that did not start. */
  async function admitTestStart(race: RaceRow, entryId: string, argv: readonly string[], cwd: string, signal: AbortSignal) {
    try {
      return await admit(race.project_id, "run", () => db.transaction().execute(async (trx) => {
        // Cancel and Pick acquire this same row lock. Read again after project admission,
        // which may have queued a sweep that still held an older race snapshot.
        const current = await trx.selectFrom("agent_races").select(["state", "winner_entry_id"])
          .where("id", "=", race.id).where("owner_id", "=", race.owner_id).forUpdate().executeTakeFirst();
        if (signal.aborted || !current || current.state === "cancelled"
          || (current.state === "picked" && current.winner_entry_id !== entryId)) return null;
        // Start under the lock and release it before awaiting the command.
        const result = testRunner({ argv, cwd, signal }).catch((error: unknown) => {
          console.warn("[agents] race test command failed:", error instanceof Error ? error.name : "unknown_error");
          return null;
        });
        return { result };
      }));
    } catch (error: unknown) {
      console.warn("[agents] race tests not admitted:", error instanceof Error ? error.name : "unknown_error");
      return { result: Promise.resolve(NOT_STARTED) };
    }
  }

  /** RAC-4: when a racer is done, run the race's test command once in its worktree. */
  async function startTests(ownerId: string, race: RaceRow, entry: EntryRow): Promise<void> {
    if (closed || !race.test_command || !entry.worktree_path || entry.tests_finished_at !== null || entry.cleanup !== null || testing.has(entry.id)) return;
    if (race.state === "cancelled" || (race.state === "picked" && race.winner_entry_id !== entry.id)) return;
    // Over the cap: the next sweep starts it once a slot is free.
    if (testing.size >= MAX_CONCURRENT_TESTS) return;
    const argv = parseTestCommand(race.test_command);
    const controller = new AbortController();
    const start = argv
      ? admitTestStart(race, entry.id, argv, entry.worktree_path, controller.signal)
      : Promise.resolve({ result: Promise.resolve(NOT_STARTED) });
    const done = start.then((launch) => launch?.result ?? null).then(async (result) => {
      if (!result || controller.signal.aborted) return;
      // The run is saved as finished whatever its output: null counts must not start it again.
      const saved = await db.transaction().execute(async (trx) => {
        const row = await trx.updateTable("agent_race_entries").set({
          tests_passed: result.counts?.passed ?? null, tests_total: result.counts?.total ?? null, tests_exit_code: result.exitCode, tests_finished_at: now(),
        }).where("id", "=", entry.id).where("tests_finished_at", "is", null).returningAll().executeTakeFirst();
        if (row) await appendProgress(trx, ownerId, row, { tests: "finished" });
        return row;
      });
      if (saved) changed(ownerId);
    }).catch((error: unknown) => {
      console.warn("[agents] race tests failed:", error instanceof Error ? error.name : "unknown_error");
    }).finally(() => {
      testing.delete(entry.id);
      background.delete(done);
    });
    testing.set(entry.id, { raceId: entry.race_id, controller, done });
    background.add(done);
    // Let an unfenced sweep finish starting the command. Admission may be queued
    // behind a project operation, so a fenced sweep leaves that work in the background.
    if (!options.admitProject) await start;
  }

  /** Stops the matching test commands (process group) and waits until they are gone. */
  async function abortTests(match: (entryId: string, raceId: string) => boolean): Promise<void> {
    const hit = [...testing].filter(([entryId, run]) => match(entryId, run.raceId)).map(([, run]) => run);
    for (const run of hit) run.controller.abort();
    await Promise.allSettled(hit.map((run) => run.done));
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
      testCommand: race.test_command, state: race.state, winnerEntryId: race.winner_entry_id, mergedBranch: race.merged_branch ?? null, revision: race.revision,
      createdAt: iso(race.created_at as Date)!,
      entries: entries.sort((a, b) => a.position - b.position).map((entry) => ({
        id: entry.id, harness: entry.harness, model: entry.model, branch: entry.branch, nodeId: entry.node_id,
        workspaceId: entry.workspace_id, tabId: entry.tab_id, state: entry.state, failure: entry.failure,
        metrics: {
          timeMs: entry.started_at ? Math.max(0, ((entry.finished_at as Date | null)?.getTime() ?? at) - (entry.started_at as Date).getTime()) : null,
          costUsd: entry.cost_usd === null ? null : Number(entry.cost_usd),
          tokens: entry.tokens, testsPassed: entry.tests_passed, testsTotal: entry.tests_total,
          testsRan: entry.tests_finished_at !== null, testsExitCode: entry.tests_exit_code,
          filesChanged: entry.files_changed, additions: entry.additions, deletions: entry.deletions,
        },
        worktreeState: entry.cleanup,
      })),
    });
  }

  /** Each racer's parsed diff against the base; racers without a worktree or a readable diff are listed apart. */
  async function entryDiffs(race: RaceRow, entries: readonly EntryRow[]): Promise<{ diffs: Map<string, DiffFile[]>; unavailable: string[] }> {
    const diffs = new Map<string, DiffFile[]>();
    const unavailable: string[] = [];
    for (const entry of [...entries].sort((a, b) => a.position - b.position)) {
      const text = entry.worktree_path && entry.cleanup !== "removed" && race.base_commit && git.diff ? await git.diff(entry.worktree_path, race.base_commit) : null;
      if (text === null) unavailable.push(entry.id);
      else diffs.set(entry.id, parseUnifiedDiff(text));
    }
    return { diffs, unavailable };
  }

  async function loadRace(ownerId: string, raceId: string) {
    const race = await db.selectFrom("agent_races").selectAll().where("owner_id", "=", ownerId).where("id", "=", raceId).executeTakeFirst();
    if (!race) throw new AgentsError("not_found");
    const entries = await db.selectFrom("agent_race_entries").selectAll().where("race_id", "=", raceId).execute();
    return { race, entries };
  }

  /** The entry's stream event; called last in the transaction that changed the entry. */
  async function appendProgress(trx: Trx, ownerId: string, entry: EntryRow, extra: Record<string, unknown> = {}): Promise<void> {
    await appendAgentEvent(trx, {
      ownerId, type: "race.entry.progress", subjectKind: "race", subjectId: entry.race_id, revision: 0,
      payload: { raceId: entry.race_id, entryId: entry.id, state: entry.state, failure: entry.failure, ...extra }, at: now(),
    });
  }

  /** One entry state change (CAS on its current state) and its stream event, committed together. */
  async function changeEntry(ownerId: string, entry: Pick<EntryRow, "id" | "race_id">, from: "pending" | "running", set: Updateable<AgentRaceEntriesTable>) {
    const result = await db.transaction().execute(async (trx) => {
      const failed = set.state === "failed";
      if (failed) {
        // Lock in the same order as launch and Pick. A failure invalidates any Pick
        // that read the entry before this transaction, even if other racers are still running.
        await trx.selectFrom("agent_races").select("id").where("owner_id", "=", ownerId)
          .where("id", "=", entry.race_id).forUpdate().executeTakeFirstOrThrow();
      }
      const updated = await trx.updateTable("agent_race_entries").set(set).where("id", "=", entry.id).where("state", "=", from).returningAll().executeTakeFirst();
      if (!updated) return undefined;
      const race = failed ? await trx.updateTable("agent_races").set({ revision: sql<number>`revision + 1` })
        .where("owner_id", "=", ownerId).where("id", "=", entry.race_id)
        // Once picked, the revision is the owner's Undo token.
        .where("state", "in", ["running", "finished"]).returningAll().executeTakeFirst() : undefined;
      await appendProgress(trx, ownerId, updated);
      return { entry: updated, race };
    });
    if (result) changed(ownerId);
    return result;
  }

  /** True once the agent is known not to be running: its stop went through, or it had already ended. */
  async function confirmStopped(ownerId: string, nodeId: string): Promise<boolean> {
    try {
      await options.nodes.stop(ownerId, nodeId);
      return true;
    } catch (error: unknown) {
      console.warn("[agents] race agent stop failed:", error instanceof Error ? error.name : "unknown_error");
      const node = await db.selectFrom("agent_nodes").select("state").where("owner_id", "=", ownerId).where("id", "=", nodeId).executeTakeFirst();
      return !node || (node.state !== "live" && node.state !== "starting");
    }
  }

  /** The node an entry's launch saved (spawn records it under the launch's request id), if it got that far. */
  async function launchedNodeId(ownerId: string, entryId: string): Promise<string | null> {
    const request = await db.selectFrom("agent_spawn_requests").select("node_id").where("owner_id", "=", ownerId)
      .where("client_request_id", "=", launchRequestId(entryId)).executeTakeFirst();
    return request?.node_id ?? null;
  }

  /** Waits for the launches to settle, at most `ms`. */
  async function settledWithin(launches: ReadonlyArray<Promise<void>>, ms: number): Promise<void> {
    if (launches.length === 0) return;
    let timer: NodeJS.Timeout | undefined;
    const bound = new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); });
    await Promise.race([Promise.allSettled(launches), bound]);
    clearTimeout(timer);
  }

  /** One entry: worktree, then the agent in it. Failures stay on this entry (RAC-1). */
  async function launch(ownerId: string, race: RaceRow, entry: EntryRow): Promise<void> {
    // The worktree and its branch are written into the project: a fenced or shared project refuses them.
    const made = await admit(race.project_id, "write", () => options.worktrees.create({ projectSlug: race.project_id, branch: entry.branch, baseRef: race.base_ref }))
      .catch((error: unknown): { ok: false } => {
        console.warn("[agents] race worktree not admitted:", error instanceof Error ? error.name : "unknown_error");
        return { ok: false };
      });
    if (!made.ok) {
      await changeEntry(ownerId, entry, "pending", { state: "failed", failure: "worktree" });
      return;
    }
    const worktree = { id: made.id, path: made.path };
    // Every read happens before the claim, so nothing asynchronous sits between the claim and the terminal start.
    const commit = await git.headCommit(worktree.path);
    if (commit) await db.updateTable("agent_races").set({ base_commit: commit }).where("id", "=", race.id).where("base_commit", "is", null).execute();
    // The launch claim, under the race row lock that cancel and pick also take: either they committed
    // first (no terminal ever starts), or they see this claim and wait for the launch it stands for.
    const claim = await db.transaction().execute(async (trx) => {
      const locked = await trx.selectFrom("agent_races").select("state").where("id", "=", race.id).forUpdate().executeTakeFirst();
      if (locked?.state !== "running") return "lost";
      const row = await trx.updateTable("agent_race_entries").set({ launch_claimed_at: now(), worktree_id: worktree.id, worktree_path: worktree.path })
        .where("id", "=", entry.id).where("state", "=", "pending").where("launch_claimed_at", "is", null).returning("id").executeTakeFirst();
      return row ? "claimed" : "taken";
    });
    if (claim !== "claimed") {
      // Cancelled or picked before the claim: no agent starts, and the empty worktree goes (never forced).
      if (claim === "lost") {
        try {
          await admit(race.project_id, "write", async () => { await options.worktrees.remove?.({ projectSlug: race.project_id, worktreeId: worktree.id }); });
        } catch (error: unknown) {
          console.warn("[agents] unused race worktree not removed:", error instanceof Error ? error.name : "unknown_error");
        }
      }
      return;
    }
    let node: { id: string; workspaceId: string; tabId: string };
    try {
      // The terminal launch passes the project fence itself, resolved from the worktree folder.
      ({ node } = await options.spawn.spawn(ownerId, {
        target: "tab", harness: entry.harness as SpawnHarness, name: `${entry.harness} · race`, task: race.task,
        labels: { race: race.id.slice(0, 6), racer: entry.harness }, cwd: worktree.path, background: true,
        lifetime: "outlive", keep: true, pinSide: false, clientRequestId: launchRequestId(entry.id),
        // Another computer is refused by spawn (XC-3), never run here by mistake.
        ...(entry.computer_id ? { computerId: entry.computer_id } : {}),
      }, { kind: "user" }));
    } catch (error: unknown) {
      console.warn("[agents] race entry spawn failed:", error instanceof Error ? error.name : "unknown_error");
      await changeEntry(ownerId, entry, "pending", { state: "failed", failure: "spawn" });
      return;
    }
    // Registration is fenced on the race row: a cancel or pick either sees this entry running (and
    // stops it) or commits first, in which case this launch lost and stops its own agent.
    const running = await db.transaction().execute(async (trx) => {
      const locked = await trx.selectFrom("agent_races").select("state").where("id", "=", race.id).forUpdate().executeTakeFirst();
      const refs = { worktree_id: worktree.id, worktree_path: worktree.path, node_id: node.id, workspace_id: node.workspaceId, tab_id: node.tabId };
      if (locked?.state !== "running") {
        // Kept on the entry so review and pick cleanup can still find the worktree and the agent.
        await trx.updateTable("agent_race_entries").set(refs).where("id", "=", entry.id).where("state", "=", "pending").execute();
        return undefined;
      }
      const updated = await trx.updateTable("agent_race_entries").set({ ...refs, state: "running", started_at: now() })
        .where("id", "=", entry.id).where("state", "=", "pending").returningAll().executeTakeFirst();
      if (updated) await appendProgress(trx, ownerId, updated);
      return updated;
    });
    if (running) {
      changed(ownerId);
      return;
    }
    if (!await confirmStopped(ownerId, node.id)) console.warn("[agents] race agent outlived its race: stop it from Running");
  }

  /** Entries follow their agents: finished or reporting done → done; diff stats refreshed from git. */
  async function refresh(ownerId: string, race: RaceRow, entries: EntryRow[], stats: boolean): Promise<EntryRow[]> {
    const next: EntryRow[] = [];
    for (const entry of entries) {
      let row = entry;
      let ended = false;
      if (entry.state === "running" && entry.node_id) {
        const node = await db.selectFrom("agent_nodes").select(["state", "agent_status", "exit_code"]).where("owner_id", "=", ownerId).where("id", "=", entry.node_id).executeTakeFirst();
        ended = !node || node.state === "finished" || node.state === "removed" || node.state === "failed" || node.agent_status === "done";
        if (ended) {
          // An agent that said it was done is done; otherwise an error exit is a failure, not a result.
          const errored = node !== undefined && node.agent_status !== "done" && (node.state === "failed" || (node.exit_code !== null && node.exit_code !== 0));
          const change = await changeEntry(ownerId, entry, "running", errored ? { state: "failed", failure: "exit", finished_at: now() } : { state: "done", finished_at: now() });
          if (change) {
            row = change.entry;
            if (change.race) Object.assign(race, change.race);
          }
        }
      }
      if (row.state === "done") await startTests(ownerId, race, row);
      // Diff stats on a detail read and once more when the agent ends (the sweep itself runs no git).
      if ((stats || ended) && row.cleanup !== "removed" && (row.state === "running" || row.state === "done" || ended) && row.worktree_path && race.base_commit) {
        const stat = await git.numstat(row.worktree_path, race.base_commit);
        if (stat) {
          row = (await db.updateTable("agent_race_entries").set({ files_changed: stat.files, additions: stat.additions, deletions: stat.deletions })
            .where("id", "=", row.id).returningAll().executeTakeFirst()) ?? row;
        }
      }
      next.push(row);
    }
    if (race.state === "running" && next.every((entry) => entry.state === "done" || entry.state === "failed")) {
      const finished = await db.transaction().execute(async (trx) => {
        const updated = await trx.updateTable("agent_races").set({ state: "finished", finished_at: now(), revision: sql<number>`revision + 1` })
          .where("id", "=", race.id).where("state", "=", "running").returningAll().executeTakeFirst();
        if (updated) await appendAgentEvent(trx, { ownerId, type: "race.state", subjectKind: "race", subjectId: race.id, revision: updated.revision, payload: { raceId: race.id, state: "finished" }, at: now() });
        return updated;
      });
      if (finished) {
        race.state = finished.state;
        race.revision = finished.revision;
        changed(ownerId);
      }
    }
    return next;
  }

  /**
   * RAC-6 after the undo window: claim the race (CAS, so undo and cleanup cannot both win), then
   * for each loser stop its agent, save uncommitted work onto its branch and remove the worktree.
   * Whenever any of that is not certain the worktree is kept and marked, never forced away.
   */
  async function cleanup(ownerId: string, raceId: string): Promise<void> {
    const at = now();
    const race = await db.updateTable("agent_races").set({ cleanup_claimed_at: at })
      .where("owner_id", "=", ownerId).where("id", "=", raceId).where("state", "=", "picked").where("cleanup_done_at", "is", null).where("undo_until", "<=", at)
      .where((eb) => eb.or([eb("cleanup_claimed_at", "is", null), eb("cleanup_claimed_at", "<", new Date(at.getTime() - CLEANUP_RECLAIM_MS))]))
      .returningAll().executeTakeFirst();
    if (!race) return;
    // Entries are read after the claim: a loser that registered late is cleaned up too.
    const entries = await db.selectFrom("agent_race_entries").selectAll().where("race_id", "=", raceId).execute();
    for (const loser of entries.filter((entry) => entry.id !== race.winner_entry_id && entry.cleanup === null)) {
      let outcome: "removed" | "kept" | null = loser.worktree_id ? "kept" : null;
      try {
        await abortTests((entryId) => entryId === loser.id);
        // An unresolved launch may already have a terminal using this checkout.
        const stopped = loser.state !== "pending" && (loser.node_id
          ? await confirmStopped(ownerId, loser.node_id) : loser.launch_claimed_at === null);
        const { worktree_id: worktreeId, worktree_path: worktreePath } = loser;
        const { worktrees } = options;
        if (stopped && worktreeId && worktreePath && worktrees.remove) {
          // The snapshot commit and the removal write into the project: both pass its fence, in one admission.
          const gone = await admit(race.project_id, "write", async () => {
            const saved = git.snapshot ? await git.snapshot(worktreePath) : "clean";
            // Anything the branch does not hold (a failed snapshot, ignored files) keeps the worktree. `remove`
            // checks again right before it removes and never forces: a file written meanwhile stays too.
            return (saved === "clean" || saved === "saved") && await worktrees.remove!({ projectSlug: race.project_id, worktreeId });
          });
          if (gone) outcome = "removed";
        }
      } catch (error: unknown) {
        console.warn("[agents] race loser cleanup failed:", error instanceof Error ? error.name : "unknown_error");
      }
      if (outcome) await db.updateTable("agent_race_entries").set({ cleanup: outcome }).where("id", "=", loser.id).execute();
    }
    await db.updateTable("agent_races").set({ cleanup_done_at: now() }).where("id", "=", raceId).execute();
    changed(ownerId);
  }

  /** One pass over everything that moves without a request: running entries, pending tests, due cleanups. */
  async function sweep(): Promise<void> {
    if (closed) return;
    const races = await db.selectFrom("agent_races as r").selectAll("r")
      .where("r.state", "in", ["running", "finished", "picked"])
      .where((eb) => eb.or([
        eb("r.state", "=", "running"),
        eb.exists(eb.selectFrom("agent_race_entries as e").select("e.id").whereRef("e.race_id", "=", "r.id").where((inner) => inner.or([
          inner("e.state", "=", "running"),
          inner.and([inner("e.state", "=", "done"), inner("e.tests_finished_at", "is", null), inner("e.cleanup", "is", null), inner("r.test_command", "is not", null)]),
        ]))),
      ]))
      .orderBy("r.created_at", "asc").limit(SWEEP_MAX_RACES).execute();
    for (const race of races) {
      if (closed) return;
      const entries = await db.selectFrom("agent_race_entries").selectAll().where("race_id", "=", race.id).execute();
      await refresh(race.owner_id, race, entries, false);
    }
    const due = await db.selectFrom("agent_races").select(["id", "owner_id"]).where("state", "=", "picked").where("cleanup_done_at", "is", null)
      .where("undo_until", "<=", now()).orderBy("undo_until", "asc").limit(SWEEP_MAX_RACES).execute();
    for (const race of due) {
      if (closed) return;
      await cleanup(race.owner_id, race.id);
    }
  }

  // Sweeps run one after another (timer, undo timers and callers share this chain), so a cleanup never runs twice at once.
  let sweeping: Promise<void> = Promise.resolve();
  function advance(): Promise<void> {
    sweeping = sweeping.then(sweep).catch((error: unknown) => {
      console.warn("[agents] race sweep failed:", error instanceof Error ? error.name : "unknown_error");
    });
    return sweeping;
  }
  const sweepMs = options.sweepMs ?? RACE_SWEEP_MS;
  let timerSweepQueued = false;
  const sweepTimer = sweepMs > 0 ? setInterval(() => {
    // A slow pass is not queued behind itself.
    if (timerSweepQueued) return;
    timerSweepQueued = true;
    void advance().finally(() => { timerSweepQueued = false; });
  }, sweepMs) : null;
  sweepTimer?.unref?.();

  /** The project's own default branch when the request names no base; "main" only when it has none. */
  async function defaultBaseRef(projectId: string): Promise<string> {
    try {
      const ref = await options.worktrees.defaultBaseRef?.(projectId);
      if (ref && SAFE_REF.test(ref) && !ref.includes("..") && !ref.startsWith("-")) return ref;
    } catch (error: unknown) {
      console.warn("[agents] project default branch unreadable:", error instanceof Error ? error.name : "unknown_error");
    }
    return "main";
  }

  return {
    advance,

    async create(ownerId, input) {
      // A choice that cannot be applied is refused, not silently run as something else.
      if (input.entries.some((entry) => entry.model)) throw new AgentsError("invalid_request");
      if (input.testCommand && !parseTestCommand(input.testCommand)) throw new AgentsError("invalid_request");
      const baseRef = input.baseRef ?? await defaultBaseRef(input.projectId);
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
          base_ref: baseRef, base_commit: null, test_command: input.testCommand ?? null, state: "running",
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
          }).finally(() => {
            background.delete(task);
            launching.delete(entry.id);
          });
          background.add(task);
          launching.set(entry.id, task);
        }
      }
      return { race: toRace(result.race, entries), replayed: !result.fresh };
    },

    async get(ownerId, raceId) {
      const { race, entries } = await loadRace(ownerId, raceId);
      return toRace(race, await refresh(ownerId, race, entries, true));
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
      // Read after the commit. A launch takes its claim under the race row lock, so from here on no
      // new claim exists: an entry either never launches, or holds a claim and is still starting.
      const claimed = (await db.selectFrom("agent_race_entries").select(["id"]).where("race_id", "=", raceId)
        .where("state", "=", "pending").where("launch_claimed_at", "is not", null).execute()).map((entry) => entry.id);
      // A claim nothing here is launching was left by a gateway that exited: its agent, if it started, is stopped below.
      const orphaned = claimed.filter((id) => !launching.has(id));
      // Claims this process holds are waited for: each such launch sees the cancelled race when it
      // registers and stops its own agent before it settles. One that outlasts the wait still does.
      await settledWithin(claimed.flatMap((id) => launching.get(id) ?? []), options.launchDrainMs ?? LAUNCH_DRAIN_MS);
      const entries = await db.selectFrom("agent_race_entries").selectAll().where("race_id", "=", raceId).execute();
      const toStop = entries.filter((entry) => entry.node_id && entry.state === "running").map((entry) => entry.node_id!);
      for (const id of orphaned) {
        const nodeId = entries.find((entry) => entry.id === id)?.node_id ?? await launchedNodeId(ownerId, id);
        if (nodeId) toStop.push(nodeId);
      }
      // Outside the transaction: the race's test commands and racers stop; worktrees and branches stay for review.
      await abortTests((_entryId, testRaceId) => testRaceId === raceId);
      await Promise.all(toStop.map((nodeId) => confirmStopped(ownerId, nodeId)));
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
        // The undo deadline is stored with the pick, so cleanup survives a restart and never runs early.
        const at = now();
        const row = await trx.updateTable("agent_races").set({
          state: "picked", winner_entry_id: winner.id, revision: sql<number>`revision + 1`,
          undo_until: new Date(at.getTime() + RACE_PICK_UNDO_MS), cleanup_claimed_at: null, cleanup_done_at: null,
        }).where("owner_id", "=", ownerId).where("id", "=", raceId).where("state", "in", ["running", "finished"]).where("revision", "=", input.baseRevision)
          .returningAll().executeTakeFirst();
        if (!row) throw new AgentsError("stale_revision");
        await appendAgentEvent(trx, { ownerId, type: "race.state", subjectKind: "race", subjectId: raceId, revision: row.revision, payload: { raceId, state: "picked", winnerEntryId: winner.id }, at });
        return row;
      });
      changed(ownerId);
      capture("agents_race_picked", { entries: entries.length, has_tests: winner.tests_total !== null });
      // Cleanup runs from the sweep once the stored deadline has passed; this timer only makes it prompt.
      const timer = setTimeout(() => {
        undoTimers.delete(timer);
        void advance();
      }, RACE_PICK_UNDO_MS + 50);
      timer.unref?.();
      undoTimers.add(timer);
      return toRace(updated, entries);
    },

    async unpick(ownerId, raceId, baseRevision) {
      const updated = await db.transaction().execute(async (trx) => {
        // Not once cleanup has claimed the race: the losers may already be gone.
        const row = await trx.updateTable("agent_races").set({ state: "finished", winner_entry_id: null, undo_until: null, revision: sql<number>`revision + 1` })
          .where("owner_id", "=", ownerId).where("id", "=", raceId).where("state", "=", "picked").where("revision", "=", baseRevision)
          .where("cleanup_claimed_at", "is", null).returningAll().executeTakeFirst();
        if (!row) {
          const current = await trx.selectFrom("agent_races").select(["state", "revision", "cleanup_claimed_at"]).where("owner_id", "=", ownerId).where("id", "=", raceId).executeTakeFirst();
          throw new AgentsError(current?.state === "picked" && current.revision === baseRevision && current.cleanup_claimed_at !== null ? "conflict" : "stale_revision");
        }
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

    async diff(ownerId, raceId) {
      const { race, entries } = await loadRace(ownerId, raceId);
      const parsed = await entryDiffs(race, entries);
      const byPath = new Map<string, RaceDiff["files"][number]["entries"]>();
      for (const [entryId, files] of parsed.diffs) {
        for (const file of files) byPath.set(file.path, [...(byPath.get(file.path) ?? []), { entryId, hunks: file.hunks }]);
      }
      return {
        files: [...byPath].sort(([a], [b]) => a.localeCompare(b)).slice(0, 200).map(([path, list]) => ({ path, entries: list })),
        unavailableEntryIds: parsed.unavailable,
      };
    },

    async merge(ownerId, raceId, input) {
      const { race, entries } = await loadRace(ownerId, raceId);
      if (race.merged_branch || !race.base_commit) throw new AgentsError("conflict");
      const involved = entries.filter((entry) => input.hunks.some((pick) => pick.entryId === entry.id));
      const { diffs } = await entryDiffs(race, involved);
      const picks: PickedHunk[] = [];
      for (const pick of input.hunks) {
        const files = diffs.get(pick.entryId) ?? [];
        const file = files.find((candidate) => candidate.hunks.some((hunk) => hunk.id === pick.hunkId));
        // The racer moved on since the person looked: their pick no longer exists.
        if (!file) throw new AgentsError("conflict");
        picks.push({ entryId: pick.entryId, path: file.path, header: file.header, hunk: file.hunks.find((hunk) => hunk.id === pick.hunkId)! });
      }
      const conflicts = findOverlaps(picks);
      if (conflicts.length) return { state: "conflict", conflicts };
      const branch = `race/${race.id.slice(0, 6)}/merged`;
      const baseCommit = race.base_commit;
      // The merged branch is written into the project: one admission around the scratch worktree, the commit and its removal.
      const applied = await admit(race.project_id, "write", async () => {
        const worktree = await options.worktrees.create({ projectSlug: race.project_id, branch, baseRef: baseCommit });
        if (!worktree.ok) throw new AgentsError("unavailable");
        const result = git.applyAndCommit ? await git.applyAndCommit(worktree.path, buildPatch(picks), `Merge the best parts of race ${race.id.slice(0, 6)}`) : { ok: false as const };
        // A scratch worktree: it only ever held the picked hunks, which now live on the merged branch (or did not apply).
        await options.worktrees.remove?.({ projectSlug: race.project_id, worktreeId: worktree.id, discardChanges: true }).catch((error: unknown) => {
          console.warn("[agents] merged worktree cleanup failed:", error instanceof Error ? error.name : "unknown_error");
        });
        return result;
      }).catch((error: unknown) => { throw fenceAgentsError(error); });
      // git could not apply them together even without overlapping ranges: show every picked file as the conflict.
      if (!applied.ok) return { state: "conflict", conflicts: [...new Set(picks.map((pick) => pick.path))].map((path) => ({ path, hunks: picks.filter((pick) => pick.path === path).map((pick) => ({ entryId: pick.entryId, hunkId: pick.hunk.id })) })) };
      await db.transaction().execute(async (trx) => {
        const row = await trx.updateTable("agent_races").set({ merged_branch: branch, merged_commit: applied.commit, revision: sql<number>`revision + 1` })
          .where("owner_id", "=", ownerId).where("id", "=", raceId).where("merged_branch", "is", null).returning(["revision"]).executeTakeFirst();
        if (!row) throw new AgentsError("conflict");
        await appendAgentEvent(trx, { ownerId, type: "race.state", subjectKind: "race", subjectId: raceId, revision: row.revision, payload: { raceId, state: race.state, mergedBranch: branch }, at: now() });
      });
      changed(ownerId);
      return { state: "merged", branch, commit: applied.commit };
    },

    async reconcile(ownerId) {
      // Entries a previous gateway left pending. Each is checked against what its launch saved (the
      // claim with its worktree, and the node spawn recorded) before anything is called a failure.
      const pending = await db.selectFrom("agent_race_entries as e").innerJoin("agent_races as r", "r.id", "e.race_id")
        .select(["e.id", "e.race_id", "e.launch_claimed_at", "r.state as race_state"]).where("r.owner_id", "=", ownerId).where("e.state", "=", "pending")
        .where((eb) => eb.or([eb("r.state", "=", "running"), eb("e.launch_claimed_at", "is not", null)]))
        .orderBy("r.created_at", "asc").limit(RECONCILE_MAX_ENTRIES).execute();
      let settled = 0;
      for (const entry of pending.filter((candidate) => !launching.has(candidate.id))) {
        const nodeId = entry.launch_claimed_at === null ? null : await launchedNodeId(ownerId, entry.id);
        const node = nodeId ? await db.selectFrom("agent_nodes").select(["id", "workspace_id", "tab_id"]).where("owner_id", "=", ownerId).where("id", "=", nodeId).executeTakeFirst() : undefined;
        const refs = node ? { node_id: node.id, workspace_id: node.workspace_id, tab_id: node.tab_id } : null;
        if (entry.race_state === "running") {
          // Its agent started: the racer runs on. Otherwise nothing runs for it (spawn's own reconcile ended any unsaved terminal).
          const row = await changeEntry(ownerId, entry, "pending", refs ? { ...refs, state: "running", started_at: now() } : { state: "failed", failure: "crash" });
          if (row) settled += 1;
        } else if (refs) {
          // Launched for a race that was cancelled or picked meanwhile: the cancel is finished here.
          await db.updateTable("agent_race_entries").set(refs).where("id", "=", entry.id).where("state", "=", "pending").execute();
          if (!await confirmStopped(ownerId, refs.node_id)) console.warn("[agents] race agent outlived its race: stop it from Running");
          settled += 1;
        }
      }
      return settled;
    },

    async close() {
      closed = true;
      if (sweepTimer) clearInterval(sweepTimer);
      for (const timer of undoTimers) clearTimeout(timer);
      undoTimers.clear();
      // Test processes are killed on shutdown (process group), then their promises settle.
      for (const run of testing.values()) run.controller.abort();
      await Promise.allSettled([...background, sweeping]);
    },
  };
}
