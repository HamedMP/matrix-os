/**
 * Runner tables on an employee computer (spec 2730 "Runner"): an idempotent
 * inbox of dispatched stage runs and an outbox of events for the coordinator.
 * The outbox keeps at most 1000 rows for 7 days; past the cap a new `progress`
 * event is dropped and its seq handed back (no gap), while other events stay.
 */
import type { Selectable } from "kysely";
import { FACTORY_LIMITS } from "@matrix-os/contracts/factory";
import { json, num } from "./base.js";
import type { FactoryDatabase } from "./schema.js";
import { FactoryThreadsStore } from "./threads-store.js";

export type InboxRow = Selectable<FactoryDatabase["factory_inbox"]>;
export type OutboxRow = Selectable<FactoryDatabase["factory_outbox"]>;
export type InboxStatus = "received" | "running" | "finished" | "failed" | "cancelled";

export const TERMINAL_EVENT_KINDS = ["finished", "failed"] as const;

export class FactoryRunnerStore extends FactoryThreadsStore {
  /** Record a dispatch once; a repeat of the same stage run id returns `fresh: false` and the stored row. */
  async inboxInsert(stageRunId: string, kind: "stage" | "respond", message: unknown): Promise<{ row: InboxRow; fresh: boolean }> {
    const at = this.now();
    const inserted = await this.db.insertInto("factory_inbox").values({
      stage_run_id: stageRunId, kind, message: json(message), status: "received", terminal_ref: null, created_at: at, updated_at: at, finished_at: null,
    }).onConflict((conflict) => conflict.column("stage_run_id").doNothing()).returningAll().executeTakeFirst();
    if (inserted) return { row: inserted, fresh: true };
    return { row: (await this.inboxGet(stageRunId))!, fresh: false };
  }

  async inboxGet(stageRunId: string): Promise<InboxRow | undefined> {
    return this.db.selectFrom("factory_inbox").selectAll().where("stage_run_id", "=", stageRunId).executeTakeFirst();
  }

  /** Change an inbox row; `from` guards the transition (null when it no longer matched). */
  async inboxUpdate(stageRunId: string, from: readonly InboxStatus[], patch: { status?: InboxStatus; terminalRef?: string | null }): Promise<InboxRow | undefined> {
    const at = this.now();
    const ending = patch.status === "finished" || patch.status === "failed" || patch.status === "cancelled";
    return this.db.updateTable("factory_inbox").set({
      ...(patch.status ? { status: patch.status } : {}),
      ...(patch.terminalRef !== undefined ? { terminal_ref: patch.terminalRef } : {}),
      ...(ending ? { finished_at: at } : {}),
      updated_at: at,
    }).where("stage_run_id", "=", stageRunId).where("status", "in", [...from]).returningAll().executeTakeFirst();
  }

  /** Stage runs received or running (runner restart reconcile), oldest first. */
  async inboxUnfinished(): Promise<InboxRow[]> {
    return this.db.selectFrom("factory_inbox").selectAll().where("status", "in", ["received", "running"]).orderBy("created_at").limit(100).execute();
  }

  /** Newest inbox rows that ended before `before`, at most 500 (the daily worktree sweep reaches rows that aged out since its last pass). */
  async inboxEndedBefore(before: Date): Promise<InboxRow[]> {
    return this.db.selectFrom("factory_inbox").selectAll().where("finished_at", "<", before).orderBy("finished_at", "desc").limit(500).execute();
  }

  /** Next event seq for a stage run (per stage run, from 1). */
  async nextEventSeq(stageRunId: string): Promise<number> {
    const row = await this.db.updateTable("factory_inbox").set((eb) => ({ next_seq: eb("next_seq", "+", 1) }))
      .where("stage_run_id", "=", stageRunId).returning("next_seq").executeTakeFirst();
    if (!row) throw new Error("Factory inbox row is missing");
    return num(row.next_seq);
  }

  /** Queue an event for the coordinator; undefined when a `progress` event was dropped at the cap (seq from `nextEventSeq` in the same transaction). */
  async outboxAppend(input: { stageRunId: string; seq: number; eventKind: string; message: unknown }): Promise<OutboxRow | undefined> {
    const at = this.now();
    return this.tx(async (trx) => {
      const count = await trx.selectFrom("factory_outbox").select((eb) => eb.fn.countAll<string>().as("count")).executeTakeFirstOrThrow();
      if (input.eventKind === "progress" && Number(count.count) >= FACTORY_LIMITS.outboxRows) {
        const released = await trx.updateTable("factory_inbox").set({ next_seq: input.seq - 1 })
          .where("stage_run_id", "=", input.stageRunId).where("next_seq", "=", input.seq).returning("next_seq").executeTakeFirst();
        if (released) return undefined;
      }
      const row = await trx.insertInto("factory_outbox").values({
        stage_run_id: input.stageRunId, seq: input.seq, event_kind: input.eventKind,
        terminal: (TERMINAL_EVENT_KINDS as readonly string[]).includes(input.eventKind),
        message: json(input.message), next_attempt_at: at, created_at: at,
      }).onConflict((conflict) => conflict.columns(["stage_run_id", "seq"]).doNothing()).returningAll().executeTakeFirst();
      return row ?? (await trx.selectFrom("factory_outbox").selectAll().where("stage_run_id", "=", input.stageRunId).where("seq", "=", input.seq).executeTakeFirstOrThrow());
    });
  }

  /** Events due for delivery, in order. */
  async outboxDue(limit = 50): Promise<OutboxRow[]> {
    return this.db.selectFrom("factory_outbox").selectAll().where("next_attempt_at", "<=", this.now()).orderBy("id").limit(Math.min(limit, 200)).execute();
  }

  async outboxDelete(id: number): Promise<void> {
    await this.db.deleteFrom("factory_outbox").where("id", "=", id).execute();
  }

  /** Back off a failed delivery. */
  async outboxRetryLater(id: number, nextAttemptAt: Date): Promise<void> {
    await this.db.updateTable("factory_outbox").set((eb) => ({ attempts: eb("attempts", "+", 1), next_attempt_at: nextAttemptAt })).where("id", "=", id).execute();
  }

  async outboxCount(): Promise<number> {
    const row = await this.db.selectFrom("factory_outbox").select((eb) => eb.fn.countAll<string>().as("count")).executeTakeFirstOrThrow();
    return Number(row.count);
  }

  /** Drop rows older than 7 days. */
  async outboxPrune(): Promise<number> {
    const cutoff = new Date(this.now().getTime() - FACTORY_LIMITS.outboxDays * 86_400_000);
    const result = await this.db.deleteFrom("factory_outbox").where("created_at", "<", cutoff).executeTakeFirst();
    return Number(result.numDeletedRows ?? 0);
  }
}
