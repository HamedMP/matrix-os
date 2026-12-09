import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Selectable, type Transaction } from "kysely";
import { CheckResultSchema, type CheckResult, type ExerciseRun, type LessonStartRequest } from "@matrix-os/contracts/academy";
import { findLesson } from "@matrix-os/contracts/academy";
import { runChecks } from "./checks.js";
import type { AcademyDatabase, AcademyRunsTable } from "./database.js";
import { AcademyError } from "./errors.js";
import { lessonStates } from "./progress.js";
import type { AcademyCore, AcademyWorkspace } from "./service.js";

export const RUN_TTL_MS = 7 * 86_400_000;
/** Open exercises per owner (starting, running, checking or kept); more answers `conflict`. */
export const MAX_OPEN_RUNS = 12;
const SWEEP_BATCH = 50;

function selectRun(db: Kysely<AcademyDatabase> | Transaction<AcademyDatabase>, ownerId: string, runId: string) {
  return db.selectFrom("academy_runs").selectAll().where("owner_id", "=", ownerId).where("id", "=", runId);
}

function toRun(row: Selectable<AcademyRunsTable>, projectName: string | null): ExerciseRun {
  const lastCheck = row.last_check ? CheckResultSchema.safeParse(row.last_check) : null;
  return {
    id: row.id, lessonId: row.lesson_id, trackId: row.track_id, computerId: row.computer_id, project: projectName, worktree: row.worktree, branch: row.branch,
    status: row.status as ExerciseRun["status"], lastCheck: lastCheck?.success ? lastCheck.data : null, expiresAt: new Date(row.expires_at).toISOString(),
  };
}

export interface RunsDeps {
  db: Kysely<AcademyDatabase>;
  ownerId: string;
  core: AcademyCore;
  workspace: AcademyWorkspace;
  /** Issues the track certificate inside the passing check's transaction once every lesson is done. */
  issueCertificate: (trx: Transaction<AcademyDatabase>, trackId: string) => Promise<void>;
  now?: () => Date;
}

export function createAcademyRuns(deps: RunsDeps) {
  const { db, ownerId } = deps;
  const now = deps.now ?? (() => new Date());
  const isUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

  async function load(runId: string) {
    if (!isUuid(runId)) throw new AcademyError("not_found");
    const row = await selectRun(db, ownerId, runId).executeTakeFirst();
    if (!row) throw new AcademyError("not_found");
    return row;
  }

  return {
    async start(input: LessonStartRequest): Promise<ExerciseRun> {
      const found = findLesson(input.lessonId);
      if (!found) throw new AcademyError("not_found");
      const progress = await deps.core.progress();
      const state = lessonStates(found.track, new Map(progress.map((row) => [row.lessonId, row])))[found.index]!.state;
      if (state === "locked") throw new AcademyError("conflict");
      const projects = await deps.workspace.listProjects();
      const project = input.project === null ? null : projects.find((entry) => entry.slug === input.project) ?? null;
      if (input.project !== null && !project) throw new AcademyError("invalid_request");
      const open = await db.selectFrom("academy_runs").select(sql<string>`count(*)`.as("count"))
        .where("owner_id", "=", ownerId).where("status", "in", ["starting", "running", "checking", "kept"]).executeTakeFirstOrThrow();
      if (Number(open.count) >= MAX_OPEN_RUNS) throw new AcademyError("conflict");
      const previous = await db.selectFrom("academy_runs").select(sql<string>`count(*)`.as("count"))
        .where("owner_id", "=", ownerId).where("lesson_id", "=", input.lessonId).executeTakeFirstOrThrow();
      const id = randomUUID();
      const branch = `academy/${input.lessonId}-${(Number(previous.count) % 9_999) + 1}`;
      const at = now();
      // The row exists before the worktree, so a crash leaves a sweepable record instead of an orphan folder.
      await db.insertInto("academy_runs").values({
        id, owner_id: ownerId, lesson_id: input.lessonId, track_id: found.track.id, computer_id: input.computerId, project_slug: project?.slug ?? null,
        worktree_id: null, worktree: "", branch, status: "starting", last_check: null, created_at: at, expires_at: new Date(at.getTime() + RUN_TTL_MS), updated_at: at,
      }).execute();
      let created;
      try {
        created = await deps.workspace.create({ projectSlug: project?.slug ?? null, branch, runId: id });
      } catch (error: unknown) {
        console.warn("[academy] exercise worktree failed:", error instanceof Error ? error.name : "unknown_error");
        await db.updateTable("academy_runs").set({ status: "discarded", updated_at: now() }).where("id", "=", id).execute();
        throw new AcademyError("worktree_failed");
      }
      const row = await db.updateTable("academy_runs").set({ status: "running", worktree: created.path, worktree_id: created.worktreeId, updated_at: now() })
        .where("id", "=", id).where("status", "=", "starting").returningAll().executeTakeFirst();
      if (!row) throw new AcademyError("conflict");
      return toRun(row, project?.name ?? null);
    },

    /** One check at a time per run: the run moves running → checking in the write itself. */
    async check(runId: string): Promise<CheckResult> {
      const row = await load(runId);
      const found = findLesson(row.lesson_id);
      if (!found) throw new AcademyError("not_found");
      const claimed = await db.updateTable("academy_runs").set({ status: "checking", updated_at: now() })
        .where("id", "=", row.id).where("owner_id", "=", ownerId).where("status", "in", ["running", "kept"]).returning("id").executeTakeFirst();
      if (!claimed) throw new AcademyError("conflict");
      const restore = row.status === "kept" ? "kept" : "running";
      let result: CheckResult = { status: "couldnt_run" };
      try {
        const outcome = await runChecks(row.worktree, found.lesson.checks);
        result = outcome.status === "passed" ? { status: "passed", points: found.lesson.points, criteria: outcome.criteria, tutorNote: found.lesson.tutorNote } : outcome;
      } finally {
        await db.transaction().execute(async (trx) => {
          await trx.updateTable("academy_runs").set({ status: restore, last_check: JSON.stringify(result), updated_at: now() }).where("id", "=", row.id).execute();
          if (result.status !== "passed") return;
          await trx.insertInto("academy_progress").values({ owner_id: ownerId, lesson_id: found.lesson.id, track_id: found.track.id, points: found.lesson.points, from_history: false, done_at: now() })
            .onConflict((oc) => oc.columns(["owner_id", "lesson_id"]).doNothing()).execute();
          const done = await trx.selectFrom("academy_progress").select(sql<string>`count(*)`.as("count"))
            .where("owner_id", "=", ownerId).where("track_id", "=", found.track.id).executeTakeFirstOrThrow();
          if (Number(done.count) >= found.track.lessons.length) await deps.issueCertificate(trx, found.track.id);
        });
      }
      return result;
    },

    async keep(runId: string): Promise<ExerciseRun> {
      const row = await load(runId);
      const last = row.last_check ? CheckResultSchema.safeParse(row.last_check) : null;
      if (!last?.success || last.data.status !== "passed") throw new AcademyError("conflict");
      const kept = await db.updateTable("academy_runs").set({ status: "kept", updated_at: now() })
        .where("id", "=", row.id).where("owner_id", "=", ownerId).where("status", "=", "running").returningAll().executeTakeFirst();
      if (!kept) throw new AcademyError("conflict");
      const projects = await deps.workspace.listProjects();
      return toRun(kept, projects.find((entry) => entry.slug === kept.project_slug)?.name ?? null);
    },

    async discard(runId: string): Promise<void> {
      const row = await load(runId);
      const gone = await db.updateTable("academy_runs").set({ status: "discarded", updated_at: now() })
        .where("id", "=", row.id).where("owner_id", "=", ownerId).where("status", "in", ["running", "kept"]).returning("id").executeTakeFirst();
      if (!gone) throw new AcademyError("conflict");
      await deps.workspace.remove({ projectSlug: row.project_slug, worktreeId: row.worktree_id, path: row.worktree }).catch((error: unknown) => {
        console.warn("[academy] worktree not removed:", error instanceof Error ? error.name : "unknown_error");
      });
    },

    /** Expires exercises nobody kept after 7 days and removes their worktrees (bounded per sweep). */
    async sweep(): Promise<number> {
      const rows = await db.selectFrom("academy_runs").select(["id", "project_slug", "worktree_id", "worktree"])
        .where("owner_id", "=", ownerId).where("status", "in", ["starting", "running"]).where("expires_at", "<", now()).limit(SWEEP_BATCH).execute();
      let expired = 0;
      for (const row of rows) {
        const claimed = await db.updateTable("academy_runs").set({ status: "expired", updated_at: now() })
          .where("id", "=", row.id).where("status", "in", ["starting", "running"]).returning("id").executeTakeFirst();
        if (!claimed) continue;
        expired += 1;
        if (row.worktree) {
          await deps.workspace.remove({ projectSlug: row.project_slug, worktreeId: row.worktree_id, path: row.worktree }).catch((error: unknown) => {
            console.warn("[academy] expired worktree not removed:", error instanceof Error ? error.name : "unknown_error");
          });
        }
      }
      return expired;
    },
  };
}

export type AcademyRuns = ReturnType<typeof createAcademyRuns>;
