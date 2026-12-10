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
import { findRunningSharedWork, STOP_OPERATION_KIND } from "./chat-scope-stop.js";
import { OPERATION_RETENTION_MS } from "./repository-shared.js";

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
      .select(["operation.status", "scope.owner_type", "scope.owner_id"])
      .where("operation.scope_id", "=", key.scopeId)
      .where("operation.actor_id", "=", key.actorId)
      .where("operation.client_request_id", "=", key.clientRequestId)
      .where("operation.operation_kind", "=", STOP_OPERATION_KIND)
      .executeTakeFirst();
    if (!marker || marker.status !== "accepted") return "completed";
    const owner: ChatOwner = { type: marker.owner_type, ownerId: marker.owner_id };
    // External cancellation happens here, with no transaction open.
    const running = await findRunningSharedWork(this.options.db, key.scopeId);
    for (const work of running) {
      if (!work.runId || !this.options.cancelSharedRun) continue;
      try {
        await this.options.cancelSharedRun(owner, key.scopeId, work.chatId, work.runId, { sharedRequestState: "interrupted" });
      } catch (error: unknown) {
        // Not live in this process (finished meanwhile, or orphaned by a restart): settled below.
        console.warn("[collaboration-stop] shared run cancel deferred", error instanceof Error ? error.name : "UnknownError");
      }
    }
    if (running.length > 0 && this.options.reconcileOwnerRuns) {
      try {
        await this.options.reconcileOwnerRuns(owner);
      } catch (error: unknown) {
        console.warn("[collaboration-stop] orphaned shared run settlement deferred", error instanceof Error ? error.name : "UnknownError");
      }
    }
    return this.finalize(key);
  }

  /** Short transaction, scope row first; completing the marker is what lifts the private-run fence. */
  private async finalize(key: ChatScopeStopDrainKey): Promise<ChatScopeStopDrainOutcome> {
    return this.options.db.transaction().execute(async (trx) => {
      await trx.selectFrom("collaboration_scopes").select("id").where("id", "=", key.scopeId).forUpdate().executeTakeFirst();
      if ((await findRunningSharedWork(trx, key.scopeId)).length > 0) return "pending" as const;
      await trx.updateTable("collaboration_operations").set({
        status: "completed",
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
