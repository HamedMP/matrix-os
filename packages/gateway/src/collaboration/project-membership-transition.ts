import { hasGoogleContextMarker } from "../google-data/runtime/contexts-schema.js";
import { hasAudienceRestrictedChatMaterial } from "../chat/drive-sharing-guard.js";
import type { Transaction } from "kysely";
import type { OwnerCollaborationDatabase } from "./database.js";
import { toOutbox, type ChatOutboxEvent } from "../chat/records.js";
import type { SharedChatExecutionCapability } from "./chat-scope.js";
import { jsonb } from "./repository-shared.js";
import { chatHasLivePrivateMemoryRun, invalidatePrivateMemorySessions } from "../memory/chat-sharing.js";

const MAX_PROJECT_RESOURCE_SCOPES = 100_000;
const MAX_DIRECT_SCOPE_MEMBERS = 8;

type CollaborationTransaction = Transaction<OwnerCollaborationDatabase>;

export class ProjectMembershipTransitionError extends Error {
  constructor(public readonly code: "conflict" | "capacity") {
    super("Project membership transition is unavailable");
    this.name = "ProjectMembershipTransitionError";
  }
}

/**
 * A private Chat must not become shared while one of its live runs received the owner's private memories (WS-5):
 * the reply would be written into a transcript its new readers can open. The check takes the Chat row lock that
 * admission, retry and every memory read for a run take, and holds it until the sharing commits; the owner retries
 * once the run has finished. In the same transaction, native sessions that hold private memory stop being resumable.
 */
export async function fencePrivateMemoryRuns(
  trx: CollaborationTransaction,
  input: { chatId: string; ownerType: "personal" | "organization"; ownerId: string },
): Promise<void> {
  const executor = trx as unknown as Transaction<unknown>;
  if (await chatHasLivePrivateMemoryRun(executor, { type: input.ownerType, ownerId: input.ownerId }, input.chatId)) {
    throw new ProjectMembershipTransitionError("conflict");
  }
  await invalidatePrivateMemorySessions(executor, input.chatId);
}

/** Called only after a Chat acquires shared project authority in this transaction. */
export async function revokeProjectSharedChatCredentials(
  trx: CollaborationTransaction,
  input: { chatId: string; ownerType: "personal" | "organization"; ownerId: string; now: Date },
): Promise<ChatOutboxEvent | null> {
  const chat = await trx.selectFrom("chats").select(["id", "owner_type", "owner_id", "revision"])
    .where("id", "=", input.chatId).forUpdate().executeTakeFirst();
  if (!chat) return null;
  if (chat.owner_type !== input.ownerType || chat.owner_id !== input.ownerId) {
    throw new ProjectMembershipTransitionError("conflict");
  }
  // Admission/queue claim hold this same Chat lock. Do not publish a private
  // automatic transcript while owner-source work can still be in flight.
  const activeRoutine = await trx.selectFrom("chat_runs as run")
    .innerJoin("chat_turns as turn", "turn.id", "run.turn_id").select("run.id")
    .where("run.chat_id", "=", chat.id)
    .where("run.status", "in", ["accepted", "running", "waiting_for_approval", "waiting_for_input"])
    .where(eb => eb.or([
      eb("turn.client_request_id", "like", "req\\_routine\\_%"),
      eb("turn.client_request_id", "like", "req\\_slack\\_summary\\_%"),
      eb.exists(eb.selectFrom("chat_queued_turns as queued").select("queued.id")
        .whereRef("queued.chat_id", "=", "run.chat_id").whereRef("queued.claimed_turn_id", "=", "run.turn_id")
        .where(qb => qb.or([
          qb("queued.client_request_id", "like", "req\\_routine\\_%"),
          qb("queued.client_request_id", "like", "req\\_slack\\_summary\\_%"),
        ]))),
    ])).limit(1).executeTakeFirst();
  const queuedRoutine = await trx.selectFrom("chat_queued_turns").select("id")
    .where("chat_id", "=", chat.id).where("collaboration_scope_id", "is", null)
    .where("status", "=", "queued")
    .where(eb => eb.or([
      eb("client_request_id", "like", "req\\_routine\\_%"),
      eb("client_request_id", "like", "req\\_slack\\_summary\\_%"),
    ])).limit(1).executeTakeFirst();
  if (activeRoutine || queuedRoutine) throw new ProjectMembershipTransitionError("conflict");
  await trx.updateTable("chat_credentials").set({ revealed: false })
    .where("chat_id", "=", chat.id).where("revealed", "=", true).execute();
  const nextRevision = Number(chat.revision) + 1;
  const updated = await trx.updateTable("chats").set({ revision: nextRevision, updated_at: input.now })
    .where("id", "=", chat.id).where("revision", "=", Number(chat.revision))
    .returning("id").executeTakeFirst();
  if (!updated) throw new ProjectMembershipTransitionError("conflict");
  const outbox = await trx.insertInto("chat_outbox").values({
    owner_type: input.ownerType, owner_id: input.ownerId, chat_id: chat.id,
    revision: nextRevision, event_type: "chat.updated", payload: {}, created_at: input.now,
  }).returningAll().executeTakeFirstOrThrow();
  return toOutbox(outbox);
}

/**
 * Replaces standalone Chat/terminal grants with the parent project's sole
 * membership authority. The caller already holds the project scope lock and
 * invokes this inside the same transaction as publication. The production
 * activation path takes the Google context lock before the project scope.
 */
export async function reconcileProjectMembershipAtPublication(
  trx: CollaborationTransaction,
  input: {
    projectScopeId: string;
    ownerType: "personal" | "organization";
    ownerId: string;
    requestedBy: string;
    destinationAuthorityRuntimeId: string;
    destinationAuthorityGeneration: number;
    now: Date;
    createEventId: () => string;
    executionCapability?: SharedChatExecutionCapability | null;
  },
): Promise<ChatOutboxEvent[]> {
  const chatEvents: ChatOutboxEvent[] = [];
  const children = await trx.selectFrom("collaboration_resource_bindings as binding")
    .innerJoin("collaboration_scopes as child", "child.id", "binding.resource_scope_id")
    .select([
      "child.id",
      "child.owner_type",
      "child.owner_id",
      "child.kind",
      "child.resource_id",
      "child.parent_scope_id",
      "child.membership_mode",
      "child.lifecycle",
      "child.revision",
      "child.auth_epoch",
      "child.authority_runtime_id",
      "child.authority_generation",
      "child.deleted_at",
      "binding.resource_kind",
      "binding.resource_id as binding_resource_id",
    ])
    .where("binding.project_scope_id", "=", input.projectScopeId)
    .where("binding.resource_kind", "in", ["chat", "terminal"])
    .orderBy("child.id", "asc")
    .limit(MAX_PROJECT_RESOURCE_SCOPES + 1)
    .forUpdate("child")
    .execute();
  if (children.length > MAX_PROJECT_RESOURCE_SCOPES) {
    throw new ProjectMembershipTransitionError("capacity");
  }

  for (const child of children) {
    if (child.owner_type !== input.ownerType
      || child.owner_id !== input.ownerId
      || child.kind !== child.resource_kind
      || child.resource_id !== child.binding_resource_id
      || child.deleted_at !== null
      || child.lifecycle === "deleted"
      || (child.kind !== "chat" && child.kind !== "terminal")) {
      throw new ProjectMembershipTransitionError("conflict");
    }

    if (child.kind === "chat") {
      // Admission takes this same Chat lock. Keep it until publication commits.
      const chat = await trx.selectFrom("chats").select(["id", "owner_type", "owner_id"])
        .where("id", "=", child.resource_id).forUpdate().executeTakeFirst();
      if (chat && (chat.owner_type !== input.ownerType || chat.owner_id !== input.ownerId)) {
        throw new ProjectMembershipTransitionError("conflict");
      }
      if (await hasGoogleContextMarker(trx, input.ownerId, child.resource_id) || await hasAudienceRestrictedChatMaterial(trx, child.resource_id)) {
        throw new ProjectMembershipTransitionError("conflict");
      }
      // Only a Chat that is private until this publication; an already shared one never receives private memory.
      if (child.lifecycle === "private" || child.lifecycle === "preparing") {
        await fencePrivateMemoryRuns(trx, { chatId: child.resource_id, ownerType: input.ownerType, ownerId: input.ownerId });
      }
    }

    const members =await trx.selectFrom("collaboration_members")
      .selectAll()
      .where("scope_id", "=", child.id)
      .orderBy("actor_id", "asc")
      .limit(MAX_DIRECT_SCOPE_MEMBERS + 1)
      .forUpdate()
      .execute();
    if (members.length > MAX_DIRECT_SCOPE_MEMBERS) {
      throw new ProjectMembershipTransitionError("capacity");
    }

    if (child.membership_mode === "inherited") {
      if (child.parent_scope_id !== input.projectScopeId || members.length > 0
        || (child.lifecycle !== "preparing" && child.lifecycle !== "recovering")) {
        throw new ProjectMembershipTransitionError("conflict");
      }
    } else if (child.parent_scope_id !== null
      || (child.lifecycle !== "private" && child.lifecycle !== "shared")) {
      throw new ProjectMembershipTransitionError("conflict");
    }

    const nextRevision = Number(child.revision) + 1;
    const nextAuthEpoch = Number(child.auth_epoch) + 1;
    const updated = await trx.updateTable("collaboration_scopes").set({
      parent_scope_id: input.projectScopeId,
      membership_mode: "inherited",
      lifecycle: "shared",
      revision: nextRevision,
      auth_epoch: nextAuthEpoch,
      authority_runtime_id: input.destinationAuthorityRuntimeId,
      authority_generation: input.destinationAuthorityGeneration,
      ...(child.kind === "chat" ? {
        execution_generation: input.executionCapability?.executionGeneration ?? null,
        execution_eligibility: input.executionCapability
          ? jsonb(input.executionCapability.eligibility)
          : null,
      } : {}),
      updated_at: input.now,
    }).where("id", "=", child.id)
      .where("membership_mode", "=", child.membership_mode)
      .where("revision", "=", Number(child.revision))
      .where("auth_epoch", "=", Number(child.auth_epoch))
      .returning("id")
      .executeTakeFirst();
    if (!updated) throw new ProjectMembershipTransitionError("conflict");

    if (child.kind === "chat") {
      const event = await revokeProjectSharedChatCredentials(trx, {
        chatId: child.resource_id, ownerType: input.ownerType, ownerId: input.ownerId, now: input.now,
      });
      if (event && input.ownerType === "personal") chatEvents.push(event);
    }

    if (child.membership_mode === "direct") {
      const removed = await trx.deleteFrom("collaboration_members")
        .where("scope_id", "=", child.id)
        .returning("actor_id")
        .execute();
      if (removed.length !== members.length) {
        throw new ProjectMembershipTransitionError("conflict");
      }

      const recipients = members
        .filter((member) => member.actor_id !== input.ownerId
          && (member.status === "accepted" || member.status === "pending"))
        .map((member) => member.actor_id);
      if (recipients.length > 0) {
        await trx.insertInto("collaboration_directory_outbox").values({
          event_id: input.createEventId(),
          scope_id: child.id,
          recipient_actor_ids: recipients,
          authority_runtime_id: input.destinationAuthorityRuntimeId,
          authority_generation: input.destinationAuthorityGeneration,
          resource_kind: child.kind,
          discovery_state: "revoked",
          retry_after: input.now,
          attempts: 0,
          delivered_at: null,
          created_at: input.now,
        }).execute();
      }
      await trx.insertInto("collaboration_audit").values({
        scope_id: child.id,
        actor_id: input.requestedBy,
        action: "project.item_grants.reconciled",
        outcome: "completed",
        revision: nextRevision,
        reason_code: "project_inheritance",
        created_at: input.now,
      }).execute();
    }
  }
  return chatEvents;
}
