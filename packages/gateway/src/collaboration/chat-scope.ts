import { boundedProvenanceTransaction } from "../google-data/provenance/transaction.js";
import { hasGoogleContextMarker, lockGoogleContexts } from "../google-data/runtime/contexts-schema.js";
import { isRoutineDirectChatId } from "../bots/routine-direct-chat-identity.js";
import { hasCompanyDriveMaterial } from "../chat/drive-sharing-guard.js";
import { invalidatePrivateMemorySessions } from "../memory/chat-sharing.js";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod/v4";
import { sql, type Kysely, type Transaction } from "kysely";
import { toOutbox, type ChatOwner, type ChatOutboxEvent } from "../chat/records.js";
import { CanonicalChatOrchestrationError, canonicalChatSafeError } from "../chat/orchestration-errors.js";
import { hasPendingStopDrain } from "./chat-scope-stop.js";
import type { OwnerCollaborationDatabase } from "./database.js";
import type { CollaborationScopeRecord } from "./repository.js";
import { parseCollaborationAiEligibility } from "./chat-execution-adapter.js";

const ACTIVE_RUN_STATES = ["accepted", "running", "waiting_for_approval", "waiting_for_input"] as const;
const PREFLIGHT_LIFETIME_MS = 60_000;
const OPERATION_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;

const PreflightPayloadSchema = z.object({
  version: z.literal(1),
  ownerId: z.string().min(1).max(128),
  organizationId: z.string().min(5).max(128),
  chatId: z.string().min(1).max(160),
  chatRevision: z.number().int().min(0),
  expiresAt: z.iso.datetime(),
}).strict();

export type CollaborationChatScopeErrorCode =
  | "not_found"
  | "active_work"
  | "conflict"
  | "invalid_confirmation"
  | "shared_execution_disabled"
  /** The Chat belongs to a project or its scope is inherited: use the project's access (spec 2789 §19 TS-03). */
  | "project_access";

export interface SharedChatExecutionCapability {
  executionGeneration: number;
  eligibility: ReturnType<typeof parseCollaborationAiEligibility>;
}

export class CollaborationChatScopeError extends Error {
  constructor(
    public readonly code: CollaborationChatScopeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "CollaborationChatScopeError";
  }
}

export class CollaborationChatScopeService {
  private readonly now: () => Date;
  private readonly createScopeId: () => string;
  private executionCapability: SharedChatExecutionCapability | null = null;
  private capabilityTransition: Promise<void> = Promise.resolve();

  constructor(
    public readonly db: Kysely<OwnerCollaborationDatabase>,
    private readonly options: {
      runtimeId: string;
      preflightSecret: string;
      now?: () => Date;
      createScopeId?: () => string;
      onChatShared?: (ownerId: string, event: ChatOutboxEvent) => void;
    },
  ) {
    if (Buffer.byteLength(options.preflightSecret) < 32) {
      throw new Error("Collaboration preflight secret is unavailable");
    }
    this.now = options.now ?? (() => new Date());
    this.createScopeId = options.createScopeId ?? randomUUID;
  }

  async preflight(input: { ownerId: string; organizationId: string; chatId: string }): Promise<{
    eligible: boolean;
    reason?: "active_work" | "unsupported" | "project_access";
    chatRevision: number;
    confirmationToken?: string;
    existingScopeId?: string;
    existingLifecycle?: CollaborationScopeRecord["lifecycle"];
  }> {
    if (isRoutineDirectChatId(input.chatId)) throw new CollaborationChatScopeError("not_found", "Chat not found");
    const chat = await this.db.selectFrom("chats")
      .select(["revision", "collaboration", "project_id"])
      .where("id", "=", input.chatId)
      .where("owner_type", "=", "personal")
      .where("owner_id", "=", input.ownerId)
      .where("lifecycle", "=", "active")
      .executeTakeFirst();
    if (!chat) throw new CollaborationChatScopeError("not_found", "Chat not found");
    const chatRevision = Number(chat.revision);
    const existing = await this.db.selectFrom("collaboration_scopes")
      .select(["id", "organization_id", "lifecycle", "membership_mode", "parent_scope_id"])
      .where("owner_type", "=", "personal")
      .where("owner_id", "=", input.ownerId)
      .where("kind", "=", "chat")
      .where("resource_id", "=", input.chatId)
      .where("deleted_at", "is", null)
      .where("lifecycle", "!=", "deleted")
      .executeTakeFirst();
    // Only a direct scope is reported: a legacy one keeps its compatibility management path (TS-03).
    const existingScope = existing && isDirectScope(existing) && existing.organization_id === input.organizationId
      ? { existingScopeId: existing.id, existingLifecycle: existing.lifecycle }
      : {};
    // A project Chat, or one already bound to a project's inherited scope, is managed through project access.
    if (chat.project_id !== null || (existing && !isDirectScope(existing))) {
      return { eligible: false, reason: "project_access", chatRevision, ...existingScope };
    }
    if (await hasGoogleContextMarker(this.db, input.ownerId, input.chatId) || await hasCompanyDriveMaterial(this.db, input.chatId)) {
      return { eligible: false, reason: "unsupported", chatRevision, ...existingScope };
    }
    // A stopped share whose old shared work is still draining is not shared again until it is fenced.
    if (await hasActiveWork(this.db, input.chatId)
      || await hasPendingStopDrain(this.db, { type: "personal", ownerId: input.ownerId }, input.chatId)) {
      return { eligible: false, reason: "active_work", chatRevision, ...existingScope };
    }
    const payload = PreflightPayloadSchema.parse({
      version: 1,
      ownerId: input.ownerId,
      organizationId: input.organizationId,
      chatId: input.chatId,
      chatRevision,
      expiresAt: new Date(this.now().getTime() + PREFLIGHT_LIFETIME_MS).toISOString(),
    });
    return {
      eligible: true,
      chatRevision,
      confirmationToken: signPreflight(payload, this.options.preflightSecret),
      ...existingScope,
    };
  }

  async shareChat(input: {
    ownerId: string;
    organizationId: string;
    chatId: string;
    clientRequestId: string;
    payloadHash: string;
    expectedChatRevision: number;
    confirmationToken: string;
  }): Promise<CollaborationScopeRecord> {
    if (isRoutineDirectChatId(input.chatId)) throw new CollaborationChatScopeError("not_found", "Chat not found");
    const now = this.now().toISOString();
    let committedChatEvent: ChatOutboxEvent | undefined;
    const result = await this.withCapabilityTransition(() => boundedProvenanceTransaction(this.db, async (trx) => {
      await lockGoogleContexts(trx);
      // Home lock order: an existing scope row before the Chat row, as Stop sharing, archive and the
      // collaboration commands take them, so a re-share cannot deadlock against a concurrent stop.
      await trx.selectFrom("collaboration_scopes").select("id")
        .where("owner_type", "=", "personal")
        .where("owner_id", "=", input.ownerId)
        .where("kind", "=", "chat")
        .where("resource_id", "=", input.chatId)
        .where("deleted_at", "is", null)
        .where("lifecycle", "!=", "deleted")
        .forUpdate()
        .execute();
      const chat = await trx.selectFrom("chats")
        .selectAll()
        .where("id", "=", input.chatId)
        .where("owner_type", "=", "personal")
        .where("owner_id", "=", input.ownerId)
        .where("lifecycle", "=", "active")
        .forUpdate()
        .executeTakeFirst();
      if (!chat) throw new CollaborationChatScopeError("not_found", "Chat not found");
      // Under the Chat row lock: a project Chat is never shared standalone, not even as a replay (TS-03).
      if (chat.project_id !== null) throw projectAccess();
      if (await hasGoogleContextMarker(trx, input.ownerId, input.chatId) || await hasCompanyDriveMaterial(trx, input.chatId)) {
        throw new CollaborationChatScopeError("conflict", "Chat audience policy is unavailable");
      }
      const existingBinding = parseBinding(chat.collaboration);
      if (existingBinding) {
        const existing = await selectScope(trx, existingBinding.scopeId);
        // A bound scope reparented into a project is inherited now: never replay it as a standalone share.
        if (existing && !isDirectScope(existing)) throw projectAccess();
        if (existing && existing.kind === "chat" && existing.resource_id === input.chatId
          && existing.lifecycle === "shared") {
          if (existing.organization_id !== input.organizationId) {
            // The Chat is already shared inside another organization; never reuse that scope.
            throw new CollaborationChatScopeError("conflict", "Chat is shared in another organization");
          }
          const replay = await trx.selectFrom("collaboration_operations")
            .select(["payload_hash", "status"])
            .where("scope_id", "=", existing.id)
            .where("actor_id", "=", input.ownerId)
            .where("client_request_id", "=", input.clientRequestId)
            .where("operation_kind", "=", "scope.create")
            .executeTakeFirst();
          if (replay && (replay.payload_hash !== input.payloadHash || replay.status !== "completed")) {
            throw new CollaborationChatScopeError("conflict", "Scope creation request changed");
          }
          if (!replay) {
            await writeCreateOperation(trx, existing, input, now);
          }
          return scopeRecord(existing);
        }
        throw new CollaborationChatScopeError("conflict", "Chat collaboration binding is invalid");
      }
      this.verifyConfirmation(input);
      if (Number(chat.revision) !== input.expectedChatRevision) {
        throw new CollaborationChatScopeError("conflict", "Chat revision changed");
      }
      if (await hasActiveWork(trx, input.chatId)
        || await hasPendingStopDrain(trx, { type: "personal", ownerId: input.ownerId }, input.chatId)) {
        throw new CollaborationChatScopeError("active_work", "Private Chat activity must settle first");
      }
      // No run of the shared Chat may resume a native session that holds the owner's private memory.
      await invalidatePrivateMemorySessions(trx as unknown as Transaction<unknown>, input.chatId);

      const scopeId = this.createScopeId();
      await trx.insertInto("collaboration_scopes").values({
        id: scopeId,
        owner_type: "personal",
        owner_id: input.ownerId,
        organization_id: input.organizationId,
        kind: "chat",
        resource_id: input.chatId,
        parent_scope_id: null,
        membership_mode: "direct",
        lifecycle: "private",
        revision: 0,
        auth_epoch: 0,
        authority_runtime_id: this.options.runtimeId,
        authority_generation: 1,
        execution_generation: null,
        execution_eligibility: null,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      }).onConflict((conflict) => conflict
        .columns(["owner_type", "owner_id", "kind", "resource_id"])
        .where("deleted_at", "is", null)
        .where("lifecycle", "!=", "deleted")
        .doNothing()).execute();
      const scope = await trx.selectFrom("collaboration_scopes")
        .selectAll()
        .where("owner_type", "=", "personal")
        .where("owner_id", "=", input.ownerId)
        .where("kind", "=", "chat")
        .where("resource_id", "=", input.chatId)
        .where("deleted_at", "is", null)
        .where("lifecycle", "!=", "deleted")
        .forUpdate()
        .executeTakeFirstOrThrow();
      // The conflict winner may be a project's inherited scope; only a direct scope is this standalone share.
      if (!isDirectScope(scope)) throw projectAccess();
      if (scope.organization_id !== input.organizationId) {
        throw new CollaborationChatScopeError("conflict", "Chat is shared in another organization");
      }
      if (scope.lifecycle === "shared") return scopeRecord(scope);
      if (scope.lifecycle !== "private") {
        throw new CollaborationChatScopeError("conflict", "Chat scope state changed");
      }
      // A first share activates the new scope at generation 1. A stopped share (private, revision > 0)
      // comes back with a fresh authority generation: sessions, streams and tickets of every earlier
      // generation stay dead, and its old grants stay revoked; access comes only from new grants.
      const reactivating = Number(scope.revision) > 0;
      const nextRevision = Number(scope.revision) + 1;
      const nextAuthEpoch = Number(scope.auth_epoch) + 1;
      const nextGeneration = Number(scope.authority_generation) + (reactivating ? 1 : 0);

      await trx.insertInto("collaboration_members").values({
        scope_id: scope.id,
        actor_id: input.ownerId,
        role: "owner",
        status: "accepted",
        organization_id: input.organizationId,
        invitation_id: null,
        invited_by: input.ownerId,
        accepted_at: now,
        expires_at: null,
        revision: 1,
        joined_at: now,
        updated_at: now,
      }).onConflict((conflict) => conflict.columns(["scope_id", "actor_id"]).doNothing()).execute();
      await trx.insertInto("chat_members").values({
        chat_id: input.chatId,
        principal_type: "user",
        principal_id: input.ownerId,
        role: "owner",
        created_at: now,
      }).onConflict((conflict) => conflict.columns(["chat_id", "principal_type", "principal_id"]).doNothing()).execute();

      const updatedChat = await trx.updateTable("chats").set({
        collaboration: jsonb({
          scopeId: scope.id,
          mode: "discussion_only",
          executionFenced: true,
          authorityGeneration: nextGeneration,
        }),
        revision: input.expectedChatRevision + 1,
        updated_at: now,
      }).where("id", "=", input.chatId)
        .where("revision", "=", input.expectedChatRevision)
        .where("collaboration", "is", null)
        .returning("id")
        .executeTakeFirst();
      if (!updatedChat) throw new CollaborationChatScopeError("conflict", "Chat revision changed");
      // The Chat row lock serializes this revocation with owner credential reads.
      // Public snapshot links do not perform this transition and retain private state.
      await trx.updateTable("chat_credentials").set({ revealed: false })
        .where("chat_id", "=", input.chatId).where("revealed", "=", true).execute();
      const chatOutboxRow = await trx.insertInto("chat_outbox").values({
        owner_type: "personal", owner_id: input.ownerId, chat_id: input.chatId,
        revision: input.expectedChatRevision + 1, event_type: "chat.updated",
        payload: jsonb({}), created_at: now,
      }).returningAll().executeTakeFirstOrThrow();
      committedChatEvent = toOutbox(chatOutboxRow);
      const activated = await trx.updateTable("collaboration_scopes").set({
        lifecycle: "shared",
        revision: nextRevision,
        auth_epoch: nextAuthEpoch,
        authority_generation: nextGeneration,
        execution_generation: this.executionCapability?.executionGeneration ?? null,
        execution_eligibility: this.executionCapability
          ? jsonb(this.executionCapability.eligibility)
          : null,
        updated_at: now,
      }).where("id", "=", scope.id)
        .where("lifecycle", "=", "private")
        .where("revision", "=", Number(scope.revision))
        .returningAll()
        .executeTakeFirst();
      if (!activated) throw new CollaborationChatScopeError("conflict", "Chat scope state changed");
      const latestEvent = await trx.selectFrom("collaboration_events")
        .select(({ fn }) => fn.max("scope_seq").as("sequence"))
        .where("scope_id", "=", scope.id)
        .executeTakeFirst();
      const eventId = randomUUID();
      await trx.insertInto("collaboration_events").values({
        scope_id: scope.id,
        scope_seq: Number(latestEvent?.sequence ?? 0) + 1,
        event_id: eventId,
        resource_kind: "chat",
        resource_id: input.chatId,
        revision: nextRevision,
        authority_generation: nextGeneration,
        event_type: "scope.shared",
        payload: jsonb({}),
        created_at: now,
      }).execute();
      await trx.insertInto("collaboration_audit").values({
        scope_id: scope.id,
        actor_id: input.ownerId,
        action: "scope.shared",
        outcome: "completed",
        revision: nextRevision,
        reason_code: reactivating ? "reshared" : null,
        created_at: now,
      }).execute();
      await trx.insertInto("collaboration_directory_outbox").values({
        event_id: eventId,
        scope_id: scope.id,
        recipient_actor_ids: jsonb([{ actorId: input.ownerId }]),
        authority_runtime_id: this.options.runtimeId,
        authority_generation: nextGeneration,
        resource_kind: "chat",
        discovery_state: "accepted",
        retry_after: now,
        delivered_at: null,
        created_at: now,
      }).execute();
      await writeCreateOperation(trx, activated, input, now);
      return scopeRecord(activated);
    }));
    if (committedChatEvent) {
      try { this.options.onChatShared?.(input.ownerId, committedChatEvent); }
      catch (error: unknown) {
        console.warn("[collaboration/chat-scope] Chat notification failed", error instanceof Error ? error.name : "UnknownError");
      }
    }
    return result;
  }

  async assertPersonalExecutionAllowed(owner: ChatOwner, chatId: string): Promise<void> {
    await assertDiscussionOnlyChatExecutionAllowed(this.db, owner, chatId);
  }

  async reconcileExecutionEligibility(input: {
    executionGeneration: number | null;
    eligibility: unknown | null;
  }): Promise<{ updated: number }> {
    const capability = input.executionGeneration === null && input.eligibility === null
      ? null
      : {
          executionGeneration: z.number().int().min(1).parse(input.executionGeneration),
          eligibility: parseCollaborationAiEligibility(input.eligibility),
        };
    return this.withCapabilityTransition(async () => {
      this.executionCapability = null;
      const result = await this.reconcileExecutionEligibilityUnlocked(capability);
      if (capability !== null) this.executionCapability = capability;
      return result;
    });
  }

  matchesCurrentExecutionCapability(scope: Pick<
    CollaborationScopeRecord,
    "executionGeneration" | "executionEligibility"
  >): boolean {
    return this.executionCapability !== null
      && scope.executionGeneration === this.executionCapability.executionGeneration
      && eligibilityMatches(scope.executionEligibility, this.executionCapability.eligibility);
  }

  /** Enter this gate before taking scope/Chat locks so new shared scopes cannot miss a capability transition. */
  async withCurrentExecutionCapability<T>(
    operation: (capability: SharedChatExecutionCapability | null) => Promise<T>,
  ): Promise<T> {
    return this.withCapabilityTransition(() => operation(this.executionCapability));
  }

  private async reconcileExecutionEligibilityUnlocked(
    capability: SharedChatExecutionCapability | null,
  ): Promise<{ updated: number }> {
    const candidates = await this.db.selectFrom("collaboration_scopes")
      .select("id")
      .where("authority_runtime_id", "=", this.options.runtimeId)
      .where("kind", "=", "chat")
      .where("lifecycle", "=", "shared")
      .where("deleted_at", "is", null)
      .execute();
    let updated = 0;
    for (const candidate of candidates) {
      const changed = await this.db.transaction().execute(async (trx) => {
        const scope = await trx.selectFrom("collaboration_scopes").selectAll()
          .where("id", "=", candidate.id)
          .where("kind", "=", "chat")
          .where("lifecycle", "=", "shared")
          .where("deleted_at", "is", null)
          .forUpdate().executeTakeFirst();
        if (!scope) return false;
        const nextEligibility = capability?.eligibility ?? null;
        const currentEligibility = scope.execution_eligibility;
        if (Number(scope.execution_generation ?? 0) === Number(capability?.executionGeneration ?? 0)
          && eligibilityMatches(currentEligibility, nextEligibility)) return false;
        const chat = await trx.selectFrom("chats").select(["id", "revision"])
          .where("id", "=", scope.resource_id)
          .where("owner_type", "=", scope.owner_type)
          .where("owner_id", "=", scope.owner_id)
          .where("lifecycle", "=", "active")
          .forUpdate().executeTakeFirst();
        if (!chat) return false;
        const now = this.now().toISOString();
        const scopeRevision = Number(scope.revision) + 1;
        const chatRevision = Number(chat.revision) + 1;
        const changedScope = await trx.updateTable("collaboration_scopes").set({
          execution_generation: capability?.executionGeneration ?? null,
          execution_eligibility: capability ? jsonb(capability.eligibility) : null,
          revision: scopeRevision,
          updated_at: now,
        }).where("id", "=", scope.id)
          .where("revision", "=", Number(scope.revision))
          .returning("id").executeTakeFirst();
        if (!changedScope) throw new CollaborationChatScopeError("conflict", "Scope capability changed");
        const changedChat = await trx.updateTable("chats").set({
          revision: chatRevision,
          updated_at: now,
        }).where("id", "=", chat.id)
          .where("revision", "=", Number(chat.revision))
          .returning("id").executeTakeFirst();
        if (!changedChat) throw new CollaborationChatScopeError("conflict", "Chat changed");
        const latest = await trx.selectFrom("collaboration_events")
          .select(({ fn }) => fn.max<number>("scope_seq").as("scope_seq"))
          .where("scope_id", "=", scope.id).executeTakeFirst();
        await trx.insertInto("collaboration_events").values({
          scope_id: scope.id,
          scope_seq: Number(latest?.scope_seq ?? 0) + 1,
          event_id: randomUUID(),
          resource_kind: "chat",
          resource_id: chat.id,
          revision: chatRevision,
          authority_generation: Number(scope.authority_generation),
          event_type: "scope.execution_eligibility_changed",
          payload: jsonb({ available: capability !== null }),
          created_at: now,
        }).execute();
        return true;
      });
      if (changed) updated += 1;
    }
    return { updated };
  }

  private async withCapabilityTransition<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.capabilityTransition;
    let release: () => void = () => undefined;
    this.capabilityTransition = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  private verifyConfirmation(input: {
    ownerId: string;
    organizationId: string;
    chatId: string;
    expectedChatRevision: number;
    confirmationToken: string;
  }): void {
    const [encoded, signature, extra] = input.confirmationToken.split(".");
    if (!encoded || !signature || extra !== undefined) throw invalidConfirmation();
    const expected = createHmac("sha256", this.options.preflightSecret).update(encoded).digest();
    const received = Buffer.from(signature, "base64url");
    const padded = Buffer.alloc(expected.length);
    received.copy(padded, 0, 0, expected.length);
    if (received.length !== expected.length || !timingSafeEqual(padded, expected)) throw invalidConfirmation();
    let value: unknown;
    try {
      value = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    } catch (error: unknown) {
      if (!(error instanceof SyntaxError)) console.warn("[collaboration] preflight decode failed", error instanceof Error ? error.name : "UnknownError");
      throw invalidConfirmation();
    }
    const payload = PreflightPayloadSchema.safeParse(value);
    if (!payload.success || payload.data.ownerId !== input.ownerId || payload.data.chatId !== input.chatId
      || payload.data.organizationId !== input.organizationId
      || payload.data.chatRevision !== input.expectedChatRevision
      || Date.parse(payload.data.expiresAt) <= this.now().getTime()) throw invalidConfirmation();
  }
}

function eligibilityMatches(current: unknown, next: unknown): boolean {
  if (current === null || next === null) return current === next;
  try {
    const left = parseCollaborationAiEligibility(current);
    const right = parseCollaborationAiEligibility(next);
    return left.profileId === right.profileId
      && left.profileVersion === right.profileVersion
      && left.profileDigest === right.profileDigest
      && JSON.stringify(left.adapters) === JSON.stringify(right.adapters);
  } catch (error: unknown) {
    console.warn("[collaboration] stored execution eligibility is invalid",
      error instanceof Error ? error.name : "UnknownError");
    return false;
  }
}

async function writeCreateOperation(
  trx: Transaction<OwnerCollaborationDatabase>,
  scope: Awaited<ReturnType<typeof selectScope>> & {},
  input: {
    ownerId: string;
    clientRequestId: string;
    payloadHash: string;
    expectedChatRevision: number;
  },
  now: string,
): Promise<void> {
  if (!scope) throw new CollaborationChatScopeError("conflict", "Chat scope is unavailable");
  await trx.insertInto("collaboration_operations").values({
    scope_id: scope.id,
    actor_id: input.ownerId,
    client_request_id: input.clientRequestId,
    operation_kind: "scope.create",
    payload_hash: input.payloadHash,
    status: "completed",
    result_ref: jsonb({ scopeId: scope.id }),
    expected_revision: input.expectedChatRevision,
    accepted_auth_epoch: Number(scope.auth_epoch),
    created_at: now,
    expires_at: new Date(new Date(now).getTime() + OPERATION_RETENTION_MS).toISOString(),
  }).execute();
}

export function createDiscussionOnlyChatExecutionGuard(db: Kysely<OwnerCollaborationDatabase>): {
  assertPersonalExecutionAllowed(owner: ChatOwner, chatId: string): Promise<void>;
} {
  return {
    assertPersonalExecutionAllowed: (owner, chatId) => assertDiscussionOnlyChatExecutionAllowed(db, owner, chatId),
  };
}

async function assertDiscussionOnlyChatExecutionAllowed(
  db: Kysely<OwnerCollaborationDatabase>,
  owner: ChatOwner,
  chatId: string,
): Promise<void> {
  const chat = await db.selectFrom("chats")
    .select("collaboration")
    .where("id", "=", chatId)
    .where("owner_type", "=", owner.type)
    .where("owner_id", "=", owner.ownerId)
    .executeTakeFirst();
  if (!chat) throw new CollaborationChatScopeError("not_found", "Chat not found");
  if (parseBinding(chat.collaboration)) {
    throw new CollaborationChatScopeError(
      "shared_execution_disabled",
      "AI is unavailable while this shared Chat is in discussion-only mode",
    );
  }
  if (await hasPendingStopDrain(db, owner, chatId)) {
    // Spec 2789 §19: sharing stopped and old shared work is still draining. Nothing private starts
    // until it is fenced, so a collaborator's turn never continues under private owner execution;
    // the owner sees a generic, retryable busy state.
    throw new CanonicalChatOrchestrationError(
      canonicalChatSafeError("run_unavailable", "Chat execution is temporarily busy.", true, ["retry"]),
      503,
    );
  }
}

async function hasActiveWork(
  db: Kysely<OwnerCollaborationDatabase> | Transaction<OwnerCollaborationDatabase>,
  chatId: string,
): Promise<boolean> {
  const [run, queued, steer] = await Promise.all([
    db.selectFrom("chat_runs").select("id").where("chat_id", "=", chatId)
      .where("status", "in", [...ACTIVE_RUN_STATES]).limit(1).executeTakeFirst(),
    db.selectFrom("chat_queued_turns as queued")
      .leftJoin("chat_runs as claimed", join => join.onRef("claimed.id", "=", "queued.claimed_run_id")
        .onRef("claimed.chat_id", "=", "queued.chat_id"))
      .select("queued.id").where("queued.chat_id", "=", chatId)
      .where(eb => eb.or([eb("queued.status", "=", "queued"), eb.and([eb("queued.status", "=", "claimed"),
        eb.or([eb("claimed.id", "is", null), eb("claimed.status", "in", [...ACTIVE_RUN_STATES])])])]))
      .limit(1).executeTakeFirst(),
    db.selectFrom("chat_run_steers").select("id").where("chat_id", "=", chatId)
      .where("status", "=", "pending").limit(1).executeTakeFirst(),
  ]);
  return Boolean(run || queued || steer);
}

function signPreflight(payload: z.infer<typeof PreflightPayloadSchema>, secret: string): string {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${encoded}.${createHmac("sha256", secret).update(encoded).digest("base64url")}`;
}

function invalidConfirmation(): CollaborationChatScopeError {
  return new CollaborationChatScopeError("invalid_confirmation", "Share confirmation is invalid");
}

function projectAccess(): CollaborationChatScopeError {
  return new CollaborationChatScopeError("project_access", "Chat access is managed by its project");
}

function isDirectScope(scope: { membership_mode: string; parent_scope_id: string | null }): boolean {
  return scope.membership_mode === "direct" && scope.parent_scope_id === null;
}

function parseBinding(value: unknown): { scopeId: string } | null {
  const parsed = typeof value === "string" ? JSON.parse(value) as unknown : value;
  if (!parsed || typeof parsed !== "object" || !("scopeId" in parsed) || typeof parsed.scopeId !== "string") return null;
  return { scopeId: parsed.scopeId };
}

function jsonb(value: unknown) {
  return sql`${JSON.stringify(value)}::jsonb`;
}

async function selectScope(db: Transaction<OwnerCollaborationDatabase>, scopeId: string) {
  return db.selectFrom("collaboration_scopes").selectAll().where("id", "=", scopeId).executeTakeFirst();
}

function scopeRecord(row: Awaited<ReturnType<typeof selectScope>> & {}): CollaborationScopeRecord {
  if (!row) throw new CollaborationChatScopeError("not_found", "Scope not found");
  return {
    id: row.id,
    ownerId: row.owner_id,
    kind: row.kind,
    resourceId: row.resource_id,
    ...(row.parent_scope_id === null ? {} : { parentScopeId: row.parent_scope_id }),
    membershipMode: row.membership_mode,
    lifecycle: row.lifecycle,
    revision: Number(row.revision),
    authEpoch: Number(row.auth_epoch),
    authorityRuntimeId: row.authority_runtime_id,
    authorityGeneration: Number(row.authority_generation),
    executionGeneration: row.execution_generation === null ? null : Number(row.execution_generation),
    ...(row.organization_id === null || row.organization_id === undefined ? {} : { organizationId: row.organization_id }),
    executionEligibility: row.execution_eligibility,
  };
}
