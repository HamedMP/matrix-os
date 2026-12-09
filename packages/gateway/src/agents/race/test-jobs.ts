import type { Kysely, Selectable, Transaction } from "kysely";
import type { AgentRaceEntriesTable, AgentRacesTable, AgentsDatabase } from "../database.js";
import type { RaceProjectAdmission, RaceTestRunner } from "./service.js";
import { parseTestCommand } from "./test-runner.js";

type RaceRow = Selectable<AgentRacesTable>;
type EntryRow = Selectable<AgentRaceEntriesTable>;
type TestResult = Awaited<ReturnType<RaceTestRunner>>;

/**
 * Race test commands at once. They still run in the gateway's resource domain (the terminal
 * runtime has no bounded-job API yet), so the cap keeps a few heavy suites from starving it.
 */
const MAX_CONCURRENT_TESTS = 2;

export function createRaceTestJobs(options: {
  db: Kysely<AgentsDatabase>;
  admit: RaceProjectAdmission;
  fenced: boolean;
  testRunner: RaceTestRunner;
  now(): Date;
  changed(ownerId: string): void;
  appendProgress(trx: Transaction<AgentsDatabase>, ownerId: string, entry: EntryRow, extra: Record<string, unknown>): Promise<void>;
}) {
  const { db, admit, testRunner, now, changed, appendProgress } = options;
  let closed = false;
  // At most MAX_CONCURRENT_TESTS runs, one per entry.
  const testing = new Map<string, {
    raceId: string;
    controller: AbortController;
    done: Promise<void>;
    retrySave?: () => Promise<void>;
  }>();
  const NOT_STARTED = { exitCode: null, counts: null, timedOut: false } as const;

  /** Starts the test command under the project's fence (the start, not the whole run); a refusal is a run that did not start. */
  async function admitTestStart(race: RaceRow, entryId: string, argv: readonly string[], cwd: string, signal: AbortSignal) {
    let started: Promise<TestResult | null> | undefined;
    try {
      return await admit(race.project_id, "run", () => db.transaction().execute(async (trx) => {
        // Cancel and Pick acquire this same row lock. Read again after project admission,
        // which may have queued a sweep that still held an older race snapshot.
        const current = await trx.selectFrom("agent_races").select(["state", "winner_entry_id"])
          .where("id", "=", race.id).where("owner_id", "=", race.owner_id).forUpdate().executeTakeFirst();
        if (!current || current.state === "cancelled"
          || (current.state === "picked" && current.winner_entry_id !== entryId)) return null;
        // The previous run may have finished, saved and released its in-memory slot
        // while this refresh still held an older entry snapshot.
        const entry = await trx.selectFrom("agent_race_entries").select("worktree_path")
          .where("id", "=", entryId).where("race_id", "=", race.id).where("state", "=", "done")
          .where("tests_finished_at", "is", null).where("cleanup", "is", null).forUpdate().executeTakeFirst();
        if (signal.aborted || entry?.worktree_path !== cwd) return null;
        // Start under the lock and release it before awaiting the command.
        started = testRunner({ argv, cwd, signal }).catch((error: unknown) => {
          console.warn("[agents] race test command failed:", error instanceof Error ? error.name : "unknown_error");
          return null;
        });
        return { result: started };
      }));
    } catch (error: unknown) {
      // An admission transaction can fail after starting the process. Its result and
      // abort signal still belong to this job.
      if (started) {
        console.warn("[agents] race test admission failed after start:", error instanceof Error ? error.name : "unknown_error");
        return { result: started };
      }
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
      if (!result || controller.signal.aborted) {
        testing.delete(entry.id);
        return;
      }
      const finishedAt = now();
      const save = async (): Promise<void> => {
        const job = testing.get(entry.id);
        if (!job || controller.signal.aborted) return;
        try {
          const saved = await db.transaction().execute(async (trx) => {
            const row = await trx.updateTable("agent_race_entries").set({
              tests_passed: result.counts?.passed ?? null, tests_total: result.counts?.total ?? null,
              tests_exit_code: result.exitCode, tests_finished_at: finishedAt,
            }).where("id", "=", entry.id).where("tests_finished_at", "is", null).returningAll().executeTakeFirst();
            if (row) await appendProgress(trx, ownerId, row, { tests: "finished" });
            return row;
          });
          testing.delete(entry.id);
          if (saved) changed(ownerId);
        } catch (error: unknown) {
          // Keep the outcome in its bounded slot. Retry the write on the next sweep.
          job.retrySave = save;
          console.warn("[agents] race tests failed:", error instanceof Error ? error.name : "unknown_error");
        }
      };
      await save();
    }).catch((error: unknown) => {
      testing.delete(entry.id);
      console.warn("[agents] race tests failed:", error instanceof Error ? error.name : "unknown_error");
    });
    testing.set(entry.id, { raceId: entry.race_id, controller, done });
    // Let an unfenced sweep finish starting the command. Admission may be queued
    // behind a project operation, so a fenced sweep leaves that work in the background.
    if (!options.fenced) await start;
  }

  /** Stops the matching test commands (process group) and waits until they are gone. */
  async function abortTests(match: (entryId: string, raceId: string) => boolean): Promise<void> {
    const hit = [...testing].filter(([entryId, run]) => match(entryId, run.raceId));
    for (const [, run] of hit) run.controller.abort();
    await Promise.allSettled(hit.map(([, run]) => run.done));
    for (const [id, run] of hit) if (testing.get(id) === run) testing.delete(id);
  }

  async function retrySaves(): Promise<void> {
    for (const run of testing.values()) {
      if (run.retrySave && !run.controller.signal.aborted) {
        const save = run.retrySave;
        delete run.retrySave;
        run.done = save();
        await run.done;
      }
    }
  }

  return {
    start: startTests,
    abort: abortTests,
    retrySaves,
    async close() {
      closed = true;
      await abortTests(() => true);
    },
  };
}
