/**
 * Stage runs and respond steps (spec 2730 "Stage engine"). One active stage or
 * respond step per employee and one active stage per run, both enforced by
 * partial unique indexes. Runner events apply once and in order through
 * `applyStageEvent`, guarded by `last_event_seq`.
 */
import type { Selectable, Transaction } from "kysely";
import {
  ACTIVE_STAGE_RUN_STATUSES, FACTORY_LIMITS, utf8Bytes,
  type AccessSource, type FactoryErrorCode, type FactoryHarness, type StageKind, type StageRunKind, type StageRunStatus,
} from "@matrix-os/contracts/factory";
import { isUniqueViolation, json, storeError } from "./base.js";
import { FactoryRunsStore, addUsageTo, type RunEventInput, type UsageDelta } from "./runs-store.js";
import type { FactoryDatabase } from "./schema.js";

export type StageRunRow = Selectable<FactoryDatabase["factory_stage_runs"]>;

export interface CreateStageRunInput {
  id: string;
  runId: string | null;
  threadId?: string | null;
  stageId: string;
  stageKind: StageKind | null;
  kind: StageRunKind;
  attempt: number;
  employeeId: string | null;
  roleId?: string | null;
  roleVersion?: number | null;
  harness?: FactoryHarness | null;
  model?: string | null;
  accessSource?: AccessSource | null;
  /** `queued` while waiting for an employee, else `dispatched`. */
  status: Extract<StageRunStatus, "queued" | "dispatched">;
}

export interface StageRunPatch {
  status?: StageRunStatus;
  employeeId?: string | null;
  roleId?: string | null;
  roleVersion?: number | null;
  harness?: FactoryHarness | null;
  model?: string | null;
  accessSource?: AccessSource | null;
  failureCode?: FactoryErrorCode | null;
  result?: unknown;
  terminalRef?: string | null;
  startedAt?: Date | null;
  finishedAt?: Date | null;
  /** When the coordinator resends an unaccepted dispatch; null when none is pending. */
  nextAttemptAt?: Date | null;
  dispatchRetries?: number;
}

export type ApplyStageEventResult =
  | { applied: true; row: StageRunRow }
  | { applied: false; reason: "duplicate" | "gap" | "not_found"; lastEventSeq: number };

const PATCH_COLUMNS: Array<[keyof StageRunPatch, string]> = [
  ["status", "status"], ["employeeId", "employee_id"], ["roleId", "role_id"], ["roleVersion", "role_version"], ["harness", "harness"],
  ["model", "model"], ["accessSource", "access_source"], ["failureCode", "failure_code"], ["terminalRef", "terminal_ref"],
  ["startedAt", "started_at"], ["finishedAt", "finished_at"], ["nextAttemptAt", "next_attempt_at"], ["dispatchRetries", "dispatch_retries"],
];

function patchValues(patch: StageRunPatch): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const [key, column] of PATCH_COLUMNS) if (patch[key] !== undefined) values[column] = patch[key];
  if (patch.result !== undefined) {
    const text = json(patch.result);
    if (utf8Bytes(text) > FACTORY_LIMITS.resultBytes) throw storeError("payload_too_large", 413);
    values.result = text;
  }
  return values;
}

function mapActiveViolation(error: unknown): never {
  if (isUniqueViolation(error, "idx_factory_stage_runs_employee_active")) throw storeError("employee_busy");
  if (isUniqueViolation(error, "idx_factory_stage_runs_run_active")) throw storeError("stage_already_active");
  throw error;
}

export class FactoryStagesStore extends FactoryRunsStore {
  /** Create a stage run (and its event); `employee_busy` or `stage_already_active` when a slot is taken. */
  async createStageRun(input: CreateStageRunInput, event?: RunEventInput): Promise<StageRunRow> {
    return this.tx(async (trx) => {
      await this.lockLiveEmployee(trx, input.employeeId);
      let row: StageRunRow;
      try {
        row = await trx.insertInto("factory_stage_runs").values({
          id: input.id, run_id: input.runId, thread_id: input.threadId ?? null, stage_id: input.stageId, stage_kind: input.stageKind,
          kind: input.kind, attempt: input.attempt, employee_id: input.employeeId, role_id: input.roleId ?? null,
          role_version: input.roleVersion ?? null, harness: input.harness ?? null, model: input.model ?? null,
          access_source: input.accessSource ?? null, status: input.status, failure_code: null, result: null, terminal_ref: null,
          created_at: this.now(), started_at: null, finished_at: null,
        }).returningAll().executeTakeFirstOrThrow();
      } catch (error) {
        mapActiveViolation(error);
      }
      if (event && input.runId) await this.appendEventIn(trx, input.runId, { ...event, stageRunId: event.stageRunId ?? input.id });
      return row;
    });
  }

  /** Take the employee row lock `retireEmployee` takes before giving it work; a retired employee is `employee_busy`. */
  private async lockLiveEmployee(trx: Transaction<FactoryDatabase>, id: string | null | undefined): Promise<void> {
    if (!id) return;
    const live = await trx.selectFrom("factory_employees").select("id").where("id", "=", id).where("retired_at", "is", null).forUpdate().executeTakeFirst();
    if (!live) throw storeError("employee_busy");
  }

  async getStageRun(id: string): Promise<StageRunRow | undefined> {
    return this.db.selectFrom("factory_stage_runs").selectAll().where("id", "=", id).executeTakeFirst();
  }

  async listStageRuns(runId: string): Promise<StageRunRow[]> {
    return this.db.selectFrom("factory_stage_runs").selectAll().where("run_id", "=", runId).orderBy("created_at").orderBy("id").limit(200).execute();
  }

  async activeStageRunForEmployee(employeeId: string): Promise<StageRunRow | undefined> {
    return this.db.selectFrom("factory_stage_runs").selectAll().where("employee_id", "=", employeeId)
      .where("status", "in", [...ACTIVE_STAGE_RUN_STATUSES]).executeTakeFirst();
  }

  async activeStageRunForRun(runId: string): Promise<StageRunRow | undefined> {
    return this.db.selectFrom("factory_stage_runs").selectAll().where("run_id", "=", runId).where("kind", "=", "stage")
      .where("status", "in", ["queued", ...ACTIVE_STAGE_RUN_STATUSES]).executeTakeFirst();
  }

  /** Every stage run that has not ended, oldest first (coordinator restart reconcile). */
  async listUnfinishedStageRuns(): Promise<StageRunRow[]> {
    return this.db.selectFrom("factory_stage_runs").selectAll()
      .where("status", "in", ["queued", ...ACTIVE_STAGE_RUN_STATUSES]).orderBy("created_at").limit(1000).execute();
  }

  /** Dispatched stage runs whose resend is due (the reconcile tick's durable retry timers). */
  async listDispatchRetriesDue(now: Date): Promise<StageRunRow[]> {
    return this.db.selectFrom("factory_stage_runs").selectAll()
      .where("status", "=", "dispatched").where("next_attempt_at", "is not", null).where("next_attempt_at", "<=", now)
      .orderBy("next_attempt_at").limit(100).execute();
  }

  /** Count earlier attempts of a stage in a run (retry and onFailure bounds). */
  async countStageAttempts(runId: string, stageId: string, kind: StageRunKind = "stage"): Promise<number> {
    const row = await this.db.selectFrom("factory_stage_runs").select((eb) => eb.fn.countAll<string>().as("count"))
      .where("run_id", "=", runId).where("stage_id", "=", stageId).where("kind", "=", kind).executeTakeFirst();
    return Number(row?.count ?? 0);
  }

  /**
   * Coordinator-side change, guarded by the statuses the caller expects the row
   * to be in (a stale caller gets `revision_conflict`), with an optional event.
   */
  async updateStageRun(id: string, expected: readonly StageRunStatus[], patch: StageRunPatch, event?: RunEventInput): Promise<StageRunRow> {
    return this.tx(async (trx) => {
      await this.lockLiveEmployee(trx, patch.employeeId);
      let row: StageRunRow | undefined;
      try {
        row = await trx.updateTable("factory_stage_runs").set(patchValues(patch))
          .where("id", "=", id).where("status", "in", [...expected]).returningAll().executeTakeFirst();
      } catch (error) {
        mapActiveViolation(error);
      }
      if (!row) {
        const exists = await trx.selectFrom("factory_stage_runs").select("id").where("id", "=", id).executeTakeFirst();
        throw storeError(exists ? "revision_conflict" : "not_found", exists ? 409 : 404);
      }
      if (event && row.run_id) await this.appendEventIn(trx, row.run_id, { ...event, stageRunId: event.stageRunId ?? id });
      return row;
    });
  }

  /**
   * Apply runner event `seq` exactly once and in order: the update matches only
   * when `last_event_seq = seq - 1`. A repeat is `duplicate`, a skipped seq is `gap`.
   */
  async applyStageEvent(id: string, seq: number, patch: StageRunPatch, event?: RunEventInput): Promise<ApplyStageEventResult> {
    return this.tx(async (trx) => {
      let row: StageRunRow | undefined;
      try {
        row = await trx.updateTable("factory_stage_runs").set({ ...patchValues(patch), last_event_seq: seq })
          .where("id", "=", id).where("last_event_seq", "=", seq - 1).returningAll().executeTakeFirst();
      } catch (error) {
        mapActiveViolation(error);
      }
      if (!row) {
        const current = await trx.selectFrom("factory_stage_runs").select("last_event_seq").where("id", "=", id).executeTakeFirst();
        if (!current) return { applied: false, reason: "not_found", lastEventSeq: 0 };
        const last = Number(current.last_event_seq);
        return { applied: false, reason: seq <= last ? "duplicate" : "gap", lastEventSeq: last };
      }
      if (event && row.run_id) await this.appendEventIn(trx, row.run_id, { ...event, stageRunId: event.stageRunId ?? id });
      return { applied: true, row };
    });
  }

  /** Add usage to a stage run and its run together. */
  async addStageUsage(stageRunId: string, usage: UsageDelta): Promise<void> {
    await this.tx(async (trx) => {
      const row = await trx.selectFrom("factory_stage_runs").select("run_id").where("id", "=", stageRunId).executeTakeFirst();
      if (!row) throw storeError("not_found", 404);
      await addUsageTo(trx, "factory_stage_runs", stageRunId, usage);
      if (row.run_id) await addUsageTo(trx, "factory_runs", row.run_id, usage);
    });
  }
}
