/**
 * Runs and their event log (spec 2730 "Stage engine", "Data model"). A claim
 * locks the card row and creates the run in one transaction; every state
 * change is guarded by the run's revision and may append its event atomically.
 */
import { sql, type Selectable, type Transaction } from "kysely";
import {
  ACTIVE_RUN_STATUSES, FACTORY_LIMITS, utf8Bytes,
  type CostBasis, type FactoryErrorCode, type RunOutcome, type RunSource, type RunStatus, type StageKind, type UsageTotals,
} from "@matrix-os/contracts/factory";
import { isUniqueViolation, json, storeError } from "./base.js";
import { FactoryEmployeesStore } from "./employees-store.js";
import type { FactoryDatabase, FactoryExecutor } from "./schema.js";

export type RunRow = Selectable<FactoryDatabase["factory_runs"]>;
export type RunEventRow = Selectable<FactoryDatabase["factory_run_events"]>;

/** High-volume display events: only these stop at the log's cap. Control events (run, stage lifecycle, question, ship) are always kept. */
const DISPLAY_EVENTS = ["stage.progress", "stage.usage", "stage.reply", "respond.progress", "respond.usage", "respond.reply"];
/** Hard ceiling for the whole log, display and control events together (matches the factory_runs.event_seq check). */
export const RUN_EVENT_CEILING = 5 * FACTORY_LIMITS.eventsPerRun;

/** Card statuses a run may claim from (spec "Always listening"). */
export const CLAIMABLE_CARD_STATUSES = ["backlog", "todo"] as const;

export interface ClaimRunInput {
  ownerId: string;
  taskId: string;
  /** The card revision the claimer read; the claim fails `revision_conflict` when the card moved since. */
  cardRevision: number;
  runId: string;
  projectId: string;
  taskKey: string | null;
  title: string;
  factoryId: string;
  factoryVersion: number;
  source: RunSource;
  pinnedEmployeeId?: string | null;
  status?: RunStatus;
}

export interface RunEventInput {
  type: string;
  stageRunId?: string | null;
  data?: unknown;
}

export interface RunPatch {
  status?: RunStatus;
  currentStage?: string | null;
  currentStageKind?: StageKind | null;
  failureCode?: FactoryErrorCode | null;
  branch?: string | null;
  prNumber?: number | null;
  prUrl?: string | null;
  prState?: "open" | "draft" | "merged" | "closed" | null;
  outcome?: RunOutcome | null;
  pinnedEmployeeId?: string | null;
  interventionsDelta?: number;
  startedAt?: Date | null;
  prOpenedAt?: Date | null;
  finishedAt?: Date | null;
  mergedAt?: Date | null;
}

export interface ListRunsQuery {
  factoryId?: string;
  status?: RunStatus;
  active?: boolean;
  /** Restrict to runs on these projects (member access); omit for all. */
  projectIds?: readonly string[];
  taskId?: string;
  cursor?: string;
  limit?: number;
}

export type UsageDelta = Omit<UsageTotals, "costBasis"> & { costBasis: CostBasis };

function encodeCursor(row: RunRow): string {
  return Buffer.from(`${new Date(row.created_at).toISOString()}|${row.id}`, "utf8").toString("base64url");
}

function decodeCursor(cursor: string): { at: Date; id: string } | null {
  const [at, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const date = at ? new Date(at) : null;
  return date && !Number.isNaN(date.getTime()) && id && /^run_[A-Za-z0-9_-]{6,64}$/.test(id) ? { at: date, id } : null;
}

/** Bounded event data: oversize data is replaced by a marker instead of failing the state change. */
export function boundedEventData(data: unknown): unknown {
  const text = json(data ?? {});
  return utf8Bytes(text) <= FACTORY_LIMITS.eventDataBytes ? (data ?? {}) : { truncated: true };
}

/** Atomically add usage to a run or stage run row; mixed cost bases become `unknown` (never summed across bases). */
export async function addUsageTo(db: FactoryExecutor, table: "factory_runs" | "factory_stage_runs", id: string, usage: UsageDelta): Promise<void> {
  await sql`
    UPDATE ${sql.table(table)} SET
      input_tokens = input_tokens + ${usage.inputTokens},
      output_tokens = output_tokens + ${usage.outputTokens},
      cache_read_tokens = cache_read_tokens + ${usage.cacheReadTokens},
      cache_write_tokens = cache_write_tokens + ${usage.cacheWriteTokens},
      cost_usd = cost_usd + ${usage.costUsd},
      cost_basis = CASE
        WHEN cost_basis = ${usage.costBasis} THEN cost_basis
        WHEN cost_usd = 0 AND input_tokens = 0 AND output_tokens = 0 THEN ${usage.costBasis}
        ELSE 'unknown' END
      ${table === "factory_runs" ? sql`, revision = revision + 1, updated_at = now()` : sql``}
    WHERE id = ${id}
  `.execute(db);
}

export class FactoryRunsStore extends FactoryEmployeesStore {
  /**
   * Claim a card: lock its row, check it is still at `cardRevision`, claimable
   * and not archived, then create the run and its `run.claimed` event. `inside`
   * runs in the same transaction (for example to open the run thread).
   * A second active run for the card fails `run_already_active`.
   */
  async claimRun(input: ClaimRunInput, inside?: (trx: Transaction<FactoryDatabase>, run: RunRow) => Promise<void>): Promise<RunRow> {
    return this.tx(async (trx) => {
      const card = await trx.selectFrom("project_tasks").select(["id", "status", "revision", "archived_at", "deleted_at", "project_id"])
        .where("owner_id", "=", input.ownerId).where("id", "=", input.taskId).forUpdate().executeTakeFirst();
      if (!card || card.deleted_at !== null) throw storeError("not_found", 404);
      if (Number(card.revision) !== input.cardRevision) throw storeError("revision_conflict");
      if (card.archived_at !== null || !(CLAIMABLE_CARD_STATUSES as readonly string[]).includes(card.status) || card.project_id !== input.projectId) {
        throw storeError("card_not_eligible");
      }
      const at = this.now();
      let run: RunRow;
      try {
        run = await trx.insertInto("factory_runs").values({
          id: input.runId, task_id: input.taskId, project_id: input.projectId, task_key: input.taskKey, title: input.title.slice(0, 160),
          factory_id: input.factoryId, factory_version: input.factoryVersion, source: input.source, status: input.status ?? "queued",
          current_stage: null, current_stage_kind: null, failure_code: null, pinned_employee_id: input.pinnedEmployeeId ?? null, card_revision: input.cardRevision,
          branch: null, pr_number: null, pr_url: null, pr_state: null, outcome: null,
          created_at: at, started_at: null, pr_opened_at: null, finished_at: null, merged_at: null, updated_at: at,
        }).returningAll().executeTakeFirstOrThrow();
      } catch (error) {
        if (isUniqueViolation(error, "idx_factory_runs_active_task")) throw storeError("run_already_active");
        throw error;
      }
      await this.appendEventIn(trx, run.id, { type: "run.claimed", data: { source: input.source, factoryVersion: input.factoryVersion } });
      if (inside) await inside(trx, run);
      return (await trx.selectFrom("factory_runs").selectAll().where("id", "=", run.id).executeTakeFirstOrThrow());
    });
  }

  async getRun(id: string): Promise<RunRow | undefined> {
    return this.db.selectFrom("factory_runs").selectAll().where("id", "=", id).executeTakeFirst();
  }

  async findActiveRunForTask(taskId: string): Promise<RunRow | undefined> {
    return this.db.selectFrom("factory_runs").selectAll().where("task_id", "=", taskId)
      .where("status", "in", [...ACTIVE_RUN_STATUSES]).executeTakeFirst();
  }

  async listActiveRuns(factoryId?: string): Promise<RunRow[]> {
    let query = this.db.selectFrom("factory_runs").selectAll().where("status", "in", [...ACTIVE_RUN_STATUSES])
      .orderBy("created_at").orderBy("id").limit(500);
    if (factoryId) query = query.where("factory_id", "=", factoryId);
    return query.execute();
  }

  async countActiveRuns(factoryId: string): Promise<number> {
    const row = await this.db.selectFrom("factory_runs").select((eb) => eb.fn.countAll<string>().as("count"))
      .where("factory_id", "=", factoryId).where("status", "in", [...ACTIVE_RUN_STATUSES]).executeTakeFirst();
    return Number(row?.count ?? 0);
  }

  /** Newest first, keyset-paginated. */
  async listRuns(query: ListRunsQuery = {}): Promise<{ rows: RunRow[]; nextCursor: string | null }> {
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
    if (query.projectIds && query.projectIds.length === 0) return { rows: [], nextCursor: null };
    let select = this.db.selectFrom("factory_runs").selectAll().orderBy("created_at", "desc").orderBy("id", "desc").limit(limit + 1);
    if (query.factoryId) select = select.where("factory_id", "=", query.factoryId);
    if (query.status) select = select.where("status", "=", query.status);
    if (query.taskId) select = select.where("task_id", "=", query.taskId);
    if (query.active !== undefined) {
      select = query.active ? select.where("status", "in", [...ACTIVE_RUN_STATUSES]) : select.where("status", "not in", [...ACTIVE_RUN_STATUSES]);
    }
    if (query.projectIds) select = select.where("project_id", "in", [...query.projectIds]);
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    if (query.cursor && !cursor) throw storeError("invalid_request", 400);
    if (cursor) {
      select = select.where((eb) => eb.or([
        eb("created_at", "<", cursor.at),
        eb.and([eb("created_at", "=", cursor.at), eb("id", "<", cursor.id)]),
      ]));
    }
    const rows = await select.execute();
    const page = rows.slice(0, limit);
    return { rows: page, nextCursor: rows.length > limit ? encodeCursor(page[page.length - 1]!) : null };
  }

  /** Runs that ended inside a window, for metrics. */
  async listFinishedRuns(since: Date, factoryId?: string): Promise<RunRow[]> {
    let query = this.db.selectFrom("factory_runs").selectAll().where("finished_at", ">=", since).orderBy("finished_at").limit(5000);
    if (factoryId) query = query.where("factory_id", "=", factoryId);
    return query.execute();
  }

  /** Revision-guarded run update with an optional event in the same transaction. */
  async updateRun(id: string, baseRevision: number, patch: RunPatch, event?: RunEventInput): Promise<RunRow> {
    return this.tx(async (trx) => {
      const values: Record<string, unknown> = {};
      const map: Array<[keyof RunPatch, string]> = [
        ["status", "status"], ["currentStage", "current_stage"], ["currentStageKind", "current_stage_kind"], ["failureCode", "failure_code"], ["branch", "branch"],
        ["prNumber", "pr_number"], ["prUrl", "pr_url"], ["prState", "pr_state"], ["outcome", "outcome"],
        ["pinnedEmployeeId", "pinned_employee_id"], ["startedAt", "started_at"], ["prOpenedAt", "pr_opened_at"],
        ["finishedAt", "finished_at"], ["mergedAt", "merged_at"],
      ];
      for (const [key, column] of map) if (patch[key] !== undefined) values[column] = patch[key];
      let row: RunRow | undefined;
      try {
        row = await trx.updateTable("factory_runs")
          .set((eb) => ({
            ...values,
            ...(patch.interventionsDelta ? { interventions: eb("interventions", "+", patch.interventionsDelta) } : {}),
            updated_at: this.now(),
            revision: eb("revision", "+", 1),
          }))
          .where("id", "=", id).where("revision", "=", baseRevision).returningAll().executeTakeFirst();
      } catch (error) {
        if (isUniqueViolation(error, "idx_factory_runs_active_task")) throw storeError("run_already_active");
        throw error;
      }
      if (!row) {
        const exists = await trx.selectFrom("factory_runs").select("id").where("id", "=", id).executeTakeFirst();
        throw storeError(exists ? "revision_conflict" : "not_found", exists ? 409 : 404);
      }
      if (event) await this.appendEventIn(trx, id, event);
      return row;
    });
  }

  async addRunUsage(runId: string, usage: UsageDelta): Promise<void> {
    await addUsageTo(this.db, "factory_runs", runId, usage);
  }

  /** Append an event; returns its seq, or null when it is dropped: a display event past seq 1000 (the 1000th is one `truncated` marker), or any event past RUN_EVENT_CEILING. */
  async appendRunEvent(runId: string, event: RunEventInput): Promise<number | null> {
    return this.tx((trx) => this.appendEventIn(trx, runId, event));
  }

  protected async appendEventIn(trx: Transaction<FactoryDatabase>, runId: string, event: RunEventInput): Promise<number | null> {
    const display = DISPLAY_EVENTS.includes(event.type);
    const next = await trx.updateTable("factory_runs").set((eb) => ({ event_seq: eb("event_seq", "+", 1) }))
      .where("id", "=", runId).where("event_seq", "<", display ? FACTORY_LIMITS.eventsPerRun : RUN_EVENT_CEILING)
      .returning("event_seq").executeTakeFirst();
    if (!next) return null;
    const seq = Number(next.event_seq);
    const truncated = display && seq === FACTORY_LIMITS.eventsPerRun;
    await trx.insertInto("factory_run_events").values({
      run_id: runId, seq, stage_run_id: truncated ? null : event.stageRunId ?? null,
      type: truncated ? "truncated" : event.type, at: this.now(),
      data: json(truncated ? { dropped: event.type } : boundedEventData(event.data)),
    }).execute();
    return truncated ? null : seq;
  }

  async listRunEvents(runId: string, options: { afterSeq?: number; limit?: number } = {}): Promise<RunEventRow[]> {
    return this.db.selectFrom("factory_run_events").selectAll().where("run_id", "=", runId)
      .where("seq", ">", options.afterSeq ?? 0).orderBy("seq").limit(Math.min(options.limit ?? 1000, 1000)).execute();
  }

  /** Every control event of a run, oldest first: what engine decisions read, since the display log stops at its cap. */
  async listControlEvents(runId: string): Promise<RunEventRow[]> {
    return this.db.selectFrom("factory_run_events").selectAll().where("run_id", "=", runId)
      .where("type", "not in", [...DISPLAY_EVENTS, "truncated"]).orderBy("seq").limit(RUN_EVENT_CEILING).execute();
  }
}
