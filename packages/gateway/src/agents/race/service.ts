import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { sql, type Kysely, type Selectable } from "kysely";
import {
  RACE_MAX_CONCURRENT, RaceSchema, type CreateRaceRequest, type Race, type SpawnHarness,
} from "@matrix-os/contracts/agents-orchestration";
import type { AgentRaceEntriesTable, AgentRacesTable, AgentsDatabase } from "../database.js";
import { appendAgentEvent } from "../events.js";
import { AgentsError } from "../errors.js";
import type { SpawnService } from "../spawn-service.js";
import type { NodesService } from "../nodes-service.js";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 10_000;
const MAX_DIFF_FILES = 500;
const MAX_DIFF_BYTES = 2 * 1024 * 1024;

type RaceRow = Selectable<AgentRacesTable>;
type EntryRow = Selectable<AgentRaceEntriesTable>;

/** The worktree manager, narrowed (worktree-manager.ts createWorktree). Paths come only from it, never from input. */
export interface RaceWorktrees {
  create(input: { projectSlug: string; branch: string; baseRef?: string }): Promise<{ ok: true; id: string; path: string } | { ok: false }>;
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
  now?: () => Date;
  onChange?: (ownerId: string) => void;
}): RaceService {
  const { db } = options;
  const git = options.git ?? defaultRaceGit;
  const now = options.now ?? (() => new Date());
  const background = new Set<Promise<unknown>>();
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

    async reconcile(ownerId) {
      const stuck = await db.updateTable("agent_race_entries").set({ state: "failed", failure: "crash" })
        .where("state", "=", "pending")
        .where("race_id", "in", db.selectFrom("agent_races").select("id").where("owner_id", "=", ownerId).where("state", "=", "running"))
        .returning("id").execute();
      if (stuck.length > 0) changed(ownerId);
      return stuck.length;
    },

    async close() {
      await Promise.allSettled([...background]);
    },
  };
}
