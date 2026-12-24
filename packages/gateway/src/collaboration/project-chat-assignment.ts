import { boundedProvenanceTransaction } from "../google-data/provenance/transaction.js";
import { hasGoogleContextMarker, lockGoogleContexts } from "../google-data/runtime/contexts-schema.js";
import type { Kysely, Transaction } from "kysely";
import type { ChatDatabase } from "../chat/database.js";
import { hasAudienceRestrictedChatMaterial } from "../chat/drive-sharing-guard.js";
import { closeQueueGap } from "../chat/queue-positions.js";
import type { ChatOwner, ChatOutboxEvent, ChatRecord } from "../chat/records.js";
import type { ChatRepository } from "../chat/repository.js";
import type { OwnerCollaborationDatabase } from "./database.js";
import { createProjectInheritanceResolver, ProjectInheritanceError } from "./project-inheritance.js";
import { publishProjectChatRoutes } from "./project-chat-routes.js";
import { appendMutationRecords, jsonb, type ScopeRow } from "./repository-shared.js";
import type {
  CollaborationChatScopeService,
  SharedChatExecutionCapability,
} from "./chat-scope.js";

const MAX_BACKFILL_BATCH = 200;

type CollaborationTransaction = Transaction<OwnerCollaborationDatabase>;
type AssignmentRepository = Pick<ChatRepository, "create" | "update">;

export interface ProjectChatAssignmentCoordinator {
  run(
    owner: ChatOwner,
    operation: (repository: AssignmentRepository) => Promise<ChatRecord>,
  ): Promise<ChatRecord>;
  backfill(): Promise<number>;
}

interface ReconciliationEffects {
  chatEvents: ChatOutboxEvent[];
  scopeIdsToRevokeSessions: string[];
}

interface BoundChat {
  bindingId: string;
  projectScopeId: string;
  bindingAuthorityRuntimeId: string;
  bindingAuthorityGeneration: number;
  bindingRevision: number;
  bindingReadiness: "ready" | "blocked";
  scope: ScopeRow;
}

class AssignmentOperationError extends Error {
  constructor(readonly original: unknown) {
    super("Chat assignment operation failed");
    this.name = "AssignmentOperationError";
  }
}

/**
 * Keeps a Chat's inherited scope in the same transaction as its project assignment.
 * Route publications use the durable directory outbox; live sessions for child scopes
 * whose authority ends or changes are closed immediately after commit, and later
 * authorization resolves against the current owner scope.
 */
export function createProjectChatAssignmentCoordinator(options: {
  db: Kysely<OwnerCollaborationDatabase>;
  chatRepository: ChatRepository;
  now?: () => Date;
  shouldContinue?: () => boolean;
  createBindingId?: () => string;
  createScopeId?: () => string;
  onScopeEnded?: (scopeId: string) => void;
  chatScope?: Pick<CollaborationChatScopeService, "withCurrentExecutionCapability">;
}): ProjectChatAssignmentCoordinator {
  const now = options.now ?? (() => new Date());
  const shouldContinue = options.shouldContinue ?? (() => true);
  const inheritance = createProjectInheritanceResolver({
    db: options.db,
    now,
    ...(options.createBindingId ? { createBindingId: options.createBindingId } : {}),
    ...(options.createScopeId ? { createScopeId: options.createScopeId } : {}),
  });

  async function targetProject(
    trx: CollaborationTransaction,
    owner: ChatOwner,
    projectId: string | undefined,
  ) {
    if (!projectId) return null;
    return (await trx.selectFrom("collaboration_scopes").selectAll()
      .where("owner_type", "=", owner.type)
      .where("owner_id", "=", owner.ownerId)
      .where("kind", "=", "project")
      .where("resource_id", "=", projectId)
      .where("membership_mode", "=", "direct")
      .where("lifecycle", "=", "shared")
      .where("deleted_at", "is", null)
      .forUpdate()
      .executeTakeFirst()) ?? null;
  }

  async function currentBinding(
    trx: CollaborationTransaction,
    owner: ChatOwner,
    chatId: string,
  ): Promise<BoundChat | null> {
    const rows = await trx.selectFrom("collaboration_resource_bindings as binding")
      .innerJoin("collaboration_scopes as child", "child.id", "binding.resource_scope_id")
      .select([
        "binding.id as binding_id",
        "binding.project_scope_id",
        "binding.authority_runtime_id as binding_authority_runtime_id",
        "binding.authority_generation as binding_authority_generation",
        "binding.revision as binding_revision",
        "binding.readiness as binding_readiness",
        "child.id",
        "child.owner_type",
        "child.owner_id",
        "child.organization_id",
        "child.kind",
        "child.resource_id",
        "child.parent_scope_id",
        "child.membership_mode",
        "child.lifecycle",
        "child.revision",
        "child.auth_epoch",
        "child.authority_runtime_id",
        "child.authority_generation",
        "child.execution_generation",
        "child.execution_eligibility",
        "child.created_at",
        "child.updated_at",
        "child.deleted_at",
      ])
      .where("binding.resource_kind", "=", "chat")
      .where("binding.resource_id", "=", chatId)
      .where("child.owner_type", "=", owner.type)
      .where("child.owner_id", "=", owner.ownerId)
      .where("child.kind", "=", "chat")
      .where("child.membership_mode", "=", "inherited")
      .where("child.lifecycle", "in", ["shared", "archived"])
      .where("child.deleted_at", "is", null)
      .orderBy("child.id", "asc")
      .limit(2)
      .forUpdate(["binding", "child"])
      .execute();
    if (rows.length > 1) throw new ProjectInheritanceError("conflict");
    const row = rows[0];
    if (!row) return null;
    const {
      binding_id: bindingId,
      project_scope_id: projectScopeId,
      binding_authority_runtime_id: bindingAuthorityRuntimeId,
      binding_authority_generation: bindingAuthorityGeneration,
      binding_revision: bindingRevision,
      binding_readiness: bindingReadiness,
      ...scope
    } = row;
    return {
      bindingId,
      projectScopeId,
      bindingAuthorityRuntimeId,
      bindingAuthorityGeneration: Number(bindingAuthorityGeneration),
      bindingRevision: Number(bindingRevision),
      bindingReadiness,
      scope,
    };
  }

  /**
   * Shared Chat execution paths serialize Project -> Chat scope -> Chat row.
   * Assignment operations must take those same rows before ChatRepository locks
   * the Chat, otherwise an owner update can deadlock queue admission or claim.
   */
  async function lockAssignmentRows(
    trx: CollaborationTransaction,
    owner: ChatOwner,
    chatId: string | undefined,
    targetProjectId: string | null | undefined,
  ): Promise<void> {
    const current = chatId
      ? await trx.selectFrom("chats").select("project_id")
        .where("id", "=", chatId)
        .where("owner_type", "=", owner.type)
        .where("owner_id", "=", owner.ownerId)
        .executeTakeFirst()
      : undefined;
    const projectIds = [...new Set([current?.project_id, targetProjectId]
      .filter((projectId): projectId is string => typeof projectId === "string"))].sort();
    if (projectIds.length > 0) {
      // Take the Google context lock before project/scope/Chat row locks.
      await boundedProvenanceTransaction<OwnerCollaborationDatabase, void>(trx, lockGoogleContexts<OwnerCollaborationDatabase>);
      await trx.selectFrom("collaboration_scopes").select("id")
        .where("owner_type", "=", owner.type)
        .where("owner_id", "=", owner.ownerId)
        .where("kind", "=", "project")
        .where("resource_id", "in", projectIds)
        .where("deleted_at", "is", null)
        .orderBy("id", "asc")
        .forUpdate()
        .execute();
    }
    if (chatId) {
      await trx.selectFrom("collaboration_scopes").select("id")
        .where("owner_type", "=", owner.type)
        .where("owner_id", "=", owner.ownerId)
        .where("kind", "=", "chat")
        .where("resource_id", "=", chatId)
        .where("deleted_at", "is", null)
        .orderBy("id", "asc")
        .forUpdate()
        .execute();
    }
  }

  function bindingMatchesProject(current: BoundChat, target: ScopeRow): boolean {
    return current.projectScopeId === target.id
      && current.bindingAuthorityRuntimeId === target.authority_runtime_id
      && current.bindingAuthorityGeneration === Number(target.authority_generation)
      && current.bindingReadiness === "ready"
      && current.scope.parent_scope_id === target.id
      && current.scope.organization_id === target.organization_id
      && current.scope.lifecycle === target.lifecycle
      && current.scope.authority_runtime_id === target.authority_runtime_id
      && Number(current.scope.authority_generation) === Number(target.authority_generation);
  }

  async function repairSameProjectBinding(
    trx: CollaborationTransaction,
    owner: ChatOwner,
    record: ChatRecord,
    current: BoundChat,
    target: ScopeRow,
    at: Date,
  ): Promise<string> {
    if (!target.organization_id || current.scope.kind !== "chat"
      || current.scope.resource_id !== record.chat.id) {
      throw new ProjectInheritanceError("conflict");
    }
    if (await hasAudienceRestrictedChatMaterial(trx, record.chat.id)) {
      throw new ProjectInheritanceError("resource_blocked");
    }
    const updatedScope = await trx.updateTable("collaboration_scopes").set({
      parent_scope_id: target.id,
      organization_id: target.organization_id,
      lifecycle: target.lifecycle,
      revision: Number(current.scope.revision) + 1,
      auth_epoch: Number(current.scope.auth_epoch) + 1,
      authority_runtime_id: target.authority_runtime_id,
      authority_generation: Number(target.authority_generation),
      updated_at: at,
    }).where("id", "=", current.scope.id)
      .where("membership_mode", "=", "inherited")
      .where("revision", "=", Number(current.scope.revision))
      .where("auth_epoch", "=", Number(current.scope.auth_epoch))
      .where("deleted_at", "is", null)
      .returningAll()
      .executeTakeFirst();
    if (!updatedScope) throw new ProjectInheritanceError("conflict");
    const updatedBinding = await trx.updateTable("collaboration_resource_bindings").set({
      authority_runtime_id: target.authority_runtime_id,
      authority_generation: Number(target.authority_generation),
      revision: record.chat.revision,
      readiness: "ready",
      blocker: null,
      updated_at: at,
    }).where("id", "=", current.bindingId)
      .where("project_scope_id", "=", target.id)
      .where("resource_scope_id", "=", current.scope.id)
      .where("authority_runtime_id", "=", current.bindingAuthorityRuntimeId)
      .where("authority_generation", "=", current.bindingAuthorityGeneration)
      .where("revision", "=", current.bindingRevision)
      .where("readiness", "=", current.bindingReadiness)
      .returning("id")
      .executeTakeFirst();
    if (!updatedBinding) throw new ProjectInheritanceError("conflict");
    await appendMutationRecords(trx, {
      scope: updatedScope,
      actorId: owner.ownerId,
      action: "project.item_binding.repaired",
      recipients: [],
      discoveryState: "accepted",
      publishDirectory: false,
      now: at.toISOString(),
      reasonCode: "project_inheritance_repaired",
    });
    await publishProjectChatRoutes(trx, { projectScopeId: target.id, now: at });
    return updatedScope.id;
  }

  async function cancelScopeQueuedTurns(
    trx: CollaborationTransaction,
    chatId: string,
    scopeId: string,
    at: Date,
  ): Promise<void> {
    const cancelledPositions = await trx.selectFrom("chat_queued_turns")
      .select("position")
      .where("chat_id", "=", chatId)
      .where("collaboration_scope_id", "=", scopeId)
      .where("status", "=", "queued")
      .orderBy("position", "asc")
      .forUpdate()
      .execute();
    await trx.updateTable("chat_queued_turns").set({
      status: "cancelled",
      cancelled_at: at,
      updated_at: at,
    }).where("chat_id", "=", chatId)
      .where("collaboration_scope_id", "=", scopeId)
      .where("status", "=", "queued")
      .execute();
    for (const [index, cancelled] of cancelledPositions.entries()) {
      // Each gap already closed moved the remaining ones up by one.
      await closeQueueGap(trx as unknown as Transaction<ChatDatabase>, {
        chatId, removedPosition: Number(cancelled.position) - index, at: at.toISOString(),
      });
    }
  }

  async function endBinding(
    trx: CollaborationTransaction,
    binding: BoundChat,
    at: Date,
  ): Promise<string> {
    await cancelScopeQueuedTurns(trx, binding.scope.resource_id, binding.scope.id, at);
    const ended = await trx.updateTable("collaboration_scopes").set({
      lifecycle: "deleted",
      revision: Number(binding.scope.revision) + 1,
      auth_epoch: Number(binding.scope.auth_epoch) + 1,
      updated_at: at,
      deleted_at: at,
    }).where("id", "=", binding.scope.id)
      .where("membership_mode", "=", "inherited")
      .where("revision", "=", Number(binding.scope.revision))
      .where("deleted_at", "is", null)
      .returningAll()
      .executeTakeFirst();
    if (!ended) throw new ProjectInheritanceError("conflict");
    const removed = await trx.deleteFrom("collaboration_resource_bindings")
      .where("id", "=", binding.bindingId)
      .where("project_scope_id", "=", binding.projectScopeId)
      .returning("id")
      .executeTakeFirst();
    if (!removed) throw new ProjectInheritanceError("conflict");
    await appendMutationRecords(trx, {
      scope: ended,
      actorId: ended.owner_id,
      action: "scope.deleted",
      recipients: [],
      discoveryState: "deleted",
      // Project-Chat directory rows have no child recipients and the current
      // directory contract has no route-delete operation. The deleted owner
      // scope fails every future exchange; publishing an ordinary child event
      // without its route parent would instead retry as a platform conflict.
      publishDirectory: false,
      now: at.toISOString(),
      reasonCode: "project_chat_moved",
    });
    return ended.id;
  }

  async function reparentDirectChatScope(
    trx: CollaborationTransaction,
    owner: ChatOwner,
    chatId: string,
    target: ScopeRow,
    at: Date,
    executionCapability: SharedChatExecutionCapability | null,
  ): Promise<string | undefined> {
    const direct = await trx.selectFrom("collaboration_scopes").selectAll()
      .where("owner_type", "=", owner.type)
      .where("owner_id", "=", owner.ownerId)
      .where("kind", "=", "chat")
      .where("resource_id", "=", chatId)
      .where("membership_mode", "=", "direct")
      .where("lifecycle", "in", ["private", "shared"])
      .where("deleted_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    if (!direct) return undefined;
    if (!target.organization_id || direct.organization_id !== target.organization_id) {
      throw new ProjectInheritanceError("conflict");
    }
    const members = await trx.selectFrom("collaboration_members").selectAll()
      .where("scope_id", "=", direct.id)
      .orderBy("actor_id", "asc")
      .limit(9)
      .forUpdate()
      .execute();
    if (members.length > 8) throw new ProjectInheritanceError("conflict");
    await cancelScopeQueuedTurns(trx, chatId, direct.id, at);
    const updated = await trx.updateTable("collaboration_scopes").set({
      parent_scope_id: target.id,
      membership_mode: "inherited",
      lifecycle: "shared",
      revision: Number(direct.revision) + 1,
      auth_epoch: Number(direct.auth_epoch) + 1,
      authority_runtime_id: target.authority_runtime_id,
      authority_generation: Number(target.authority_generation),
      execution_generation: executionCapability?.executionGeneration ?? null,
      execution_eligibility: executionCapability ? jsonb(executionCapability.eligibility) : null,
      updated_at: at,
    }).where("id", "=", direct.id)
      .where("membership_mode", "=", "direct")
      .where("revision", "=", Number(direct.revision))
      .where("auth_epoch", "=", Number(direct.auth_epoch))
      .returningAll()
      .executeTakeFirst();
    if (!updated) throw new ProjectInheritanceError("conflict");
    const removed = await trx.deleteFrom("collaboration_members")
      .where("scope_id", "=", direct.id)
      .returning("actor_id")
      .execute();
    if (removed.length !== members.length) throw new ProjectInheritanceError("conflict");
    await appendMutationRecords(trx, {
      scope: updated,
      actorId: owner.ownerId,
      action: "project.item_grants.reconciled",
      recipients: [],
      discoveryState: "revoked",
      publishDirectory: false,
      now: at.toISOString(),
      reasonCode: "project_inheritance",
    });
    return updated.id;
  }

  async function reconcile(
    trx: CollaborationTransaction,
    owner: ChatOwner,
    record: ChatRecord,
    executionCapability: SharedChatExecutionCapability | null,
  ): Promise<ReconciliationEffects> {
    const effects: ReconciliationEffects = { chatEvents: [], scopeIdsToRevokeSessions: [] };
    const at = now();
    const target = await targetProject(trx, owner, record.projectId);
    if (target && await hasGoogleContextMarker(trx, owner.ownerId, record.chat.id)) {
      throw new ProjectInheritanceError("resource_blocked");
    }
    const current = await currentBinding(trx, owner, record.chat.id);
    if (current && current.projectScopeId !== target?.id) {
      effects.scopeIdsToRevokeSessions.push(await endBinding(trx, current, at));
    }
    if (target && current?.projectScopeId === target.id && !bindingMatchesProject(current, target)) {
      effects.scopeIdsToRevokeSessions.push(await repairSameProjectBinding(
        trx,
        owner,
        record,
        current,
        target,
        at,
      ));
    }
    if (target && current?.projectScopeId !== target.id) {
      const reparentedScopeId = await reparentDirectChatScope(
        trx,
        owner,
        record.chat.id,
        target,
        at,
        executionCapability,
      );
      if (reparentedScopeId) effects.scopeIdsToRevokeSessions.push(reparentedScopeId);
      const result = await inheritance.bindOwnedResourceInTransaction(trx, {
        projectScopeId: target.id,
        ownerId: owner.ownerId,
        kind: "chat",
        resourceId: record.chat.id,
        authorityRuntimeId: target.authority_runtime_id,
        authorityGeneration: Number(target.authority_generation),
        revision: record.chat.revision,
        readiness: "ready",
        executionCapability,
      });
      if (result.chatEvent) effects.chatEvents.push(result.chatEvent);
    }
    return effects;
  }

  function publishEffects(owner: ChatOwner, effects: ReconciliationEffects): void {
    for (const event of effects.chatEvents) {
      options.chatRepository.publishCommittedExternalOutbox(owner, event);
    }
    for (const scopeId of effects.scopeIdsToRevokeSessions) {
      try {
        options.onScopeEnded?.(scopeId);
      } catch (error: unknown) {
        console.warn("[collaboration-project] Chat scope session revocation failed", error instanceof Error ? error.name : "UnknownError");
      }
    }
  }

  async function run(
    owner: ChatOwner,
    operation: (repository: AssignmentRepository) => Promise<ChatRecord>,
  ): Promise<ChatRecord> {
    try {
      let effects: ReconciliationEffects = { chatEvents: [], scopeIdsToRevokeSessions: [] };
      const execute = (executionCapability: SharedChatExecutionCapability | null) =>
        options.chatRepository.withTransaction(async (repository) => {
          let record: ChatRecord;
          try {
            const orderedRepository: AssignmentRepository = {
              create: async (operationOwner, input) => {
                // Idempotent create may return a Chat that has since moved to a
                // different Project. Resolve that Chat before taking any Project
                // locks so the original and current Projects are locked together
                // in the same canonical order.
                const existing = await repository.kysely.selectFrom("chats")
                  .select("id")
                  .where("owner_type", "=", operationOwner.type)
                  .where("owner_id", "=", operationOwner.ownerId)
                  .where("create_request_id", "=", input.clientRequestId)
                  .executeTakeFirst();
                await lockAssignmentRows(
                  repository.kysely as unknown as CollaborationTransaction,
                  operationOwner,
                  existing?.id,
                  input.projectId,
                );
                return repository.create(operationOwner, input);
              },
              update: async (operationOwner, chatId, input) => {
                await lockAssignmentRows(
                  repository.kysely as unknown as CollaborationTransaction,
                  operationOwner,
                  chatId,
                  input.projectId,
                );
                return repository.update(operationOwner, chatId, input);
              },
            };
            record = await operation(orderedRepository);
          } catch (error: unknown) {
            throw new AssignmentOperationError(error);
          }
          effects = await reconcile(
            repository.kysely as unknown as CollaborationTransaction,
            owner,
            record,
            executionCapability,
          );
          if (effects.chatEvents.some((event) => event.chatId === record.chat.id)) {
            const refreshed = await repository.get(owner, record.chat.id);
            if (!refreshed) throw new ProjectInheritanceError("conflict");
            return refreshed;
          }
          return record;
        });
      const result = options.chatScope
        ? await options.chatScope.withCurrentExecutionCapability(execute)
        : await execute(null);
      publishEffects(owner, effects);
      return result;
    } catch (error: unknown) {
      if (error instanceof AssignmentOperationError) throw error.original;
      if (error instanceof ProjectInheritanceError) throw error;
      console.warn("[collaboration-project] Chat project assignment failed", error instanceof Error ? error.name : "UnknownError");
      throw new ProjectInheritanceError("unavailable");
    }
  }

  async function backfill(): Promise<number> {
    let reconciled = 0;
    let cursor: string | undefined;
    while (shouldContinue()) {
      let candidates = options.db.selectFrom("chats as chat")
        .innerJoin("collaboration_scopes as project", (join) => join
          .onRef("project.owner_type", "=", "chat.owner_type")
          .onRef("project.owner_id", "=", "chat.owner_id")
          .onRef("project.resource_id", "=", "chat.project_id")
          .on("project.kind", "=", "project")
          .on("project.membership_mode", "=", "direct")
          .on("project.lifecycle", "=", "shared")
          .on("project.deleted_at", "is", null))
        .leftJoin("collaboration_resource_bindings as binding", (join) => join
          .onRef("binding.project_scope_id", "=", "project.id")
          .on("binding.resource_kind", "=", "chat")
          .onRef("binding.resource_id", "=", "chat.id"))
        .leftJoin("collaboration_scopes as child", "child.id", "binding.resource_scope_id")
        .select(["chat.id", "chat.owner_type", "chat.owner_id"])
        .where((expression) => expression.or([
          expression("binding.id", "is", null),
          expression("binding.readiness", "!=", "ready"),
          expression("binding.authority_runtime_id", "!=", expression.ref("project.authority_runtime_id")),
          expression("binding.authority_generation", "!=", expression.ref("project.authority_generation")),
          expression("child.parent_scope_id", "is", null),
          expression("child.parent_scope_id", "!=", expression.ref("project.id")),
          expression("child.organization_id", "is", null),
          expression("child.organization_id", "!=", expression.ref("project.organization_id")),
          expression("child.lifecycle", "!=", "shared"),
          expression("child.authority_runtime_id", "!=", expression.ref("project.authority_runtime_id")),
          expression("child.authority_generation", "!=", expression.ref("project.authority_generation")),
        ]));
      if (cursor) candidates = candidates.where("chat.id", ">", cursor);
      const rows = await candidates.orderBy("chat.id", "asc").limit(MAX_BACKFILL_BATCH).execute();
      if (rows.length === 0) return reconciled;
      for (const row of rows) {
        if (!shouldContinue()) return reconciled;
        try {
          const owner: ChatOwner = { type: row.owner_type, ownerId: row.owner_id };
          const repair = (executionCapability: SharedChatExecutionCapability | null) =>
            options.db.transaction().execute(async (trx) => {
              await lockAssignmentRows(trx, owner, row.id, undefined);
              const chat = await trx.selectFrom("chats")
                .select(["id", "project_id", "revision"])
                .where("id", "=", row.id)
                .where("owner_type", "=", owner.type)
                .where("owner_id", "=", owner.ownerId)
                .forUpdate()
                .executeTakeFirst();
              if (!chat) return null;
              const effects = await reconcile(trx, owner, {
                chat: {
                  id: chat.id,
                  ownerScope: owner,
                  title: "Backfill",
                  lifecycle: "active",
                  attention: "none",
                  revision: Number(chat.revision),
                  messageCount: 0,
                  createdAt: now().toISOString(),
                  updatedAt: now().toISOString(),
                },
                ...(chat.project_id ? { projectId: chat.project_id } : {}),
              }, executionCapability);
              const binding = await trx.selectFrom("collaboration_resource_bindings")
                .select("id")
                .where("resource_kind", "=", "chat")
                .where("resource_id", "=", chat.id)
                .executeTakeFirst();
              return {
                effects,
                repaired: binding !== undefined
                  && (effects.chatEvents.length > 0 || effects.scopeIdsToRevokeSessions.length > 0),
              };
            });
          const repaired = options.chatScope
            ? await options.chatScope.withCurrentExecutionCapability(repair)
            : await repair(null);
          if (repaired) {
            publishEffects(owner, repaired.effects);
            if (repaired.repaired) reconciled += 1;
          }
        } catch (error: unknown) {
          if (!(error instanceof ProjectInheritanceError)) throw error;
          console.warn("[collaboration-project] Chat assignment backfill skipped", error.code);
        }
      }
      cursor = rows.at(-1)!.id;
      if (rows.length < MAX_BACKFILL_BATCH) return reconciled;
    }
    return reconciled;
  }

  return { run, backfill };
}
