/**
 * Run history of gateway cron jobs in owner Postgres (spec 2796). One row per run; a partial unique index keeps
 * at most one `running` row per owner and job, and every insert prunes the job's and the owner's oldest settled
 * runs in the same transaction, so history stays bounded. Schema changes are versioned migrations applied under
 * the `matrix-cron-run-schema` advisory lock, so concurrent gateways apply each version once.
 */
import { randomBytes } from "node:crypto";
import { sql, type ColumnType, type Kysely, type Selectable, type Transaction } from "kysely";

type Timestamp = ColumnType<Date | string, Date | string, Date | string>;
type NullableTimestamp = ColumnType<Date | string | null, Date | string | null | undefined, Date | string | null>;

export type CronRunStatus = "running" | "succeeded" | "failed" | "skipped";
export type CronRunTrigger = "schedule" | "manual";

export interface CronRunDatabase {
  cron_run_schema_migrations: { version: number; name: string; applied_at: ColumnType<Date | string, never, never> };
  cron_job_runs: {
    owner_id: string;
    run_id: string;
    job_id: string;
    trigger: CronRunTrigger;
    status: CronRunStatus;
    started_at: Timestamp;
    finished_at: NullableTimestamp;
    duration_ms: ColumnType<number | null, number | null | undefined, number | null>;
    summary: string;
    failure_code: ColumnType<string | null, string | null | undefined, string | null>;
    session_id: ColumnType<string | null, string | null | undefined, string | null>;
  };
}

type Db = Kysely<CronRunDatabase>;
type Trx = Transaction<CronRunDatabase> | Db;
type RunRow = Selectable<CronRunDatabase["cron_job_runs"]>;

export interface CronRunRecord {
  runId: string;
  jobId: string;
  trigger: CronRunTrigger;
  status: CronRunStatus;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  summary: string;
  failureCode: string | null;
  sessionId: string | null;
}

/** Runs kept per job and per owner; older settled runs are pruned with each insert. */
export const CRON_RUN_LIMITS = { perJob: 100, perOwner: 2000, listMax: 100, summaryMax: 200 } as const;

/** Fixed words per failure code; no provider or error text reaches a summary. */
export const CRON_RUN_FAILURE_SUMMARY = {
  failed: "Failed",
  timeout: "Failed: timed out",
  interrupted: "Failed: interrupted by a restart",
  refused: "Failed: the agent declined",
  overlap: "Skipped: the previous run was still going",
  capacity: "Skipped: too many schedules running",
} as const;
export type CronRunFailureCode = keyof typeof CRON_RUN_FAILURE_SUMMARY;

async function migrateCronRunsV1(trx: Trx): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS cron_job_runs (
      owner_id TEXT NOT NULL CHECK (owner_id ~ '^[A-Za-z0-9_-]+$' AND char_length(owner_id) <= 256),
      run_id TEXT NOT NULL CHECK (run_id ~ '^cr_[a-f0-9]{32}$'),
      job_id TEXT NOT NULL CHECK (job_id ~ '^[A-Za-z0-9_-]{1,128}$'),
      trigger TEXT NOT NULL CHECK (trigger IN ('schedule', 'manual')),
      status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'skipped')),
      started_at TIMESTAMPTZ NOT NULL,
      finished_at TIMESTAMPTZ,
      duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
      summary TEXT NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 200),
      failure_code TEXT CHECK (failure_code IS NULL OR failure_code ~ '^[a-z_]{1,32}$'),
      session_id TEXT CHECK (session_id IS NULL OR char_length(session_id) BETWEEN 1 AND 256),
      PRIMARY KEY (owner_id, run_id),
      CHECK ((status = 'running') = (finished_at IS NULL))
    )
  `.execute(trx);
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS cron_job_runs_one_running ON cron_job_runs (owner_id, job_id) WHERE status = 'running'`.execute(trx);
  await sql`CREATE INDEX IF NOT EXISTS cron_job_runs_by_job ON cron_job_runs (owner_id, job_id, started_at DESC, run_id DESC)`.execute(trx);
  await sql`CREATE INDEX IF NOT EXISTS cron_job_runs_by_owner ON cron_job_runs (owner_id, started_at DESC, run_id DESC)`.execute(trx);
}

interface CronRunMigration { readonly version: number; readonly name: string; readonly up: (trx: Trx) => Promise<void> }

/** Applied in order; never edit a released version, add a new one. */
export const CRON_RUN_MIGRATIONS: readonly CronRunMigration[] = [
  { version: 1, name: "cron_job_runs", up: migrateCronRunsV1 },
];

export class CronRunSchemaError extends Error {
  constructor(readonly code: "newer_schema") {
    super(code);
    this.name = "CronRunSchemaError";
  }
}

function lock(trx: Trx) {
  return sql`SELECT pg_advisory_xact_lock(hashtextextended('matrix-cron-run-schema', 0))`.execute(trx);
}

/** Bring the owner database up to the newest cron run schema this gateway knows. */
export async function bootstrapCronRunDatabase(db: Db): Promise<{ applied: number[] }> {
  await db.transaction().execute(async (trx) => {
    await lock(trx);
    await sql`
      CREATE TABLE IF NOT EXISTS cron_run_schema_migrations (
        version INTEGER PRIMARY KEY CHECK (version > 0),
        name TEXT NOT NULL CHECK (name ~ '^[a-z][a-z0-9_]{0,63}$'),
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(trx);
  });
  const applied: number[] = [];
  for (const migration of CRON_RUN_MIGRATIONS) {
    const ran = await db.transaction().execute(async (trx) => {
      await lock(trx);
      const newest = await trx.selectFrom("cron_run_schema_migrations").select(sql<number>`max(version)`.as("version")).executeTakeFirst();
      if (Number(newest?.version ?? 0) > CRON_RUN_MIGRATIONS.length) throw new CronRunSchemaError("newer_schema");
      const existing = await trx.selectFrom("cron_run_schema_migrations").select("version")
        .where("version", "=", migration.version).executeTakeFirst();
      if (existing) return false;
      await migration.up(trx);
      await trx.insertInto("cron_run_schema_migrations").values({ version: migration.version, name: migration.name }).execute();
      return true;
    });
    if (ran) applied.push(migration.version);
  }
  return { applied };
}

/** The computer owner that cron.json, and so every cron run, belongs to. */
export function cronRunOwnerId(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.MATRIX_USER_ID?.trim() || env.MATRIX_CLERK_USER_ID?.trim();
  return configured && /^[A-Za-z0-9_-]{1,256}$/.test(configured) ? configured : "owner";
}

/**
 * Startup: migrate, then settle runs a stopped gateway left `running`, before the scheduler can start new ones.
 * Null without an owner database, or when the schema cannot be applied: jobs still run, unrecorded.
 */
export async function openCronRunHistory(
  db: Db | null,
  ownerId: string,
  logBestEffortFailure: (context: string, error: unknown) => void,
): Promise<CronRunRepository | null> {
  if (!db) return null;
  try {
    await bootstrapCronRunDatabase(db);
    const repository = createCronRunRepository(db);
    await repository.reconcileInterrupted(ownerId);
    return repository;
  } catch (error: unknown) {
    logBestEffortFailure("Cron run history unavailable", error);
    return null;
  }
}

function iso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function toRecord(row: RunRow): CronRunRecord {
  return {
    runId: row.run_id,
    jobId: row.job_id,
    trigger: row.trigger,
    status: row.status,
    startedAt: iso(row.started_at),
    finishedAt: row.finished_at === null ? null : iso(row.finished_at),
    durationMs: row.duration_ms === null ? null : Number(row.duration_ms),
    summary: row.summary,
    failureCode: row.failure_code,
    sessionId: row.session_id,
  };
}

/** Keeps a summary to one bounded line. */
export function boundCronRunSummary(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length === 0) return "Done";
  return line.length > CRON_RUN_LIMITS.summaryMax ? `${line.slice(0, CRON_RUN_LIMITS.summaryMax - 1)}…` : line;
}

export interface CronRunRepository {
  /** Starts a run; null when a run of this job is already going. */
  begin(input: { ownerId: string; jobId: string; trigger: CronRunTrigger; now?: Date }): Promise<CronRunRecord | null>;
  /** Records an occurrence that did not run. */
  skip(input: { ownerId: string; jobId: string; trigger: CronRunTrigger; summary: string; failureCode: string; now?: Date }): Promise<CronRunRecord>;
  /** Settles a running run; null when it is unknown or already settled. */
  finish(input: {
    ownerId: string; runId: string; status: "succeeded" | "failed"; summary: string;
    failureCode: string | null; sessionId: string | null; now?: Date;
  }): Promise<CronRunRecord | null>;
  /** Newest first; `before` keeps runs that started strictly earlier. */
  list(input: { ownerId: string; jobId?: string; limit: number; before?: Date }): Promise<CronRunRecord[]>;
  latestByJob(ownerId: string, jobIds: readonly string[]): Promise<Map<string, CronRunRecord>>;
  /** The job's latest kernel session while it has carried fewer than `maxRuns` runs; otherwise null. */
  resumeSession(ownerId: string, jobId: string, maxRuns: number): Promise<string | null>;
  /** Every run of this owner still `running` becomes `failed` (`interrupted`). Call before any run starts. */
  reconcileInterrupted(ownerId: string, now?: Date): Promise<number>;
  deleteForJob(ownerId: string, jobId: string): Promise<number>;
}

export function createCronRunRepository(
  db: Db,
  limits: { perJob?: number; perOwner?: number } = {},
): CronRunRepository {
  const perJob = limits.perJob ?? CRON_RUN_LIMITS.perJob;
  const perOwner = limits.perOwner ?? CRON_RUN_LIMITS.perOwner;
  const newRunId = () => `cr_${randomBytes(16).toString("hex")}`;

  async function prune(trx: Trx, ownerId: string, jobId: string): Promise<void> {
    await sql`DELETE FROM cron_job_runs WHERE owner_id = ${ownerId} AND status <> 'running' AND run_id IN (
      SELECT run_id FROM cron_job_runs WHERE owner_id = ${ownerId} AND job_id = ${jobId}
      ORDER BY started_at DESC, run_id DESC OFFSET ${perJob})`.execute(trx);
    await sql`DELETE FROM cron_job_runs WHERE owner_id = ${ownerId} AND status <> 'running' AND run_id IN (
      SELECT run_id FROM cron_job_runs WHERE owner_id = ${ownerId}
      ORDER BY started_at DESC, run_id DESC OFFSET ${perOwner})`.execute(trx);
  }

  return {
    async begin({ ownerId, jobId, trigger, now = new Date() }) {
      return db.transaction().execute(async (trx) => {
        const inserted = await sql<RunRow>`INSERT INTO cron_job_runs (owner_id, run_id, job_id, trigger, status, started_at, summary)
          VALUES (${ownerId}, ${newRunId()}, ${jobId}, ${trigger}, 'running', ${now.toISOString()}, 'Running')
          ON CONFLICT (owner_id, job_id) WHERE status = 'running' DO NOTHING
          RETURNING *`.execute(trx);
        const row = inserted.rows[0];
        if (!row) return null;
        await prune(trx, ownerId, jobId);
        return toRecord(row);
      });
    },

    async skip({ ownerId, jobId, trigger, summary, failureCode, now = new Date() }) {
      return db.transaction().execute(async (trx) => {
        const row = await trx.insertInto("cron_job_runs").values({
          owner_id: ownerId, run_id: newRunId(), job_id: jobId, trigger, status: "skipped",
          started_at: now.toISOString(), finished_at: now.toISOString(), duration_ms: null,
          summary: boundCronRunSummary(summary), failure_code: failureCode,
        }).returningAll().executeTakeFirstOrThrow();
        await prune(trx, ownerId, jobId);
        return toRecord(row);
      });
    },

    async finish({ ownerId, runId, status, summary, failureCode, sessionId, now = new Date() }) {
      const result = await sql<RunRow>`UPDATE cron_job_runs SET status = ${status}, finished_at = ${now.toISOString()},
          duration_ms = GREATEST(0, (EXTRACT(EPOCH FROM (${now.toISOString()}::timestamptz - started_at)) * 1000)::integer),
          summary = ${boundCronRunSummary(summary)}, failure_code = ${failureCode}, session_id = ${sessionId}
        WHERE owner_id = ${ownerId} AND run_id = ${runId} AND status = 'running'
        RETURNING *`.execute(db);
      const row = result.rows[0];
      return row ? toRecord(row) : null;
    },

    async list({ ownerId, jobId, limit, before }) {
      let query = db.selectFrom("cron_job_runs").selectAll().where("owner_id", "=", ownerId);
      if (jobId !== undefined) query = query.where("job_id", "=", jobId);
      if (before !== undefined) query = query.where("started_at", "<", before.toISOString());
      const rows = await query.orderBy("started_at", "desc").orderBy("run_id", "desc")
        .limit(Math.max(1, Math.min(limit, CRON_RUN_LIMITS.listMax))).execute();
      return rows.map(toRecord);
    },

    async latestByJob(ownerId, jobIds) {
      const latest = new Map<string, CronRunRecord>();
      if (jobIds.length === 0) return latest;
      const rows = await sql<RunRow>`SELECT DISTINCT ON (job_id) * FROM cron_job_runs
        WHERE owner_id = ${ownerId} AND job_id = ANY(${[...jobIds]}::text[])
        ORDER BY job_id, started_at DESC, run_id DESC`.execute(db);
      for (const id of jobIds) {
        const row = rows.rows.find((candidate) => candidate.job_id === id);
        if (row) latest.set(id, toRecord(row));
      }
      return latest;
    },

    async resumeSession(ownerId, jobId, maxRuns) {
      const result = await sql<{ session_id: string; runs: number | string }>`
        WITH latest AS (
          SELECT session_id FROM cron_job_runs
          WHERE owner_id = ${ownerId} AND job_id = ${jobId} AND session_id IS NOT NULL
          ORDER BY started_at DESC, run_id DESC LIMIT 1
        )
        SELECT latest.session_id, count(*) AS runs FROM latest
        JOIN cron_job_runs r ON r.owner_id = ${ownerId} AND r.job_id = ${jobId} AND r.session_id = latest.session_id
        GROUP BY latest.session_id`.execute(db);
      const row = result.rows[0];
      return row && Number(row.runs) < maxRuns ? row.session_id : null;
    },

    async reconcileInterrupted(ownerId, now = new Date()) {
      const result = await sql`UPDATE cron_job_runs SET status = 'failed', finished_at = ${now.toISOString()},
          duration_ms = GREATEST(0, (EXTRACT(EPOCH FROM (${now.toISOString()}::timestamptz - started_at)) * 1000)::integer),
          summary = ${CRON_RUN_FAILURE_SUMMARY.interrupted}, failure_code = 'interrupted'
        WHERE owner_id = ${ownerId} AND status = 'running'
        RETURNING run_id`.execute(db);
      return result.rows.length;
    },

    async deleteForJob(ownerId, jobId) {
      const rows = await db.deleteFrom("cron_job_runs").where("owner_id", "=", ownerId).where("job_id", "=", jobId)
        .returning("run_id").execute();
      return rows.length;
    },
  };
}
