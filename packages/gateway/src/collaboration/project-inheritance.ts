import { boundedProvenanceTransaction } from "../google-data/provenance/transaction.js";
import { hasGoogleContextMarker, lockGoogleContexts } from "../google-data/runtime/contexts-schema.js";
import { hasAudienceRestrictedChatMaterial } from "../chat/drive-sharing-guard.js";
import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Selectable, type Transaction } from "kysely";
import { z } from "zod/v4";
import type {
  CollaborationResourceBindingsTable,
  OwnerCollaborationDatabase,
} from "./database.js";
import { publishProjectChatRoutes } from "./project-chat-routes.js";
import { fencePrivateMemoryRuns, revokeProjectSharedChatCredentials } from "./project-membership-transition.js";
import type { ChatOutboxEvent } from "../chat/records.js";
import type { SharedChatExecutionCapability } from "./chat-scope.js";
import { jsonb } from "./repository-shared.js";

const BindingIdSchema = z.uuid();
const ScopeIdSchema = z.uuid();
const ActorIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
const RuntimeIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/);
const ResourceKindSchema = z.enum(["file", "chat", "app", "layout", "terminal"]);
const ResourceIdSchema = z.string().min(1).max(4_096).regex(/^[^\0\r\n]+$/);
const IncarnationSchema = z.string().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/);
const BlockerSchema = z.string().min(1).max(80).regex(/^[a-z][a-z0-9_]{0,79}$/);

type BindingRow = Selectable<CollaborationResourceBindingsTable>;
type CollaborationTransaction = Transaction<OwnerCollaborationDatabase>;

export interface ProjectResourceBinding {
  id: string;
  projectScopeId: string;
  membershipScopeId: string;
  resourceScopeId?: string;
  kind: "file" | "chat" | "app" | "layout" | "terminal";
  resourceId: string;
  authorityRuntimeId: string;
  authorityGeneration: number;
  revision: number;
  readiness: "ready" | "blocked";
  blocker?: string;
  incarnation?: string;
  createdAt: string;
  updatedAt: string;
}

export class ProjectInheritanceError extends Error {
  constructor(public readonly code:
    | "not_found"
    | "conflict"
    | "invalid_resource"
    | "resource_blocked"
    | "unavailable") {
    super("Project resource inheritance is unavailable");
    this.name = "ProjectInheritanceError";
  }
}

function timestamp(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

function rowToBinding(row: BindingRow): ProjectResourceBinding {
  return {
    id: row.id,
    projectScopeId: row.project_scope_id,
    membershipScopeId: row.project_scope_id,
    ...(row.resource_scope_id ? { resourceScopeId: row.resource_scope_id } : {}),
    kind: row.resource_kind,
    resourceId: row.resource_id,
    authorityRuntimeId: row.authority_runtime_id,
    authorityGeneration: Number(row.authority_generation),
    revision: Number(row.revision),
    readiness: row.readiness,
    ...(row.blocker ? { blocker: row.blocker } : {}),
    ...(row.incarnation ? { incarnation: row.incarnation } : {}),
    createdAt: timestamp(row.created_at),
    updatedAt: timestamp(row.updated_at),
  };
}

function sameBinding(row: BindingRow, input: {
  projectScopeId: string;
  kind: ProjectResourceBinding["kind"];
  resourceId: string;
  authorityRuntimeId: string;
  authorityGeneration: number;
  revision: number;
  readiness: "ready" | "blocked";
  blocker?: string;
  incarnation?: string;
}): boolean {
  return row.project_scope_id === input.projectScopeId
    && row.resource_kind === input.kind
    && row.resource_id === input.resourceId
    && row.authority_runtime_id === input.authorityRuntimeId
    && Number(row.authority_generation) === input.authorityGeneration
    && Number(row.revision) === input.revision
    && row.readiness === input.readiness
    && (row.blocker ?? undefined) === input.blocker
    && (row.incarnation ?? undefined) === input.incarnation;
}

async function inheritedResourceScope(
  trx: CollaborationTransaction,
  input: {
    projectScopeId: string;
    ownerType: "personal" | "organization";
    ownerId: string;
    kind: "chat" | "terminal";
    resourceId: string;
    authorityRuntimeId: string;
    authorityGeneration: number;
    revision: number;
    lifecycle: "preparing" | "shared";
    executionCapability?: SharedChatExecutionCapability | null;
    now: Date;
    createScopeId: () => string;
  },
): Promise<string> {
  // A parent project without an organization context (a pre-organization
  // record) must never stage inherited resources; its children would inherit
  // no organization and could never be authorized (S20 / T101).
  const parent = await trx.selectFrom("collaboration_scopes").select("organization_id")
    .where("id", "=", input.projectScopeId)
    .where("kind", "=", "project")
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!parent?.organization_id) throw new ProjectInheritanceError("conflict");
  const existing = await trx.selectFrom("collaboration_scopes").selectAll()
    .where("owner_type", "=", input.ownerType)
    .where("owner_id", "=", input.ownerId)
    .where("kind", "=", input.kind)
    .where("resource_id", "=", input.resourceId)
    .where("deleted_at", "is", null)
    .where("lifecycle", "!=", "deleted")
    .executeTakeFirst();
  if (existing) {
    if (existing.membership_mode === "direct") {
      if (input.lifecycle !== "preparing" || existing.parent_scope_id !== null
        || (existing.lifecycle !== "private" && existing.lifecycle !== "shared")) {
        throw new ProjectInheritanceError("conflict");
      }
      // Publication reconciles this direct scope and its grants atomically.
      // Reserving the stable scope here must not widen or end membership early.
      return existing.id;
    }
    if (existing.parent_scope_id !== input.projectScopeId) {
      throw new ProjectInheritanceError("conflict");
    }
    if (input.lifecycle === "preparing" && existing.lifecycle === "private") {
      const member = await trx.selectFrom("collaboration_members").select("actor_id")
        .where("scope_id", "=", existing.id).limit(1).executeTakeFirst();
      if (member) throw new ProjectInheritanceError("conflict");
      const rebound = await trx.updateTable("collaboration_scopes").set({
        lifecycle: "preparing",
        authority_runtime_id: input.authorityRuntimeId,
        authority_generation: input.authorityGeneration,
        ...(input.kind === "chat" ? {
          execution_generation: input.executionCapability?.executionGeneration ?? null,
          execution_eligibility: input.executionCapability
            ? jsonb(input.executionCapability.eligibility)
            : null,
        } : {}),
        updated_at: input.now,
      }).where("id", "=", existing.id)
        .where("parent_scope_id", "=", input.projectScopeId)
        .where("membership_mode", "=", "inherited")
        .where("lifecycle", "=", "private")
        .where("revision", "=", Number(existing.revision))
        .where("auth_epoch", "=", Number(existing.auth_epoch))
        .returning("id").executeTakeFirst();
      if (!rebound) throw new ProjectInheritanceError("conflict");
      return rebound.id;
    }
    if (existing.authority_runtime_id !== input.authorityRuntimeId
      || Number(existing.authority_generation) !== input.authorityGeneration
      || existing.lifecycle !== input.lifecycle) throw new ProjectInheritanceError("conflict");
    return existing.id;
  }

  const proposedId = ScopeIdSchema.parse(input.createScopeId());
  await trx.insertInto("collaboration_scopes").values({
    id: proposedId,
    owner_type: input.ownerType,
    owner_id: input.ownerId,
    // The deriving organization is always the parent project's (S20 / T101).
    organization_id: sql<string | null>`(
      SELECT organization_id FROM collaboration_scopes WHERE id = ${input.projectScopeId}
    )`,
    kind: input.kind,
    resource_id: input.resourceId,
    parent_scope_id: input.projectScopeId,
    membership_mode: "inherited",
    lifecycle: input.lifecycle,
    revision: input.revision,
    auth_epoch: 0,
    authority_runtime_id: input.authorityRuntimeId,
    authority_generation: input.authorityGeneration,
    execution_generation: input.kind === "chat"
      ? input.executionCapability?.executionGeneration ?? null
      : null,
    execution_eligibility: input.kind === "chat" && input.executionCapability
      ? jsonb(input.executionCapability.eligibility)
      : null,
    created_at: input.now,
    updated_at: input.now,
    deleted_at: null,
  }).onConflict((conflict) => conflict.doNothing()).execute();
  const winner = await trx.selectFrom("collaboration_scopes").selectAll()
    .where("owner_type", "=", input.ownerType)
    .where("owner_id", "=", input.ownerId)
    .where("kind", "=", input.kind)
    .where("resource_id", "=", input.resourceId)
    .where("deleted_at", "is", null)
    .where("lifecycle", "!=", "deleted")
    .executeTakeFirst();
  if (!winner || winner.membership_mode !== "inherited" || winner.parent_scope_id !== input.projectScopeId
    || winner.authority_runtime_id !== input.authorityRuntimeId
    || Number(winner.authority_generation) !== input.authorityGeneration) {
    throw new ProjectInheritanceError("conflict");
  }
  return winner.id;
}

export function createProjectInheritanceResolver(options: {
  db: Kysely<OwnerCollaborationDatabase>;
  now?: () => Date;
  createBindingId?: () => string;
  createScopeId?: () => string;
  onChatShared?: (ownerId: string, event: ChatOutboxEvent) => void;
}) {
  const now = options.now ?? (() => new Date());
  const createBindingId = options.createBindingId ?? randomUUID;
  const createScopeId = options.createScopeId ?? randomUUID;

  type BindingInput = {
    projectScopeId: string;
    ownerId: string;
    kind: ProjectResourceBinding["kind"];
    resourceId: string;
    authorityRuntimeId: string;
    authorityGeneration: number;
    revision: number;
    readiness: "ready" | "blocked";
    blocker?: string;
    incarnation?: string;
    executionCapability?: SharedChatExecutionCapability | null;
  };

  function parseBindingInput(raw: BindingInput) {
    const { executionCapability, ...resource } = raw;
    const parsed = z.object({
      projectScopeId: ScopeIdSchema,
      ownerId: ActorIdSchema,
      kind: ResourceKindSchema,
      resourceId: ResourceIdSchema,
      authorityRuntimeId: RuntimeIdSchema,
      authorityGeneration: z.number().int().positive(),
      revision: z.number().int().nonnegative(),
      readiness: z.enum(["ready", "blocked"]),
      blocker: BlockerSchema.optional(),
      incarnation: IncarnationSchema.optional(),
    }).strict().safeParse(resource);
    if (!parsed.success
      || (parsed.data.kind === "terminal" && !parsed.data.incarnation)
      || (parsed.data.kind === "file" && !safeRelativeFilePath(parsed.data.resourceId))
      || (parsed.data.kind !== "file" && parsed.data.resourceId.length > 256)
      || (parsed.data.readiness === "ready" && parsed.data.blocker)
      || (parsed.data.readiness === "blocked" && !parsed.data.blocker)) {
      throw new ProjectInheritanceError("invalid_resource");
    }
    return { ...parsed.data, executionCapability };
  }

  /** Same-transaction variant used when the resource itself is being created or moved. */
  async function bindOwnedResourceInTransaction(
    trx: CollaborationTransaction,
    raw: BindingInput,
  ): Promise<{ binding: ProjectResourceBinding; chatEvent: ChatOutboxEvent | null }> {
    const input = parseBindingInput(raw);
    if (input.kind === "chat") await boundedProvenanceTransaction<OwnerCollaborationDatabase, void>(trx, lockGoogleContexts<OwnerCollaborationDatabase>);
    let chatEvent: ChatOutboxEvent | null = null;
    const project = await trx.selectFrom("collaboration_scopes").selectAll()
      .where("id", "=", input.projectScopeId).forUpdate().executeTakeFirst();
    if (!project || project.kind !== "project" || project.owner_id !== input.ownerId
      || project.membership_mode !== "direct"
      || (project.lifecycle !== "preparing" && project.lifecycle !== "shared")) {
      throw new ProjectInheritanceError("not_found");
    }
    if (project.lifecycle === "shared"
      && (project.authority_runtime_id !== input.authorityRuntimeId
        || Number(project.authority_generation) !== input.authorityGeneration)) {
      throw new ProjectInheritanceError("conflict");
    }
    if (input.kind === "chat") {
      await trx.selectFrom("chats").select("id").where("id", "=", input.resourceId).forUpdate().executeTakeFirst();
      if (await hasGoogleContextMarker(trx, input.ownerId, input.resourceId) || await hasAudienceRestrictedChatMaterial(trx, input.resourceId)) {
        throw new ProjectInheritanceError("resource_blocked");
      }
    }
    const existing = await trx.selectFrom("collaboration_resource_bindings").selectAll()
      .where("project_scope_id", "=", input.projectScopeId)
      .where("resource_kind", "=", input.kind)
      .where("resource_id", "=", input.resourceId)
      .executeTakeFirst();
    if (existing) {
      if (sameBinding(existing, input)) {
        // An idempotent bind can encounter a Chat published before reveal
        // revocation was introduced. Heal only lingering revealed rows;
        // ordinary replays remain a no-op for Chat revision and outbox.
        if (project.lifecycle === "shared" && project.owner_type === "personal" && input.kind === "chat") {
          const lingeringReveal = await trx.selectFrom("chat_credentials").select("id")
            .where("chat_id", "=", input.resourceId).where("revealed", "=", true)
            .limit(1).executeTakeFirst();
          if (lingeringReveal) {
            chatEvent = await revokeProjectSharedChatCredentials(trx, {
              chatId: input.resourceId, ownerType: project.owner_type,
              ownerId: input.ownerId, now: now(),
            });
          }
        }
        return { binding: rowToBinding(existing), chatEvent };
      }
      const canReconcileStaging = project.lifecycle === "preparing"
        && existing.authority_runtime_id === input.authorityRuntimeId
        && Number(existing.authority_generation) === input.authorityGeneration
        && Number(existing.revision) <= input.revision
        && (existing.incarnation ?? undefined) === input.incarnation;
      if (!canReconcileStaging) throw new ProjectInheritanceError("conflict");
      const updated = await trx.updateTable("collaboration_resource_bindings").set({
        revision: input.revision,
        readiness: input.readiness,
        blocker: input.blocker ?? null,
        updated_at: now(),
      }).where("id", "=", existing.id)
        .where("revision", "=", Number(existing.revision))
        .returningAll().executeTakeFirst();
      if (!updated || !sameBinding(updated, input)) throw new ProjectInheritanceError("conflict");
      return { binding: rowToBinding(updated), chatEvent };
    }
    const resourceScopeId = input.kind === "chat" || input.kind === "terminal"
      ? await inheritedResourceScope(trx, {
          ...input,
          ownerType: project.owner_type,
          kind: input.kind,
          lifecycle: project.lifecycle,
          now: now(),
          createScopeId,
        })
      : null;
    const bindingId = BindingIdSchema.parse(createBindingId());
    const createdAt = now();
    await trx.insertInto("collaboration_resource_bindings").values({
      id: bindingId,
      project_scope_id: project.id,
      resource_scope_id: resourceScopeId,
      resource_kind: input.kind,
      resource_id: input.resourceId,
      authority_runtime_id: input.authorityRuntimeId,
      authority_generation: input.authorityGeneration,
      revision: input.revision,
      readiness: input.readiness,
      blocker: input.blocker ?? null,
      incarnation: input.incarnation ?? null,
      created_at: createdAt,
      updated_at: createdAt,
    }).onConflict((conflict) => conflict.doNothing()).execute();
    const winner = await trx.selectFrom("collaboration_resource_bindings").selectAll()
      .where("project_scope_id", "=", project.id)
      .where("resource_kind", "=", input.kind)
      .where("resource_id", "=", input.resourceId)
      .executeTakeFirst();
    if (!winner || !sameBinding(winner, input)
      || (resourceScopeId !== null && winner.resource_scope_id !== resourceScopeId)) {
      throw new ProjectInheritanceError("conflict");
    }
    if (project.lifecycle === "shared" && project.owner_type === "personal" && input.kind === "chat") {
      chatEvent = await revokeProjectSharedChatCredentials(trx, {
        chatId: input.resourceId, ownerType: project.owner_type,
        ownerId: input.ownerId, now: createdAt,
      });
    }
    // A Chat added to a project that is already shared is opened through its own route.
    if (project.lifecycle === "shared" && input.kind === "chat") {
      await fencePrivateMemoryRuns(trx, { chatId: input.resourceId, ownerType: project.owner_type, ownerId: input.ownerId });
      await publishProjectChatRoutes(trx, { projectScopeId: project.id, now: createdAt });
    }
    return { binding: rowToBinding(winner), chatEvent };
  }

  async function bindOwnedResource(raw: BindingInput): Promise<ProjectResourceBinding> {
    const input = parseBindingInput(raw);
    try {
      const result = await options.db.transaction().execute((trx) => bindOwnedResourceInTransaction(trx, input));
      if (result.chatEvent) {
        try { options.onChatShared?.(input.ownerId, result.chatEvent); }
        catch (error: unknown) {
          console.warn("[collaboration-project] Chat invalidation delivery failed", error instanceof Error ? error.name : "UnknownError");
        }
      }
      return result.binding;
    } catch (error: unknown) {
      if (error instanceof ProjectInheritanceError) throw error;
      console.warn("[collaboration-project] inherited resource binding failed", error instanceof Error ? error.name : "UnknownError");
      throw new ProjectInheritanceError("unavailable");
    }
  }

  async function resolve(raw: {
    projectScopeId: string;
    ownerId: string;
    kind: ProjectResourceBinding["kind"];
    resourceId: string;
  }): Promise<ProjectResourceBinding | null> {
    const input = z.object({
      projectScopeId: ScopeIdSchema,
      ownerId: ActorIdSchema,
      kind: ResourceKindSchema,
      resourceId: ResourceIdSchema,
    }).strict().parse(raw);
    const row = await options.db.selectFrom("collaboration_resource_bindings as binding")
      .innerJoin("collaboration_scopes as project", "project.id", "binding.project_scope_id")
      .selectAll("binding")
      .where("project.owner_id", "=", input.ownerId)
      .where("project.id", "=", input.projectScopeId)
      .where("project.kind", "=", "project")
      .where("project.deleted_at", "is", null)
      .where("project.lifecycle", "=", "shared")
      .where("binding.resource_kind", "=", input.kind)
      .where("binding.resource_id", "=", input.resourceId)
      .executeTakeFirst();
    return row ? rowToBinding(row) : null;
  }

  async function assertReadyForActivation(projectScopeId: string): Promise<void> {
    const scopeId = ScopeIdSchema.parse(projectScopeId);
    await options.db.transaction().execute(async (trx) => {
      const project = await trx.selectFrom("collaboration_scopes").select(["id", "kind", "lifecycle"])
        .where("id", "=", scopeId).forUpdate().executeTakeFirst();
      if (!project || project.kind !== "project"
        || (project.lifecycle !== "preparing" && project.lifecycle !== "recovering")) {
        throw new ProjectInheritanceError("not_found");
      }
      const blocked = await trx.selectFrom("collaboration_resource_bindings")
        .select("id").where("project_scope_id", "=", scopeId)
        .where("readiness", "=", "blocked").limit(1).executeTakeFirst();
      if (blocked) throw new ProjectInheritanceError("resource_blocked");
    });
  }

  return { bindOwnedResource, bindOwnedResourceInTransaction, resolve, assertReadyForActivation };
}

function safeRelativeFilePath(value: string): boolean {
  if (Buffer.byteLength(value, "utf8") > 4_096 || value.startsWith("/") || value.includes("\\")) return false;
  const segments = value.split("/");
  return segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}
