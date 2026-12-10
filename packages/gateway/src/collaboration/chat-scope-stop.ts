/**
 * Spec 2789 §19 (ENG-767), journey 100.5: the owner stops sharing a standalone (direct) Chat.
 *
 * One transaction, scope row locked first (home lock order: scope, Chat, members/grants,
 * operation, audit/outbox):
 * - the scope goes shared -> private (row kept) with the expected revision, lifecycle,
 *   direct membership and Chat kind enforced in the UPDATE itself; revision, auth epoch and
 *   authority generation advance, so every live session, stream and ticket of the old
 *   generation stops admitting;
 * - every non-owner grant, activation, membership and pending invitation is retired;
 * - queued shared turns accepted under the scope are cancelled (as archive does);
 * - the canonical Chat keeps its lifecycle and history; only its sharing binding is cleared,
 *   which is what returns the owner's AI runs to the private path;
 * - one content-free audit row with counts, plus revoked directory events (eight recipients each,
 *   one revision per event), each sent as a scope-wide revocation so every Team entry is withdrawn;
 * - shared work that is already running is not touched here: the operation row stays `accepted`
 *   as the durable drain marker (chat-scope-stop-drain.ts), and while it is accepted the execution
 *   guard refuses private owner runs on the Chat and the share path refuses to re-share it.
 * Lock order is scope row, then Chat row: the same as archive/restore/delete, collaboration commands
 * and execution-eligibility reconciliation; the share path takes an existing direct scope's row
 * before the Chat row too.
 * The receipt is stored as the operation result and replayed for the same request id and payload.
 * Callers notify streams and start the drain only after this returns (after commit).
 */
import { randomUUID } from "node:crypto";
import {
  CollaborationScopeStopReceiptSchema,
  type CollaborationScopeStopReceipt,
} from "@matrix-os/contracts";
import { sql, type Kysely, type Transaction } from "kysely";
import { z } from "zod/v4";
import type { ChatRepository } from "../chat/repository.js";
import type { OwnerCollaborationDatabase } from "./database.js";
import {
  CollaborationRepositoryError,
  jsonb,
  OPERATION_RETENTION_MS,
  requireAcceptedOwner,
} from "./repository-shared.js";

const OPERATION_KIND = "scope.stop";
/**
 * Event type of every Stop sharing event. The directory outbox sends these as scope-wide revocations
 * (`scopeRevoked`), so the platform withdraws every entry of the scope, listed or not.
 */
export const SCOPE_SHARING_STOPPED_EVENT = "scope.sharing_stopped";
const STOP_ACTION = SCOPE_SHARING_STOPPED_EVENT;
/** `CollaborationDirectoryEventSchema` carries at most eight recipients per event. */
const DIRECTORY_EVENT_RECIPIENT_LIMIT = 8;
/** Grants are capped at 100 per scope by creation; this bounds the recipient read only. */
const MAX_LISTED_GRANTS = 100;
/**
 * Organization-wide activations also listed by name, for platforms that predate scope-wide revocation.
 * Completeness does not depend on it: revocation is set-based and the directory withdrawal is scope-wide.
 */
const MAX_NOTIFIED_ACTIVATIONS = 1_000;

export type ChatScopeStopErrorCode = "not_found" | "already_stopped" | "stale_revision" | "project_access";

export class ChatScopeStopError extends Error {
  constructor(
    public readonly code: ChatScopeStopErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ChatScopeStopError";
  }
}

export interface ChatScopeStopInput {
  scopeId: string;
  actorId: string;
  clientRequestId: string;
  expectedRevision: number;
  payloadHash: string;
}

export interface ChatScopeStopResult {
  receipt: CollaborationScopeStopReceipt;
  /** Non-owner actors whose access or entry ended in this commit; empty on replay. */
  revokedActorIds: string[];
  /**
   * Shared work of the old generation was still running at commit: the stop's operation stays
   * `accepted` (the durable drain marker) and the Chat stays fenced until the drain finishes.
   */
  drainPending: boolean;
}

/** The stored operation result: the receipt plus the generation whose shared work the drain fences. */
export const StoredStopSchema = z.object({
  receipt: CollaborationScopeStopReceiptSchema,
  fencedGeneration: z.number().int().positive(),
  pendingRuns: z.array(z.object({
    chatId: z.string().max(200), runId: z.string().max(200),
  }).strict()).max(100).optional(),
}).strict();

const ACTIVE_RUN_STATES = ["accepted", "running", "waiting_for_approval", "waiting_for_input"] as const;
/** Upper bound on running shared work handled per drain pass; the sweep picks up anything beyond. */
export const MAX_DRAINED_RUNS = 100;

/** Shared work of a scope that is claimed and not finished: a claimed turn whose run is missing or active. */
export async function findRunningSharedWork(
  executor: Kysely<OwnerCollaborationDatabase> | Transaction<OwnerCollaborationDatabase>,
  scopeId: string,
): Promise<Array<{ queuedTurnId: string; chatId: string; runId: string | null }>> {
  const rows = await executor.selectFrom("chat_queued_turns as queued")
    .leftJoin("chat_runs as run", "run.id", "queued.claimed_run_id")
    .select(["queued.id as queued_id", "queued.chat_id", "queued.claimed_run_id", "run.status as run_status"])
    .where("queued.collaboration_scope_id", "=", scopeId)
    .where("queued.status", "=", "claimed")
    .where((eb) => eb.or([eb("run.id", "is", null), eb("run.status", "in", [...ACTIVE_RUN_STATES])]))
    .orderBy("queued.created_at").orderBy("queued.id")
    .limit(MAX_DRAINED_RUNS)
    .execute();
  return rows.map((row) => ({ queuedTurnId: row.queued_id, chatId: row.chat_id, runId: row.claimed_run_id }));
}

interface Recipient {
  actorId: string;
  invitationId?: string;
}

export class ChatScopeStopRepository {
  private readonly createEventId: () => string;

  constructor(
    private readonly db: Kysely<OwnerCollaborationDatabase>,
    private readonly options: {
      now: () => Date;
      chatRepository?: ChatRepository;
      createEventId?: () => string;
    },
  ) {
    this.createEventId = options.createEventId ?? randomUUID;
  }

  async stop(input: ChatScopeStopInput): Promise<ChatScopeStopResult> {
    if (this.options.chatRepository) {
      return this.options.chatRepository.withTransaction((repository) => this.stopWithin(
        repository.kysely as unknown as Transaction<OwnerCollaborationDatabase>,
        input,
        repository,
      ));
    }
    return this.db.transaction().execute((trx) => this.stopWithin(trx, input));
  }

  private async stopWithin(
    trx: Transaction<OwnerCollaborationDatabase>,
    input: ChatScopeStopInput,
    canonicalChatRepository?: ChatRepository,
  ): Promise<ChatScopeStopResult> {
    const nowDate = this.options.now();
    const now = nowDate.toISOString();
    const scope = await trx.selectFrom("collaboration_scopes").selectAll()
      .where("id", "=", input.scopeId)
      .where("deleted_at", "is", null)
      .where("lifecycle", "!=", "deleted")
      .forUpdate()
      .executeTakeFirst();
    if (!scope || scope.owner_id !== input.actorId) throw new ChatScopeStopError("not_found", "Shared Chat not found");
    const replay = await readStopReplay(trx, input);
    if (replay) return { ...replay, revokedActorIds: [] };
    if (scope.kind === "project" || scope.membership_mode !== "direct" || scope.parent_scope_id !== null) {
      throw new ChatScopeStopError("project_access", "Project access is managed on the project");
    }
    if (scope.kind !== "chat") throw new ChatScopeStopError("not_found", "Shared Chat not found");
    await requireAcceptedOwner(trx, scope.id, input.actorId);
    await requireNoCutoverMaintenance(trx, scope.id);
    // A different request on a stopped scope is refused whatever revision it names (frozen contract).
    if (scope.lifecycle !== "shared") throw new ChatScopeStopError("already_stopped", "Chat sharing already stopped");
    if (Number(scope.revision) !== input.expectedRevision) {
      throw new ChatScopeStopError("stale_revision", "Scope revision changed");
    }
    const chat = await trx.selectFrom("chats").select(["id", "revision", "collaboration"])
      .where("id", "=", scope.resource_id)
      .where("owner_type", "=", scope.owner_type)
      .where("owner_id", "=", scope.owner_id)
      .forUpdate()
      .executeTakeFirst();
    if (!chat || !bindingNamesScope(chat.collaboration, scope.id)) {
      throw new CollaborationRepositoryError("conflict", "Chat collaboration binding changed");
    }

    // Who had an entry: read under the scope lock before anything is retired.
    const members = await trx.selectFrom("collaboration_members")
      .select(["actor_id", "invitation_id", "status"])
      .where("scope_id", "=", scope.id)
      .where("role", "!=", "owner")
      .where("status", "in", ["accepted", "pending"])
      .forUpdate()
      .execute();
    const memberGrants = await trx.selectFrom("collaboration_grants")
      .select("audience_actor_id")
      .where("scope_id", "=", scope.id)
      .where("audience_kind", "=", "member")
      .where("state", "in", ["pending", "active"])
      .orderBy("created_at").orderBy("id")
      .limit(MAX_LISTED_GRANTS)
      .execute();
    const activations = await trx.selectFrom("collaboration_grant_activations as activation")
      .innerJoin("collaboration_grants as grant", "grant.id", "activation.grant_id")
      .select("activation.actor_id")
      .where("grant.scope_id", "=", scope.id)
      .orderBy("activation.actor_id")
      .limit(MAX_NOTIFIED_ACTIVATIONS)
      .execute();
    const recipients = collectRecipients(scope.owner_id, [
      ...members.map((member) => ({
        actorId: member.actor_id,
        ...(member.invitation_id === null ? {} : { invitationId: member.invitation_id }),
      })),
      ...memberGrants.flatMap((grant) => grant.audience_actor_id ? [{ actorId: grant.audience_actor_id }] : []),
      ...activations.map((activation) => ({ actorId: activation.actor_id })),
    ]);
    const chunks = chunk(recipients, DIRECTORY_EVENT_RECIPIENT_LIMIT);
    const nextRevision = input.expectedRevision + chunks.length;

    // Optimistic concurrency lives in the write: any concurrent access change already moved the revision.
    const updated = await trx.updateTable("collaboration_scopes").set({
      lifecycle: "private",
      revision: nextRevision,
      auth_epoch: sql<number>`auth_epoch + 1`,
      authority_generation: sql<number>`authority_generation + 1`,
      updated_at: now,
    }).where("id", "=", scope.id)
      .where("revision", "=", input.expectedRevision)
      .where("lifecycle", "=", "shared")
      .where("membership_mode", "=", "direct")
      .where("parent_scope_id", "is", null)
      .where("kind", "=", "chat")
      .returningAll()
      .executeTakeFirst();
    if (!updated) throw new ChatScopeStopError("stale_revision", "Scope revision changed");

    const revokedGrants = await trx.updateTable("collaboration_grants").set({
      state: "revoked",
      revision: sql<number>`revision + 1`,
      revoked_at: now,
      updated_at: now,
    }).where("scope_id", "=", scope.id)
      .where("state", "in", ["pending", "active"])
      .returning("id")
      .execute();
    await trx.deleteFrom("collaboration_grant_activations")
      .where("grant_id", "in", trx.selectFrom("collaboration_grants").select("id").where("scope_id", "=", scope.id))
      .execute();
    const revokedMemberships = await revokeMembers(trx, scope.id, "accepted", now);
    const revokedInvitations = await revokeMembers(trx, scope.id, "pending", now);
    const cancelledQueuedTurns = await trx.updateTable("chat_queued_turns").set({
      status: "cancelled",
      cancelled_at: now,
      updated_at: now,
    }).where("chat_id", "=", chat.id)
      .where("collaboration_scope_id", "=", scope.id)
      .where("status", "=", "queued")
      .returning("id")
      .execute();
    const generation = Number(updated.authority_generation);
    // Already-running shared work of the old generation is cancelled and drained after commit by the
    // durable drain (never an external call under these locks). While its marker is accepted, the
    // execution guard refuses private owner runs on this Chat and the share path refuses to re-share it.
    const runningWork = await findRunningSharedWork(trx, scope.id);
    const drainPending = runningWork.length > 0;

    // The Chat itself stays: same lifecycle and history. Clearing the binding ends the
    // discussion-only fence, so the owner's runs take the private path again once nothing is draining.
    const nextChatRevision = Number(chat.revision) + 1;
    const updatedChat = await trx.updateTable("chats").set({
      collaboration: null,
      revision: nextChatRevision,
      updated_at: now,
    }).where("id", "=", chat.id)
      .where("revision", "=", Number(chat.revision))
      .returning("id")
      .executeTakeFirst();
    if (!updatedChat) throw new CollaborationRepositoryError("conflict", "Chat changed");
    const chatOwner = { type: scope.owner_type, ownerId: scope.owner_id };
    if (canonicalChatRepository) {
      await canonicalChatRepository.appendOutboxEvent(chatOwner, chat.id, nextChatRevision, "chat.updated", {});
    } else {
      await trx.insertInto("chat_outbox").values({
        owner_type: scope.owner_type,
        owner_id: scope.owner_id,
        chat_id: chat.id,
        revision: nextChatRevision,
        event_type: "chat.updated",
        payload: jsonb({}),
        created_at: now,
      }).execute();
    }

    const latest = await trx.selectFrom("collaboration_events")
      .select(({ fn }) => fn.max("scope_seq").as("sequence"))
      .where("scope_id", "=", scope.id)
      .executeTakeFirst();
    const firstSequence = Number(latest?.sequence ?? 0) + 1;
    for (const [index, group] of chunks.entries()) {
      const eventId = this.createEventId();
      await trx.insertInto("collaboration_events").values({
        scope_id: scope.id,
        scope_seq: firstSequence + index,
        event_id: eventId,
        resource_kind: "chat",
        resource_id: scope.resource_id,
        revision: input.expectedRevision + index + 1,
        authority_generation: generation,
        event_type: STOP_ACTION,
        payload: jsonb({}),
        created_at: now,
      }).execute();
      await trx.insertInto("collaboration_directory_outbox").values({
        event_id: eventId,
        scope_id: scope.id,
        recipient_actor_ids: jsonb(group),
        authority_runtime_id: updated.authority_runtime_id,
        authority_generation: generation,
        resource_kind: "chat",
        discovery_state: "revoked",
        retry_after: now,
        delivered_at: null,
        created_at: now,
      }).execute();
    }

    const receipt = CollaborationScopeStopReceiptSchema.parse({
      scope: {
        id: scope.id,
        lifecycle: "private",
        revision: String(nextRevision),
        authorityGeneration: String(generation),
      },
      stoppedAt: now,
      // A legacy accepted membership is an access grant of its own.
      revokedGrants: revokedGrants.length + revokedMemberships.length,
      revokedInvitations: revokedInvitations.length,
      cancelledQueuedTurns: cancelledQueuedTurns.length,
    });
    await trx.insertInto("collaboration_audit").values({
      scope_id: scope.id,
      actor_id: input.actorId,
      action: STOP_ACTION,
      outcome: "completed",
      revision: nextRevision,
      reason_code: `grants:${receipt.revokedGrants};invitations:${receipt.revokedInvitations};queued:${receipt.cancelledQueuedTurns}`,
      created_at: now,
    }).execute();
    // The operation row is the receipt store and, while `accepted`, the durable drain marker keyed by
    // scope and fenced generation; a restart resumes it from here.
    await trx.insertInto("collaboration_operations").values({
      scope_id: scope.id,
      actor_id: input.actorId,
      client_request_id: input.clientRequestId,
      operation_kind: OPERATION_KIND,
      payload_hash: input.payloadHash,
      status: drainPending ? "accepted" : "completed",
      result_ref: jsonb(StoredStopSchema.parse({ receipt, fencedGeneration: Number(scope.authority_generation),
        pendingRuns: runningWork.flatMap(work => work.runId ? [{ chatId: work.chatId, runId: work.runId }] : []),
      })),
      expected_revision: input.expectedRevision,
      accepted_auth_epoch: Number(scope.auth_epoch),
      created_at: now,
      expires_at: new Date(nowDate.getTime() + OPERATION_RETENTION_MS).toISOString(),
    }).execute();
    return {
      receipt,
      revokedActorIds: recipients.map((recipient) => recipient.actorId).filter((actorId) => actorId !== scope.owner_id),
      drainPending,
    };
  }
}

export const STOP_OPERATION_KIND = OPERATION_KIND;

/** True while a stop of this Chat's direct scope still has old shared work to drain. */
export async function hasPendingStopDrain(
  executor: Kysely<OwnerCollaborationDatabase> | Transaction<OwnerCollaborationDatabase>,
  owner: { type: "personal" | "organization"; ownerId: string },
  chatId: string,
): Promise<boolean> {
  const row = await executor.selectFrom("collaboration_operations as operation")
    .innerJoin("collaboration_scopes as scope", "scope.id", "operation.scope_id")
    .select("operation.scope_id")
    .where("scope.owner_type", "=", owner.type)
    .where("scope.owner_id", "=", owner.ownerId)
    .where("scope.kind", "=", "chat")
    .where("scope.resource_id", "=", chatId)
    .where("operation.operation_kind", "=", OPERATION_KIND)
    .where("operation.status", "=", "accepted")
    .limit(1)
    .executeTakeFirst();
  return Boolean(row);
}

/** Same request and payload: the original receipt, whatever happened to the scope since. */
async function readStopReplay(
  trx: Transaction<OwnerCollaborationDatabase>,
  input: ChatScopeStopInput,
): Promise<{ receipt: CollaborationScopeStopReceipt; drainPending: boolean } | null> {
  const row = await trx.selectFrom("collaboration_operations")
    .select(["payload_hash", "status", "result_ref"])
    .where("scope_id", "=", input.scopeId)
    .where("actor_id", "=", input.actorId)
    .where("client_request_id", "=", input.clientRequestId)
    .where("operation_kind", "=", OPERATION_KIND)
    .executeTakeFirst();
  if (!row) return null;
  if (row.payload_hash !== input.payloadHash) {
    throw new CollaborationRepositoryError("conflict", "Operation key payload changed");
  }
  if (row.status === "failed" || row.result_ref === null) {
    throw new CollaborationRepositoryError("conflict", "Operation has not completed");
  }
  const stored: unknown = typeof row.result_ref === "string" ? JSON.parse(row.result_ref) : row.result_ref;
  const current = StoredStopSchema.safeParse(stored);
  if (current.success) return { receipt: current.data.receipt, drainPending: row.status === "accepted" };
  // Completed operations persisted before the drain was added stored the receipt directly.
  if (row.status === "completed") return { receipt: CollaborationScopeStopReceiptSchema.parse(stored), drainPending: false };
  throw new CollaborationRepositoryError("conflict", "Operation has not completed");
}

async function revokeMembers(
  trx: Transaction<OwnerCollaborationDatabase>,
  scopeId: string,
  status: "accepted" | "pending",
  now: string,
): Promise<Array<{ actor_id: string }>> {
  return trx.updateTable("collaboration_members").set({
    status: "revoked",
    revision: sql<number>`revision + 1`,
    updated_at: now,
  }).where("scope_id", "=", scopeId)
    .where("role", "!=", "owner")
    .where("status", "=", status)
    .returning("actor_id")
    .execute();
}

/** Same in-lock fence as the other direct-scope writers: a scope under cutover maintenance is not mutable. */
async function requireNoCutoverMaintenance(trx: Transaction<OwnerCollaborationDatabase>, scopeId: string): Promise<void> {
  const cutover = await sql<{ phase: string }>`SELECT phase FROM collaboration_cutover_journal
    WHERE scope_id = ${scopeId} AND phase IN ('fenced', 'drained', 'staged', 'verified', 'blocked')`
    .execute(trx);
  if (cutover.rows[0]) {
    throw new CollaborationRepositoryError("conflict", "Collaboration cutover maintenance is active");
  }
}

/** Owner first, one entry per actor; a pending invitation keeps its pointer so the platform withdraws it. */
function collectRecipients(ownerId: string, entries: Recipient[]): Recipient[] {
  const byActor = new Map<string, Recipient>([[ownerId, { actorId: ownerId }]]);
  for (const entry of entries) {
    const existing = byActor.get(entry.actorId);
    if (!existing || (!existing.invitationId && entry.invitationId)) byActor.set(entry.actorId, entry);
  }
  return [...byActor.values()];
}

function chunk<T>(values: readonly T[], size: number): T[][] {
  const groups: T[][] = [];
  for (let offset = 0; offset < values.length; offset += size) groups.push(values.slice(offset, offset + size));
  return groups;
}

function bindingNamesScope(value: unknown, scopeId: string): boolean {
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch (error: unknown) {
      if (!(error instanceof SyntaxError)) throw error;
      return false;
    }
  }
  return typeof parsed === "object" && parsed !== null && "scopeId" in parsed
    && (parsed as { scopeId?: unknown }).scopeId === scopeId;
}
