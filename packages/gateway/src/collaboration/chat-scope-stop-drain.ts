/**
 * Spec 2789 §19 (ENG-767): durable, resumable drain of shared work that was already running when the
 * owner stopped sharing a standalone Chat.
 *
 * The marker is the stop's own `collaboration_operations` row (`scope.stop`, status `accepted`), written
 * in the stop transaction together with the generation it fences. While it is accepted the execution
 * guard refuses private owner runs on the Chat (generic busy) and the share path refuses to re-share it.
 * A pass:
 * 1. reads the marker and the scope's running shared work without locks;
 * 2. cancels each in-process run by its scope and run through the shared run orchestrator, holding no
 *    database lock, and asks the orchestrator to settle runs no process executes any more (after a
 *    restart) as interrupted; a collaborator's turn is never continued under private owner execution;
 * 3. finalizes in one short transaction (scope row lock): re-checks that nothing is running and
 *    completes the marker. Anything left stays `accepted` for the next pass: the route's first attempt,
 *    the periodic sweep, or the startup sweep.
 */
import type { Kysely } from "kysely";
import type { ChatOwner } from "../chat/records.js";
import type { OwnerCollaborationDatabase } from "./database.js";
import { findRunningSharedWork, StoredStopSchema, STOP_OPERATION_KIND } from "./chat-scope-stop.js";
import { jsonb, OPERATION_RETENTION_MS } from "./repository-shared.js";

const SWEEP_INTERVAL_MS = 30_000;
const MAX_RECOVERED_PER_SWEEP = 100;
const MAX_IN_FLIGHT = 256;

export interface ChatScopeStopDrainKey {
  scopeId: string;
  actorId: string;
  clientRequestId: string;
}

export interface ChatScopeStopDrainOptions {
  db: Kysely<OwnerCollaborationDatabase>;
  /** In-process cancel of one shared run by its scope and run (the shared run orchestrator). */
  cancelSharedRun?(owner: ChatOwner, scopeId: string, chatId: string, runId: string,
    options: { sharedRequestState: "interrupted" }): Promise<void>;
  /** Stops the persisted runtime after the in-process dispatch is gone. */
  confirmOrphanedRunStopped?(owner: ChatOwner, scopeId: string, chatId: string, runId: string): Promise<boolean>;
  /** Persist terminal state after exact proof, including during startup without Shared AI. */
  settleConfirmedRun?(owner: ChatOwner, work: { chatId: string; runId: string }): Promise<void>;
  /** Settle the owner's runs no process is executing any more; never touches a live in-process run. */
  reconcileOwnerRuns?(owner: ChatOwner): Promise<unknown>;
  now?: () => Date;
  startTimer?: boolean;
}

export type ChatScopeStopDrainOutcome = "completed" | "pending";

export class ChatScopeStopDrain {
  private readonly now: () => Date;
  private readonly inFlight = new Map<string, Promise<ChatScopeStopDrainOutcome>>();
  private timer?: ReturnType<typeof setInterval>;
  private closing = false;

  constructor(private readonly options: ChatScopeStopDrainOptions) {
    this.now = options.now ?? (() => new Date());
    if (options.startTimer !== false) {
      this.timer = setInterval(() => {
        void this.recoverPending().catch((error: unknown) => {
          console.warn("[collaboration-stop] drain sweep failed", error instanceof Error ? error.name : "UnknownError");
        });
      }, SWEEP_INTERVAL_MS);
      this.timer.unref?.();
    }
  }

  /** One pass for one stop; concurrent requests for the same stop share the pass. */
  drain(key: ChatScopeStopDrainKey): Promise<ChatScopeStopDrainOutcome> {
    const id = `${key.scopeId}\0${key.actorId}\0${key.clientRequestId}`;
    const existing = this.inFlight.get(id);
    if (existing) return existing;
    if (this.closing || this.inFlight.size >= MAX_IN_FLIGHT) return Promise.resolve("pending");
    const pass = this.pass(key).finally(() => this.inFlight.delete(id));
    this.inFlight.set(id, pass);
    return pass;
  }

  /** Resume every stop whose drain marker is still accepted (startup and the periodic sweep). */
  async recoverPending(): Promise<{ completed: number; pending: number }> {
    const markers = await this.options.db.selectFrom("collaboration_operations")
      .select(["scope_id", "actor_id", "client_request_id"])
      .where("operation_kind", "=", STOP_OPERATION_KIND)
      .where("status", "=", "accepted")
      .orderBy("created_at")
      .limit(MAX_RECOVERED_PER_SWEEP)
      .execute();
    let completed = 0;
    let pending = 0;
    for (const marker of markers) {
      if (this.closing) break;
      const outcome = await this.drain({
        scopeId: marker.scope_id, actorId: marker.actor_id, clientRequestId: marker.client_request_id,
      });
      if (outcome === "completed") completed += 1; else pending += 1;
    }
    return { completed, pending };
  }

  async shutdown(): Promise<void> {
    this.closing = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await Promise.allSettled([...this.inFlight.values()]);
  }

  private async pass(key: ChatScopeStopDrainKey): Promise<ChatScopeStopDrainOutcome> {
    const marker = await this.options.db.selectFrom("collaboration_operations as operation")
      .innerJoin("collaboration_scopes as scope", "scope.id", "operation.scope_id")
      .select(["operation.status", "operation.result_ref", "scope.owner_type", "scope.owner_id"])
      .where("operation.scope_id", "=", key.scopeId)
      .where("operation.actor_id", "=", key.actorId)
      .where("operation.client_request_id", "=", key.clientRequestId)
      .where("operation.operation_kind", "=", STOP_OPERATION_KIND)
      .executeTakeFirst();
    if (!marker || marker.status !== "accepted") return "completed";
    const owner: ChatOwner = { type: marker.owner_type, ownerId: marker.owner_id };
    const stored = StoredStopSchema.parse(typeof marker.result_ref === "string" ? JSON.parse(marker.result_ref) : marker.result_ref);
    if (!stored.pendingRuns) return "pending";
    // A terminal database state does not establish that the independently supervised worker stopped.
    // The operation retains the original run IDs until cancellation is confirmed.
    // A previous pass can record the proof and exit before it reconciles the active run. Reprove
    // any still-active claims before settlement, including after a restart without Shared AI.
    const pending = stored.pendingRuns.length > 0 ? stored.pendingRuns
      : (await findRunningSharedWork(this.options.db, key.scopeId))
        .flatMap(({ chatId, runId }) => runId ? [{ chatId, runId }] : []);
    if (pending.length !== stored.pendingRuns.length) {
      await this.options.db.updateTable("collaboration_operations")
        .set({ result_ref: jsonb({ ...stored, pendingRuns: pending }) })
        .where("scope_id", "=", key.scopeId).where("actor_id", "=", key.actorId)
        .where("client_request_id", "=", key.clientRequestId).where("operation_kind", "=", STOP_OPERATION_KIND)
        .where("status", "=", "accepted").execute();
    }
    let unconfirmed = false;
    for (const work of pending) {
      if (!await this.confirmRunStopped(key.scopeId, owner, work)) unconfirmed = true;
    }
    if (unconfirmed) return "pending";
    if (this.options.reconcileOwnerRuns && (await findRunningSharedWork(this.options.db, key.scopeId)).length > 0) {
      try {
        await this.options.reconcileOwnerRuns(owner);
      } catch (error: unknown) {
        console.warn("[collaboration-stop] orphaned shared run settlement deferred", error instanceof Error ? error.name : "UnknownError");
      }
    }
    return this.finalize(key, stored);
  }

  private async confirmRunStopped(scopeId: string, owner: ChatOwner, work: { chatId: string; runId: string }): Promise<boolean> {
    try {
      if (this.options.cancelSharedRun) {
        await this.options.cancelSharedRun(owner, scopeId, work.chatId, work.runId, { sharedRequestState: "interrupted" });
        // A cancelled dispatch can finish its database row before the hosted worker has stopped.
        if (!this.options.confirmOrphanedRunStopped) return true;
      }
    } catch (error: unknown) {
      console.warn("[collaboration-stop] shared run cancel deferred", error instanceof Error ? error.name : "UnknownError");
    }
    try {
      const confirmed = await this.options.confirmOrphanedRunStopped?.(owner, scopeId, work.chatId, work.runId) ?? false;
      if (confirmed) await this.options.settleConfirmedRun?.(owner, work);
      return confirmed;
    } catch (error: unknown) {
      console.warn("[collaboration-stop] shared runtime stop unconfirmed", error instanceof Error ? error.name : "UnknownError");
      return false;
    }
  }

  /** Short transaction, scope row first; completing the marker is what lifts the private-run fence. */
  private async finalize(key: ChatScopeStopDrainKey, stored: ReturnType<typeof StoredStopSchema.parse>): Promise<ChatScopeStopDrainOutcome> {
    return this.options.db.transaction().execute(async (trx) => {
      await trx.selectFrom("collaboration_scopes").select("id").where("id", "=", key.scopeId).forUpdate().executeTakeFirst();
      if ((await findRunningSharedWork(trx, key.scopeId)).length > 0) return "pending" as const;
      await trx.updateTable("collaboration_operations").set({
        status: "completed",
        result_ref: jsonb({ ...stored, pendingRuns: [] }),
        expires_at: new Date(this.now().getTime() + OPERATION_RETENTION_MS).toISOString(),
      }).where("scope_id", "=", key.scopeId)
        .where("actor_id", "=", key.actorId)
        .where("client_request_id", "=", key.clientRequestId)
        .where("operation_kind", "=", STOP_OPERATION_KIND)
        .where("status", "=", "accepted")
        .execute();
      return "completed" as const;
    });
  }
}
