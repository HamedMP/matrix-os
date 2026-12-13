import { sanitizeClaimedSlackParts } from "../slack/stored-request.js";
import { slackRulePublicationCurrent } from "../slack/rule-publication.js";
import { hasOwnerHttpInput, promotedOwnerHttpInput, type OwnerHttpInputProvenance } from "./owner-http-input.js";
import { assertPrivateChatAdmission, hasNonPrivateChatScope, cancelNonPrivateRoutineQueue } from "./private-routine-authority.js";
import { listQueuedChatCandidates } from "./queued-chat-candidates.js";
import {associateAdmittedDriveChat} from "./drive-project-database.js";
import { releaseTerminalQueuedSteer } from "./queued-steer-cleanup.js";
import {admittedContextReferenceParts} from "./context-reference-parts.js";
import { chatContextRequestHash } from "./agent-context.js";
import { hasPinnedTurnContext, queuedRunContext, validateQueuedAgentDriver } from "./queued-context.js";
import { randomUUID } from "node:crypto";
import {
  ChatRunContextSchema,
  CanonicalChatIdSchema,
  CanonicalChatExecutionRootRefSchema,
  CanonicalChatMessageSchema,
  CanonicalChatModelSelectionSchema,
  CanonicalChatQueuedTurnIdSchema,
  CanonicalChatQueuedTurnSchema,
  CanonicalChatRequestIdSchema,
  CanonicalChatRunSchema,
  CanonicalChatTurnSchema,
  CanonicalOwnerScopeSchema,
  CollaborationActorIdSchema,
  CollaborationIdSchema,
  type CanonicalChatExecutionRootRef,
  type CanonicalChatQueuedTurn,
  type CanonicalChatMessage,
  type CanonicalChatRun,
  type CanonicalChatTurn,
  type CanonicalProviderDriverKind,
  type CanonicalQueueChatTurnRequest,
  type CanonicalUpdateQueuedChatTurnRequest,
} from "@matrix-os/contracts";
import { sql, type Kysely, type Selectable, type Transaction } from "kysely";
import type { CollaborationScopesTable, OwnerCollaborationDatabase } from "../collaboration/database.js";
import { CollaborationAuthorizationError } from "../collaboration/authority.js";
import {
  fenceSharedChatAuthority,
  lockSharedChatMembershipScope,
  type SharedChatAuthorizer,
} from "../collaboration/shared-chat-authority.js";
import {
  authorizedSharedChatBindingMatches,
  directSharedChatBindingMatches,
} from "../collaboration/shared-chat-binding.js";
import { sharedAiEligibilitySupportsDriver } from "../collaboration/shared-ai-eligibility.js";
import type {
  ChatDatabase,
  ChatQueuedTurnsTable,
  ChatRunsTable,
  ChatsTable,
} from "./database.js";
import { ChatBusyError, ChatConflictError, ChatNotFoundError, ChatProviderInstanceLockedError } from "./errors.js";
import {
  asIso,
  jsonb,
  messageAttribution,
  messageSearchText,
  parseJson,
  type ChatOutboxEventType,
  type ChatOwner,
} from "./records.js";

type Executor = Kysely<ChatDatabase> | Transaction<ChatDatabase>;
const MAX_QUEUED_TURNS = 20;
const MAX_SHARED_PENDING_TURNS = 32;
const ACTIVE_RUNS = ["accepted", "running", "waiting_for_approval", "waiting_for_input"] as const;
const SAFE_PROVIDER_ACCESS_SOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const PROVIDER_ROUTE_GENERATION = /^[a-f0-9]{64}$/;

export interface EnqueueQueuedTurnInput extends OwnerHttpInputProvenance {
  requestHash?: string;
  chatId: string;
  baseRevision: number;
  queuedTurnId: string;
  clientRequestId: string;
  parts: CanonicalQueueChatTurnRequest["parts"];
  driverKind: CanonicalProviderDriverKind;
  selection: CanonicalQueueChatTurnRequest["selection"];
  interactionMode: string;
  permissionMode: string;
  executionRoot?: CanonicalChatExecutionRootRef;
  executionRootFingerprint?: string;
  capabilitySnapshot: CanonicalChatRun["capabilitySnapshot"];
  context?: CanonicalChatRun["context"];
  createdAt: string;
}

export interface EnqueuedQueuedTurn {
  queuedTurn: CanonicalChatQueuedTurn;
  queueDepth: number;
  alreadyQueued: boolean;
  alreadyClaimed?: boolean;
}

export interface CancelQueuedTurnInput {
  chatId: string;
  queuedTurnId: string;
  clientRequestId: string;
  baseRevision: number;
  cancelledAt: string;
}

export interface ReorderQueuedTurnsInput {
  chatId: string;
  clientRequestId: string;
  baseRevision: number;
  queuedTurnIds: string[];
  reorderedAt: string;
}

export interface UpdateQueuedTurnInput {
  chatId: string;
  queuedTurnId: string;
  clientRequestId: string;
  baseRevision: number;
  parts: CanonicalUpdateQueuedChatTurnRequest["parts"];
  updatedAt: string;
}

export interface ClaimNextQueuedTurnInput {
  chatId: string;
  collaborationScopeId?: string;
  turnId: string;
  runId: string;
  messageId: string;
  claimedAt: string;
}

export interface ClaimedQueuedTurn {
  queuedTurn: CanonicalChatQueuedTurn;
  message: CanonicalChatMessage;
  turn: CanonicalChatTurn;
  run: CanonicalChatRun;
  queueDepth: number;
  sharedExecution?: {
    scopeId: string;
    /** S09: the queued request this run was claimed for (binding, loss and decision records). */
    queuedTurnId: string;
    requestingActorId: string;
    authEpoch: number;
    authorityGeneration: number;
    executionGeneration: number;
    executionEligibility: unknown;
    driverKind: CanonicalProviderDriverKind;
    selection: CanonicalQueueChatTurnRequest["selection"];
    providerAccessSourceId?: string;
    routeGeneration?: string;
  };
}

export interface EnqueueSharedQueuedTurnInput extends Omit<
  EnqueueQueuedTurnInput,
  "baseRevision" | "createdAt" | "driverKind" | "selection"
> {
  scopeId: string;
  requestingActorId: string;
  acceptedAuthEpoch: number;
  payloadHash: string;
  expectedRevision: number;
  acceptedAt: string;
  retryOfQueuedTurnId?: string;
  /** Server-derived owner-policy authority; never accepted from the HTTP request body. */
  canonicalProviderAuthority?: CanonicalSharedProviderAuthority;
}

export interface CanonicalSharedProviderAuthority {
  driverKind: CanonicalProviderDriverKind;
  selection: CanonicalQueueChatTurnRequest["selection"];
  /** Project-only: the owner's current Provider Settings route replaces durable Chat provider binding. */
  currentOwnerRoute?: true;
  /** Exact saved Provider Settings source accepted for a project request. */
  providerAccessSourceId?: string;
  /** Digest of the exact saved Provider Settings route accepted for a project request. */
  routeGeneration?: string;
}

export interface SharedProviderAuthorityResolutionInput {
  scopeId: string;
  ownerId: string;
  driverKind: CanonicalProviderDriverKind;
  selection: CanonicalQueueChatTurnRequest["selection"];
}

export type SharedProviderAuthorityResolver = (
  input: SharedProviderAuthorityResolutionInput,
) => Promise<CanonicalSharedProviderAuthority | null>;

export interface SharedQueuedTurn {
  id: string;
  chatId: string;
  scopeId: string;
  clientRequestId: string;
  requestingActorId: string;
  acceptedSequence: number;
  acceptedAuthEpoch: number;
  retryOfRequestId?: string;
  state: "queued" | "claimed" | "running" | "waiting_for_approval" | "waiting_for_input"
    | "completed" | "failed" | "cancelled" | "interrupted" | "unauthorized" | "unavailable";
  runId?: string;
  messageId?: string;
  parts: CanonicalQueueChatTurnRequest["parts"];
  selection: CanonicalQueueChatTurnRequest["selection"];
  createdAt: string;
  updatedAt: string;
}

export interface EnqueuedSharedQueuedTurn extends SharedQueuedTurn {
  pendingCount: number;
  alreadyAccepted: boolean;
  resourceRevision: number;
}

export interface SharedAiCapability {
  status: "available" | "unavailable" | "owner_binding_required" | "owner_reconnect_required";
  effectiveSelection?: CanonicalQueueChatTurnRequest["selection"];
}

/**
 * Server-side capability projection. `boundDriverKind` is the immutable bound
 * driver when the Chat is bound; readiness must follow it rather than inferring
 * a driver from the Instance id, which the catalog does not reserve per driver.
 * It is stripped before the capability is returned to clients.
 */
export interface SharedAiCapabilityProjection extends SharedAiCapability {
  boundDriverKind?: CanonicalProviderDriverKind;
}

export class SharedChatQueueError extends Error {
  constructor(readonly code: "capacity" | "conflict" | "forbidden" | "not_found" | "unavailable") {
    super("Shared Chat queue unavailable");
    this.name = "SharedChatQueueError";
  }
}

export function toQueuedTurn(row: Selectable<ChatQueuedTurnsTable>): CanonicalChatQueuedTurn {
  const context = row.context_snapshot == null ? undefined : ChatRunContextSchema.parse(parseJson(row.context_snapshot));
  return CanonicalChatQueuedTurnSchema.parse({
    id: row.id,
    chatId: row.chat_id,
    clientRequestId: row.client_request_id,
    position: Number(row.position),
    parts: parseJson(row.parts),
    ...(context ? { context } : {}),
    ...(context?.routineCreation ? { routineCreation: context.routineCreation } : {}),
    selection: parseJson(row.selection),
    interactionMode: row.interaction_mode,
    permissionMode: row.permission_mode,
    ...(row.execution_root === null ? {} : { executionRoot: parseJson(row.execution_root) }),
    createdAt: asIso(row.created_at),
    updatedAt: asIso(row.updated_at),
  });
}

async function ownedChat(
  executor: Executor,
  owner: ChatOwner,
  chatId: string,
): Promise<Selectable<ChatsTable> | undefined> {
  return executor.selectFrom("chats").selectAll()
    .where("id", "=", chatId)
    .where("owner_type", "=", owner.type)
    .where("owner_id", "=", owner.ownerId)
    .forUpdate()
    .executeTakeFirst();
}

export class ChatQueueRepository {
  private sharedAuthorizer?: SharedChatAuthorizer;
  private sharedProviderAuthorityResolver?: SharedProviderAuthorityResolver;

  constructor(
    private readonly kysely: Kysely<ChatDatabase>,
    private readonly transact: <T>(fn: (executor: Executor) => Promise<T>) => Promise<T>,
    private readonly appendOutbox: (
      executor: Executor,
      owner: ChatOwner,
      chatId: string,
      revision: number,
      eventType: ChatOutboxEventType,
      payload: Record<string, unknown>,
    ) => Promise<void>,
  ) {}

  setSharedAuthorizer(authorize: SharedChatAuthorizer): void {
    this.sharedAuthorizer = authorize;
  }

  setSharedProviderAuthorityResolver(resolve: SharedProviderAuthorityResolver): void {
    this.sharedProviderAuthorityResolver = resolve;
  }

  async findAdmission(ownerInput: ChatOwner, chatId: string, clientRequestId: string, requestHash?: string): Promise<EnqueuedQueuedTurn | null> {
    const owner = CanonicalOwnerScopeSchema.parse(ownerInput);
    CanonicalChatIdSchema.parse(chatId);
    CanonicalChatRequestIdSchema.parse(clientRequestId);
    return this.transact(async (trx) => {
      const chat = await ownedChat(trx, owner, chatId);
      if (!chat) throw new ChatNotFoundError(chatId);
      const row = await trx.selectFrom("chat_queued_turns").selectAll()
        .where("chat_id", "=", chatId).where("client_request_id", "=", clientRequestId).executeTakeFirst();
      if (!row) return null;
      const queuedTurn = toQueuedTurn(row);
      if (!["queued", "claimed"].includes(row.status) || (requestHash !== undefined && (row.request_hash ?? queuedTurn.context?.requestHash ?? chatContextRequestHash(queuedTurn)) !== requestHash)) {
        throw new ChatConflictError(chatId, Number(chat.revision));
      }
      return { queuedTurn, queueDepth: await this.queueDepth(trx, chatId), alreadyQueued: true, ...(row.status === "claimed" ? { alreadyClaimed: true } : {}) };
    });
  }

  async enqueueShared(
    ownerInput: ChatOwner,
    input: EnqueueSharedQueuedTurnInput,
  ): Promise<EnqueuedSharedQueuedTurn> {
    const owner = CanonicalOwnerScopeSchema.parse(ownerInput);
    const chatId = CanonicalChatIdSchema.parse(input.chatId);
    const scopeId = CollaborationIdSchema.parse(input.scopeId);
    const queuedTurnId = CanonicalChatQueuedTurnIdSchema.parse(input.queuedTurnId);
    const retryOfQueuedTurnId = input.retryOfQueuedTurnId === undefined
      ? undefined
      : CanonicalChatQueuedTurnIdSchema.parse(input.retryOfQueuedTurnId);
    const clientRequestId = CollaborationIdSchema.parse(input.clientRequestId);
    const requestingActorId = CollaborationActorIdSchema.parse(input.requestingActorId);
    const capabilitySnapshot = CanonicalChatRunSchema.shape.capabilitySnapshot.parse(input.capabilitySnapshot);
    const parts = CanonicalChatQueuedTurnSchema.shape.parts.parse(input.parts);
    const acceptedAt = new Date(input.acceptedAt).toISOString();
    if (!Number.isSafeInteger(input.acceptedAuthEpoch) || input.acceptedAuthEpoch < 0
      || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0
      || !/^[a-f0-9]{64}$/.test(input.payloadHash)) {
      throw new SharedChatQueueError("conflict");
    }
    const usesCurrentOwnerRoute = input.canonicalProviderAuthority?.currentOwnerRoute === true;
    const acceptedProviderAccessSourceId = usesCurrentOwnerRoute
      ? input.canonicalProviderAuthority?.providerAccessSourceId ?? null
      : null;
    const acceptedProviderRouteGeneration = usesCurrentOwnerRoute
      ? input.canonicalProviderAuthority?.routeGeneration ?? null
      : null;
    if (usesCurrentOwnerRoute && (acceptedProviderAccessSourceId === null
      || !SAFE_PROVIDER_ACCESS_SOURCE_ID.test(acceptedProviderAccessSourceId)
      || acceptedProviderRouteGeneration === null
      || !PROVIDER_ROUTE_GENERATION.test(acceptedProviderRouteGeneration))) {
      throw new SharedChatQueueError("unavailable");
    }

    const authority = await this.sharedAuthorizer?.(scopeId, requestingActorId, "request_ai");

    return this.transact(async (executor) => {
      const trx = executor as unknown as Transaction<OwnerCollaborationDatabase>;
      await lockSharedChatMembershipScope(trx, authority);
      const scope = await trx.selectFrom("collaboration_scopes").selectAll()
        .where("id", "=", scopeId)
        .forUpdate()
        .executeTakeFirst();
      if (!scope || scope.owner_id !== owner.ownerId || scope.owner_type !== owner.type
        || scope.kind !== "chat" || scope.resource_id !== chatId) {
        throw new SharedChatQueueError("not_found");
      }
      if (scope.lifecycle !== "shared"
        || (authority ? authority.authEpoch : Number(scope.auth_epoch)) !== input.acceptedAuthEpoch
        || scope.execution_generation === null
        || !Number.isSafeInteger(Number(scope.execution_generation))
        || Number(scope.execution_generation) < 1) {
        throw new SharedChatQueueError("unavailable");
      }
      if (authority) {
        await fenceSharedChatAuthority(trx, scope, authority, requestingActorId, "request_ai");
      } else {
        if (scope.membership_mode !== "direct") throw new SharedChatQueueError("unavailable");
        const member = await trx.selectFrom("collaboration_members").select(["role", "status", "expires_at"])
          .where("scope_id", "=", scopeId).where("actor_id", "=", requestingActorId)
          .forUpdate().executeTakeFirst();
        if (!member || member.status !== "accepted"
          || (member.expires_at !== null && new Date(member.expires_at).getTime() <= new Date(acceptedAt).getTime())) {
          throw new SharedChatQueueError("not_found");
        }
        if (member.role === "viewer") throw new SharedChatQueueError("forbidden");
      }

      const chat = await ownedChat(executor, owner, chatId);
      if (!chat) throw new SharedChatQueueError("not_found");
      const bindingMatches = authority
        ? await authorizedSharedChatBindingMatches(trx, authority, chat.collaboration, { executionFenced: true })
        : directSharedChatBindingMatches(chat.collaboration, scope.id, { executionFenced: true });
      if (chat.lifecycle !== "active" || !bindingMatches) {
        throw new SharedChatQueueError("unavailable");
      }
      const provider = authoritativeSharedProvider({
        chat,
        actorId: requestingActorId,
        executionEligibility: scope.execution_eligibility,
        canonicalProviderAuthority: input.canonicalProviderAuthority,
        currentOwnerRoute: scope.parent_scope_id !== null,
      });
      if (provider.capability.status !== "available" || !provider.execution) {
        throw new SharedChatQueueError("unavailable");
      }
      const executionRoot = input.executionRoot === undefined ? null
        : CanonicalChatExecutionRootRefSchema.parse(input.executionRoot);
      const executionRootFingerprint = input.executionRootFingerprint ?? null;
      if ((executionRoot === null) !== (executionRootFingerprint === null)
        || (executionRootFingerprint !== null && !/^[a-f0-9]{64}$/.test(executionRootFingerprint))
        || (executionRoot && (executionRoot.kind === "bot_workspace" || executionRoot.projectId !== chat.project_id))
        || (provider.execution.driverKind === "matrix_bot" && !executionRoot)) {
        throw new SharedChatQueueError("unavailable");
      }
      const duplicate = await trx.selectFrom("chat_queued_turns").selectAll()
        .where("chat_id", "=", chatId)
        .where("requesting_actor_id", "=", requestingActorId)
        .where("actor_request_id", "=", clientRequestId)
        .executeTakeFirst();
      if (duplicate) {
        if (duplicate.payload_hash !== input.payloadHash || duplicate.collaboration_scope_id !== scopeId) {
          throw new SharedChatQueueError("conflict");
        }
        const duplicateSelection = CanonicalChatModelSelectionSchema.safeParse(
          safelyParseSharedJson(duplicate.selection),
        );
        if (!duplicateSelection.success
          || duplicate.driver_kind !== provider.execution.driverKind
          || duplicate.instance_id !== provider.execution.selection.instanceId
          || !sameSelection(duplicateSelection.data, provider.execution.selection)
          || duplicate.accepted_provider_access_source_id !== acceptedProviderAccessSourceId
          || duplicate.accepted_provider_route_generation !== acceptedProviderRouteGeneration) {
          throw new SharedChatQueueError("unavailable");
        }
        const pendingCount = await this.sharedPendingCount(executor, chatId);
        return {
          ...toSharedQueuedTurn(duplicate), pendingCount, alreadyAccepted: true,
          resourceRevision: Number(chat.revision),
        };
      }
      if (Number(chat.revision) !== input.expectedRevision) {
        throw new SharedChatQueueError("conflict");
      }
      const pendingCount = await this.sharedPendingCount(executor, chatId);
      if (pendingCount >= MAX_SHARED_PENDING_TURNS) throw new SharedChatQueueError("capacity");
      const lastAccepted = await trx.selectFrom("chat_queued_turns")
        .select(({ fn }) => fn.max<number>("accepted_seq").as("accepted_seq"))
        .where("chat_id", "=", chatId)
        .where("collaboration_scope_id", "=", scopeId)
        .executeTakeFirst();
      const acceptedSequence = Number(lastAccepted?.accepted_seq ?? 0) + 1;
      const position = pendingCount + 1;
      const inserted = await trx.insertInto("chat_queued_turns").values({
        id: queuedTurnId,
        chat_id: chatId,
        client_request_id: `req_${clientRequestId.replaceAll("-", "")}`,
        actor_request_id: clientRequestId,
        requesting_actor_id: requestingActorId,
        collaboration_scope_id: scopeId,
        accepted_seq: acceptedSequence,
        payload_hash: input.payloadHash,
        accepted_auth_epoch: input.acceptedAuthEpoch,
        accepted_execution_generation: Number(scope.execution_generation),
        accepted_execution_eligibility: jsonb(scope.execution_eligibility),
        accepted_provider_access_source_id: acceptedProviderAccessSourceId,
        accepted_provider_route_generation: acceptedProviderRouteGeneration,
        retry_of_queued_turn_id: retryOfQueuedTurnId ?? null,
        position,
        status: "queued",
        parts: jsonb(parts),
        driver_kind: provider.execution.driverKind,
        instance_id: provider.execution.selection.instanceId,
        selection: jsonb(provider.execution.selection),
        interaction_mode: input.interactionMode,
        permission_mode: input.permissionMode,
        execution_root: executionRoot ? jsonb(executionRoot) : null,
        execution_root_fingerprint: executionRootFingerprint,
        capability_snapshot: jsonb(capabilitySnapshot),
        claimed_turn_id: null,
        claimed_run_id: null,
        cancelled_at: null,
        created_at: acceptedAt,
        updated_at: acceptedAt,
      }).returningAll().executeTakeFirstOrThrow();
      const revision = Number(chat.revision) + 1;
      const updated = await trx.updateTable("chats").set({
        revision,
        updated_at: acceptedAt,
        activity_at: sql`clock_timestamp()`,
      })
        .where("id", "=", chatId)
        .where("revision", "=", Number(chat.revision))
        .returning("id")
        .executeTakeFirst();
      if (!updated) throw new SharedChatQueueError("conflict");
      await appendSharedEvent(trx, {
        scopeId,
        resourceId: chatId,
        revision,
        authorityGeneration: Number(scope.authority_generation),
        eventType: "chat.ai_request.accepted",
        payload: { queuedTurnId, acceptedSequence, actorId: requestingActorId, state: "queued" },
        createdAt: acceptedAt,
      });
      return {
        ...toSharedQueuedTurn(inserted),
        pendingCount: position,
        alreadyAccepted: false,
        resourceRevision: revision,
      };
    });
  }

  async listShared(ownerInput: ChatOwner, chatIdInput: string): Promise<SharedQueuedTurn[]> {
    const owner = CanonicalOwnerScopeSchema.parse(ownerInput);
    const chatId = CanonicalChatIdSchema.parse(chatIdInput);
    const owned = await this.kysely.selectFrom("chats").select("id")
      .where("id", "=", chatId)
      .where("owner_type", "=", owner.type)
      .where("owner_id", "=", owner.ownerId)
      .executeTakeFirst();
    if (!owned) return [];
    const rows = await this.kysely.selectFrom("chat_queued_turns as queued")
      .leftJoin("chat_runs as run", "run.id", "queued.claimed_run_id")
      .leftJoin("chat_turns as turn", join => join
        .onRef("turn.id", "=", "queued.claimed_turn_id").onRef("turn.chat_id", "=", "queued.chat_id"))
      .selectAll("queued")
      .select([
        "run.id as projected_run_id",
        "turn.input_message_id as projected_message_id",
        "run.status as projected_run_status",
        "run.updated_at as projected_run_updated_at",
      ])
      .where("queued.chat_id", "=", chatId)
      .where("queued.collaboration_scope_id", "is not", null)
      .orderBy("queued.accepted_seq", "asc")
      .limit(100)
      .execute();
    return rows.map(toSharedQueuedTurn);
  }

  async getSharedAiCapability(
    ownerInput: ChatOwner,
    input: { chatId: string; scopeId: string; actorId: string },
  ): Promise<SharedAiCapabilityProjection> {
    const owner = CanonicalOwnerScopeSchema.parse(ownerInput);
    const chatId = CanonicalChatIdSchema.parse(input.chatId);
    const scopeId = CollaborationIdSchema.parse(input.scopeId);
    const actorId = CollaborationActorIdSchema.parse(input.actorId);
    const collaborationDb = this.kysely as unknown as Kysely<OwnerCollaborationDatabase>;
    const row = await collaborationDb.selectFrom("chats")
      .innerJoin("collaboration_scopes", "collaboration_scopes.resource_id", "chats.id")
      .select([
        "chats.current_selection",
        "chats.bound_driver_kind",
        "chats.bound_instance_id",
        "chats.bound_at_turn_id",
        "collaboration_scopes.execution_eligibility",
        "collaboration_scopes.parent_scope_id",
        "collaboration_scopes.lifecycle as scope_lifecycle",
      ])
      .where("chats.id", "=", chatId)
      .where("chats.owner_type", "=", owner.type)
      .where("chats.owner_id", "=", owner.ownerId)
      .where("collaboration_scopes.id", "=", scopeId)
      .where("collaboration_scopes.kind", "=", "chat")
      .executeTakeFirst();
    if (!row || row.scope_lifecycle !== "shared") return { status: "unavailable" };
    if (row.parent_scope_id !== null) {
      const selection = CanonicalChatModelSelectionSchema.safeParse(safelyParseSharedJson(row.current_selection));
      return {
        status: "owner_binding_required",
        ...(selection.success ? { effectiveSelection: selection.data } : {}),
      };
    }
    const boundDriverKind = CanonicalChatRunSchema.shape.driverKind.safeParse(row.bound_driver_kind);
    return {
      ...authoritativeSharedProvider({
        chat: row,
        actorId,
        executionEligibility: row.execution_eligibility,
        ownerId: owner.ownerId,
      }).capability,
      ...(boundDriverKind.success ? { boundDriverKind: boundDriverKind.data } : {}),
    };
  }

  async enqueue(
    ownerInput: ChatOwner,
    input: EnqueueQueuedTurnInput,
  ): Promise<EnqueuedQueuedTurn> {
    const owner = CanonicalOwnerScopeSchema.parse(ownerInput);
    const chatId = CanonicalChatIdSchema.parse(input.chatId);
    const queuedTurnId = CanonicalChatQueuedTurnIdSchema.parse(input.queuedTurnId);
    const clientRequestId = CanonicalChatRequestIdSchema.parse(input.clientRequestId);
    const selection = CanonicalChatModelSelectionSchema.parse(input.selection);
    const capabilitySnapshot = CanonicalChatRunSchema.shape.capabilitySnapshot.parse(
      input.capabilitySnapshot,
    );
    const context = ChatRunContextSchema.optional().parse(input.context);
    const requestHash = input.requestHash ?? context?.requestHash ?? chatContextRequestHash(input);
    validateQueuedAgentDriver(context, input.driverKind, chatId, input.baseRevision);
    const createdAt = new Date(input.createdAt).toISOString();

    return this.transact(async (trx) => {
      const chat = await ownedChat(trx, owner, chatId);
      if (!chat) throw new ChatNotFoundError(chatId);
      const duplicate = await trx.selectFrom("chat_queued_turns").selectAll()
        .where("chat_id", "=", chatId)
        .where("client_request_id", "=", clientRequestId)
        .executeTakeFirst();
      if (duplicate) {
        if (!["queued", "claimed"].includes(duplicate.status) || (duplicate.request_hash ?? toQueuedTurn(duplicate).context?.requestHash ?? chatContextRequestHash(toQueuedTurn(duplicate))) !== requestHash) {
          throw new ChatConflictError(chatId, Number(chat.revision));
        }
        const depth = await this.queueDepth(trx, chatId);
        return { queuedTurn: toQueuedTurn(duplicate), queueDepth: depth, alreadyQueued: true, ...(duplicate.status === "claimed" ? { alreadyClaimed: true } : {}) };
      }
      // Both admission paths hold this same Chat lock. A request ID belongs to
      // one operation; rejecting here prevents a duplicate from blocking claim.
      const admitted = await trx.selectFrom("chat_turns").select("id")
        .where("chat_id", "=", chatId).where("client_request_id", "=", clientRequestId).executeTakeFirst();
      if (admitted) throw new ChatConflictError(chatId, Number(chat.revision));
      if (chat.lifecycle !== "active") {
        throw new ChatConflictError(chatId, Number(chat.revision));
      }
      await assertPrivateChatAdmission(trx, owner, chatId, clientRequestId, undefined, Boolean(context?.botChatSources));
      if (chat.collaboration !== null) {
        throw new ChatConflictError(chatId, Number(chat.revision));
      }
      if (!context?.agent && chat.bound_instance_id && (chat.bound_instance_id !== selection.instanceId
        || chat.bound_driver_kind !== input.driverKind)) throw new ChatProviderInstanceLockedError(chatId);
      const activeRun = await trx.selectFrom("chat_runs").select("id")
        .where("chat_id", "=", chatId)
        .where("status", "in", [...ACTIVE_RUNS])
        .executeTakeFirst();
      if (!activeRun) throw new ChatBusyError(chatId);
      const queueDepth = await this.queueDepth(trx, chatId);
      if (queueDepth >= MAX_QUEUED_TURNS) throw new ChatBusyError(chatId);
      const position = queueDepth + 1;
      const inserted = await trx.insertInto("chat_queued_turns").values({
        owner_http_input: hasOwnerHttpInput(owner, input, owner.ownerId),
        id: queuedTurnId,
        chat_id: chatId,
        client_request_id: clientRequestId,
        position,
        status: "queued",
        parts: jsonb(input.parts),
        driver_kind: input.driverKind,
        instance_id: selection.instanceId,
        selection: jsonb(selection),
        interaction_mode: input.interactionMode,
        permission_mode: input.permissionMode,
        execution_root: input.executionRoot ? jsonb(input.executionRoot) : null,
        execution_root_fingerprint: input.executionRootFingerprint ?? null,
        context_snapshot: context ? jsonb(context) : null,
        request_hash: requestHash,
        capability_snapshot: jsonb(capabilitySnapshot),
        claimed_turn_id: null,
        claimed_run_id: null,
        cancelled_at: null,
        created_at: createdAt,
        updated_at: createdAt,
      }).returningAll().executeTakeFirstOrThrow();
      await associateAdmittedDriveChat(trx, chatId, clientRequestId, context);
      // Run output advances the chat-wide revision while the user is composing.
      // Appending a uniquely keyed queued turn does not overwrite concurrent state,
      // so serialize on the locked Chat row and advance its current revision.
      const currentRevision = Number(chat.revision);
      const revision = currentRevision + 1;
      const updated = await trx.updateTable("chats").set({
        revision,
        updated_at: createdAt,
        activity_at: sql`clock_timestamp()`,
      }).where("id", "=", chatId)
        .where("revision", "=", currentRevision)
        .returning("id")
        .executeTakeFirst();
      if (!updated) throw new ChatConflictError(chatId, Number(chat.revision));
      await this.appendOutbox(trx, owner, chatId, revision, "queue.enqueued", {
        queuedTurnId,
        position,
      });
      return {
        queuedTurn: toQueuedTurn(inserted),
        queueDepth: position,
        alreadyQueued: false,
      };
    });
  }

  async list(ownerInput: ChatOwner, chatIdInput: string): Promise<CanonicalChatQueuedTurn[]> {
    const owner = CanonicalOwnerScopeSchema.parse(ownerInput);
    const chatId = CanonicalChatIdSchema.parse(chatIdInput);
    const owned = await this.kysely.selectFrom("chats").select("id")
      .where("id", "=", chatId)
      .where("owner_type", "=", owner.type)
      .where("owner_id", "=", owner.ownerId)
      .executeTakeFirst();
    if (!owned) return [];
    const rows = await this.kysely.selectFrom("chat_queued_turns").selectAll()
      .where("chat_id", "=", chatId)
      .where("status", "=", "queued")
      .orderBy("position")
      .limit(MAX_QUEUED_TURNS)
      .execute();
    return rows.map(toQueuedTurn);
  }

  async cancel(
    ownerInput: ChatOwner,
    input: CancelQueuedTurnInput,
  ): Promise<{ queuedTurnId: string; queueDepth: number; cancellation: "cancelled" | "already_cancelled" }> {
    const owner = CanonicalOwnerScopeSchema.parse(ownerInput);
    const chatId = CanonicalChatIdSchema.parse(input.chatId);
    const queuedTurnId = CanonicalChatQueuedTurnIdSchema.parse(input.queuedTurnId);
    CanonicalChatRequestIdSchema.parse(input.clientRequestId);
    const cancelledAt = new Date(input.cancelledAt).toISOString();
    return this.transact(async (trx) => {
      const chat = await ownedChat(trx, owner, chatId);
      if (!chat) throw new ChatNotFoundError(chatId);
      const queued = await trx.selectFrom("chat_queued_turns").selectAll()
        .where("id", "=", queuedTurnId)
        .where("chat_id", "=", chatId)
        .forUpdate()
        .executeTakeFirst();
      if (!queued) throw new ChatNotFoundError(chatId);
      await releaseTerminalQueuedSteer(trx, { chatId, queuedTurnId, revision: Number(chat.revision), cancelledAt });
      if (queued.status === "cancelled") {
        return {
          queuedTurnId,
          queueDepth: await this.queueDepth(trx, chatId),
          cancellation: "already_cancelled" as const,
        };
      }
      if (queued.status !== "queued" || chat.lifecycle !== "active"
        || Number(chat.revision) !== input.baseRevision) {
        throw new ChatConflictError(chatId, Number(chat.revision));
      }
      await trx.updateTable("chat_queued_turns").set({
        status: "cancelled",
        cancelled_at: cancelledAt,
        updated_at: cancelledAt,
      }).where("id", "=", queuedTurnId).where("status", "=", "queued").executeTakeFirstOrThrow();
      await trx.updateTable("chat_queued_turns")
        .set({ position: sql<number>`position - 1`, updated_at: cancelledAt })
        .where("chat_id", "=", chatId)
        .where("status", "=", "queued")
        .where("position", ">", Number(queued.position))
        .execute();
      const revision = input.baseRevision + 1;
      const updated = await trx.updateTable("chats").set({ revision, updated_at: cancelledAt })
        .where("id", "=", chatId)
        .where("revision", "=", input.baseRevision)
        .returning("id")
        .executeTakeFirst();
      if (!updated) throw new ChatConflictError(chatId, Number(chat.revision));
      await this.appendOutbox(trx, owner, chatId, revision, "queue.cancelled", {
        queuedTurnId,
        position: Number(queued.position),
      });
      return {
        queuedTurnId,
        queueDepth: await this.queueDepth(trx, chatId),
        cancellation: "cancelled" as const,
      };
    });
  }

  async reorder(
    ownerInput: ChatOwner,
    input: ReorderQueuedTurnsInput,
  ): Promise<{ queuedTurns: CanonicalChatQueuedTurn[] }> {
    const owner = CanonicalOwnerScopeSchema.parse(ownerInput);
    const chatId = CanonicalChatIdSchema.parse(input.chatId);
    CanonicalChatRequestIdSchema.parse(input.clientRequestId);
    const queuedTurnIds = input.queuedTurnIds.map((id) => CanonicalChatQueuedTurnIdSchema.parse(id));
    if (new Set(queuedTurnIds).size !== queuedTurnIds.length || queuedTurnIds.length > MAX_QUEUED_TURNS) {
      throw new ChatConflictError(chatId, input.baseRevision);
    }
    const reorderedAt = new Date(input.reorderedAt).toISOString();
    return this.transact(async (trx) => {
      const chat = await ownedChat(trx, owner, chatId);
      if (!chat) throw new ChatNotFoundError(chatId);
      const current = await trx.selectFrom("chat_queued_turns").selectAll()
        .where("chat_id", "=", chatId)
        .where("status", "=", "queued")
        .orderBy("position")
        .forUpdate()
        .execute();
      const currentIds = current.map((row) => row.id);
      if (currentIds.length !== queuedTurnIds.length
        || currentIds.some((id) => !queuedTurnIds.includes(id))) {
        throw new ChatConflictError(chatId, Number(chat.revision));
      }
      if (currentIds.every((id, index) => id === queuedTurnIds[index])) {
        return { queuedTurns: current.map(toQueuedTurn) };
      }
      if (chat.lifecycle !== "active" || Number(chat.revision) !== input.baseRevision) {
        throw new ChatConflictError(chatId, Number(chat.revision));
      }
      await trx.updateTable("chat_queued_turns").set({ status: "claimed" })
        .where("chat_id", "=", chatId).where("status", "=", "queued").execute();
      for (const [index, id] of queuedTurnIds.entries()) {
        await trx.updateTable("chat_queued_turns").set({
          position: index + 1,
          updated_at: reorderedAt,
        }).where("chat_id", "=", chatId).where("id", "=", id).where("status", "=", "claimed").execute();
      }
      await trx.updateTable("chat_queued_turns").set({ status: "queued" })
        .where("chat_id", "=", chatId)
        .where("id", "in", queuedTurnIds)
        .where("status", "=", "claimed")
        .execute();
      const revision = input.baseRevision + 1;
      const updated = await trx.updateTable("chats").set({ revision, updated_at: reorderedAt })
        .where("id", "=", chatId)
        .where("revision", "=", input.baseRevision)
        .returning("id")
        .executeTakeFirst();
      if (!updated) throw new ChatConflictError(chatId, Number(chat.revision));
      await this.appendOutbox(trx, owner, chatId, revision, "queue.reordered", { queuedTurnIds });
      const rows = await trx.selectFrom("chat_queued_turns").selectAll()
        .where("chat_id", "=", chatId).where("status", "=", "queued").orderBy("position").execute();
      return { queuedTurns: rows.map(toQueuedTurn) };
    });
  }

  async update(
    ownerInput: ChatOwner,
    input: UpdateQueuedTurnInput,
  ): Promise<{ queuedTurn: CanonicalChatQueuedTurn }> {
    const owner = CanonicalOwnerScopeSchema.parse(ownerInput);
    const chatId = CanonicalChatIdSchema.parse(input.chatId);
    const queuedTurnId = CanonicalChatQueuedTurnIdSchema.parse(input.queuedTurnId);
    CanonicalChatRequestIdSchema.parse(input.clientRequestId);
    const parts = CanonicalChatQueuedTurnSchema.shape.parts.parse(input.parts);
    const updatedAt = new Date(input.updatedAt).toISOString();
    return this.transact(async (trx) => {
      const chat = await ownedChat(trx, owner, chatId);
      if (!chat) throw new ChatNotFoundError(chatId);
      const queued = await trx.selectFrom("chat_queued_turns").selectAll()
        .where("id", "=", queuedTurnId)
        .where("chat_id", "=", chatId)
        .forUpdate()
        .executeTakeFirst();
      if (!queued) throw new ChatNotFoundError(chatId);
      if (queued.client_request_id.startsWith("req_slack_summary_")) {
        throw new ChatConflictError(chatId, Number(chat.revision));
      }
      const pendingSteer = await trx.selectFrom("chat_run_steers").select("id")
        .where("queued_turn_id", "=", queuedTurnId)
        .where("status", "=", "pending")
        .executeTakeFirst();
      const existingParts = CanonicalChatQueuedTurnSchema.shape.parts.parse(parseJson(queued.parts));
      const mentions = admittedContextReferenceParts;
      if (JSON.stringify(mentions(existingParts)) !== JSON.stringify(mentions(parts))) {
        throw new ChatConflictError(chatId, Number(chat.revision));
      }
      if (!pendingSteer && queued.status === "queued"
        && JSON.stringify(existingParts) === JSON.stringify(parts)) {
        return { queuedTurn: toQueuedTurn(queued) };
      }
      if (hasPinnedTurnContext(queued.context_snapshot) || pendingSteer || queued.status !== "queued" || chat.lifecycle !== "active"
        || Number(chat.revision) !== input.baseRevision) {
        throw new ChatConflictError(chatId, Number(chat.revision));
      }
      const updated = await trx.updateTable("chat_queued_turns").set({
        parts: jsonb(parts),
        // The original HTTP receipt authorizes only its admitted parts. Any
        // replacement requires a fresh owner instruction, including HTTP edits.
        owner_http_input: false,
        updated_at: updatedAt,
      }).where("id", "=", queuedTurnId)
        .where("chat_id", "=", chatId)
        .where("status", "=", "queued")
        .returningAll()
        .executeTakeFirst();
      if (!updated) throw new ChatConflictError(chatId, Number(chat.revision));
      const revision = input.baseRevision + 1;
      const chatUpdate = await trx.updateTable("chats").set({ revision, updated_at: updatedAt })
        .where("id", "=", chatId)
        .where("revision", "=", input.baseRevision)
        .returning("id")
        .executeTakeFirst();
      if (!chatUpdate) throw new ChatConflictError(chatId, Number(chat.revision));
      await this.appendOutbox(trx, owner, chatId, revision, "queue.updated", {
        queuedTurnId,
        position: Number(queued.position),
      });
      return { queuedTurn: toQueuedTurn(updated) };
    });
  }

  async claimNext(
    ownerInput: ChatOwner,
    input: ClaimNextQueuedTurnInput,
    mayClaim?: () => boolean,
  ): Promise<ClaimedQueuedTurn | null> {
    const owner = CanonicalOwnerScopeSchema.parse(ownerInput);
    const chatId = CanonicalChatIdSchema.parse(input.chatId);
    const turnId = CanonicalChatTurnSchema.shape.id.parse(input.turnId);
    const runId = CanonicalChatRunSchema.shape.id.parse(input.runId);
    const messageId = CanonicalChatMessageSchema.shape.id.parse(input.messageId);
    const collaborationScopeId = input.collaborationScopeId === undefined
      ? undefined
      : CollaborationIdSchema.parse(input.collaborationScopeId);
    const claimedAt = new Date(input.claimedAt).toISOString();
    // Clerk membership and grant evidence must be fresh at re-admission. Do not
    // hold a Chat row lock while consulting the platform projection.
    const preflight = this.sharedAuthorizer || this.sharedProviderAuthorityResolver
      ? await this.kysely.selectFrom("chat_queued_turns")
        .select([
          "id", "collaboration_scope_id", "requesting_actor_id", "driver_kind", "selection",
          "accepted_provider_access_source_id", "accepted_provider_route_generation",
        ])
        .where("chat_id", "=", chatId).where("status", "=", "queued")
        .$if(collaborationScopeId !== undefined, (query) => query.where("collaboration_scope_id", "=", collaborationScopeId!))
        .$if(collaborationScopeId === undefined, (query) => query.where("collaboration_scope_id", "is", null))
        .orderBy("position").executeTakeFirst()
      : undefined;
    let freshAuthority: Awaited<ReturnType<SharedChatAuthorizer>> | undefined;
    let membershipDenied = false;
    if (this.sharedAuthorizer && preflight?.collaboration_scope_id && preflight.requesting_actor_id) {
      try {
        freshAuthority = await this.sharedAuthorizer!(
          preflight.collaboration_scope_id, preflight.requesting_actor_id, "request_ai",
        );
      } catch (error: unknown) {
        if (error instanceof CollaborationAuthorizationError && error.code !== "unavailable") {
          membershipDenied = true;
        } else {
          console.warn("[chat/queue] shared membership evidence unavailable",
            error instanceof Error ? error.name : "UnknownError");
          return null;
        }
      }
    }
    let freshProviderAuthority: CanonicalSharedProviderAuthority | null | undefined;
    let providerAuthorityChanged = false;
    if (preflight?.collaboration_scope_id
      && (preflight.accepted_provider_access_source_id !== null
        || preflight.accepted_provider_route_generation !== null)) {
      const driverKind = CanonicalChatRunSchema.shape.driverKind.safeParse(preflight.driver_kind);
      const selection = CanonicalChatModelSelectionSchema.safeParse(safelyParseSharedJson(preflight.selection));
      if (!driverKind.success || !selection.success || !this.sharedProviderAuthorityResolver) {
        providerAuthorityChanged = true;
      } else {
        try {
          freshProviderAuthority = await this.sharedProviderAuthorityResolver({
            scopeId: preflight.collaboration_scope_id,
            ownerId: owner.ownerId,
            driverKind: driverKind.data,
            selection: selection.data,
          });
        } catch (error: unknown) {
          console.warn("[chat/queue] shared provider authority unavailable",
            error instanceof Error ? error.name : "UnknownError");
          return null;
        }
        providerAuthorityChanged = freshProviderAuthority === null
          || freshProviderAuthority.currentOwnerRoute !== true
          || freshProviderAuthority.driverKind !== driverKind.data
          || !sameSelection(freshProviderAuthority.selection, selection.data)
          || freshProviderAuthority.providerAccessSourceId !== preflight.accepted_provider_access_source_id
          || freshProviderAuthority.routeGeneration !== preflight.accepted_provider_route_generation;
      }
    }
    return this.transact(async (trx) => {
      const candidateScope = await trx.selectFrom("chat_queued_turns")
        .select([
          "id", "collaboration_scope_id", "requesting_actor_id", "accepted_auth_epoch",
          "accepted_execution_generation", "accepted_execution_eligibility",
          "accepted_provider_access_source_id", "accepted_provider_route_generation",
        ])
        .where("chat_id", "=", chatId)
        .where("status", "=", "queued")
        .$if(collaborationScopeId !== undefined, (query) =>
          query.where("collaboration_scope_id", "=", collaborationScopeId!))
        .$if(collaborationScopeId === undefined, (query) => query.where("collaboration_scope_id", "is", null))
        .orderBy("position")
        .executeTakeFirst();
      if (preflight && candidateScope?.id !== preflight.id) return null;
      let sharedScope: Selectable<CollaborationScopesTable> | undefined;
      let sharedCandidateId: string | undefined;
      let sharedAdmission: "allowed" | "unauthorized" | "unavailable" = "allowed";
      if (candidateScope?.collaboration_scope_id) {
        const sharedTrx = trx as unknown as Transaction<OwnerCollaborationDatabase>;
        await lockSharedChatMembershipScope(sharedTrx, freshAuthority);
        sharedScope = await sharedTrx.selectFrom("collaboration_scopes")
          .selectAll()
          .where("id", "=", candidateScope.collaboration_scope_id)
          .forUpdate()
          .executeTakeFirst();
        if (!sharedScope) return null;
        const authorizedCandidate = await sharedTrx.selectFrom("chat_queued_turns")
          .select(["id", "requesting_actor_id", "accepted_auth_epoch"])
          .where("chat_id", "=", chatId)
          .where("status", "=", "queued")
          .where("collaboration_scope_id", "=", sharedScope.id)
          .orderBy("position")
          .executeTakeFirst();
        if (!authorizedCandidate || authorizedCandidate.id !== candidateScope?.id) return null;
        sharedCandidateId = authorizedCandidate.id;
        if (membershipDenied) {
          sharedAdmission = "unauthorized";
        } else if (providerAuthorityChanged) {
          sharedAdmission = "unavailable";
        } else if (sharedScope.lifecycle !== "shared" || sharedScope.execution_generation === null
          || !Number.isSafeInteger(Number(sharedScope.execution_generation))
          || Number(sharedScope.execution_generation) < 1
          || sharedScope.execution_eligibility === null) {
          sharedAdmission = "unavailable";
        } else if (candidateScope.accepted_execution_generation === null
          || Number(candidateScope.accepted_execution_generation) !== Number(sharedScope.execution_generation)
          || !sameJson(
            candidateScope.accepted_execution_eligibility,
            sharedScope.execution_eligibility,
          )) {
          sharedAdmission = "unavailable";
        // The scope auth epoch is deliberately a coarse dispatch fence: any
        // membership authority change invalidates accepted-but-unclaimed work,
        // which callers may retry under the current authority. This prevents a
        // revoke or downgrade race without inventing a second member revision.
        } else if (!authorizedCandidate.requesting_actor_id || authorizedCandidate.accepted_auth_epoch === null
          || Number(authorizedCandidate.accepted_auth_epoch) !== (freshAuthority?.authEpoch ?? Number(sharedScope.auth_epoch))) {
          sharedAdmission = "unauthorized";
        } else if (this.sharedAuthorizer) {
          if (!freshAuthority || freshAuthority.actorId !== authorizedCandidate.requesting_actor_id) {
            sharedAdmission = "unauthorized";
          } else {
            try {
              await fenceSharedChatAuthority(sharedTrx, sharedScope, freshAuthority,
                authorizedCandidate.requesting_actor_id, "request_ai");
            } catch (error: unknown) {
              if (!(error instanceof CollaborationAuthorizationError)) throw error;
              sharedAdmission = "unauthorized";
            }
          }
        } else {
          const member = await sharedTrx.selectFrom("collaboration_members")
            .select(["role", "status", "expires_at"])
            .where("scope_id", "=", sharedScope.id)
            .where("actor_id", "=", authorizedCandidate.requesting_actor_id)
            .forUpdate()
            .executeTakeFirst();
          if (!member || member.status !== "accepted" || member.role === "viewer"
            || (member.expires_at !== null && new Date(member.expires_at).getTime() <= new Date(claimedAt).getTime())) {
            sharedAdmission = "unauthorized";
          }
        }
      }
      const chat = await ownedChat(trx, owner, chatId);
      if (!chat) throw new ChatNotFoundError(chatId);
      if (chat.lifecycle !== "active") return null;
      const active = await trx.selectFrom("chat_runs").select("id")
        .where("chat_id", "=", chatId).where("status", "in", [...ACTIVE_RUNS]).executeTakeFirst();
      if (active) return null;
      const candidate = await trx.selectFrom("chat_queued_turns").selectAll()
        .where("chat_id", "=", chatId)
        .where("status", "=", "queued")
        .$if(collaborationScopeId !== undefined, (query) =>
          query.where("collaboration_scope_id", "=", collaborationScopeId!))
        .$if(collaborationScopeId === undefined, (query) => query.where("collaboration_scope_id", "is", null))
        .orderBy("position")
        .executeTakeFirst();
      if (!candidate) return null;
      if ((candidate.client_request_id.startsWith("req_routine_") || candidate.client_request_id.startsWith("req_slack_summary_")) && (owner.type !== "personal"
        || chat.collaboration !== null || await hasNonPrivateChatScope(trx, owner, chatId) || !await slackRulePublicationCurrent(trx,owner.ownerId,chatId,candidate.client_request_id))) {
        const revision = await cancelNonPrivateRoutineQueue(trx, { chatId, queuedTurnId: candidate.id,
          position: Number(candidate.position), baseRevision: Number(chat.revision), at: claimedAt });
        await this.appendOutbox(trx, owner, chatId, revision, "queue.cancelled", { queuedTurnId: candidate.id, position: Number(candidate.position) });
        return null;
      }
      if (candidate.collaboration_scope_id && candidate.id !== sharedCandidateId) return null;
      if (candidate.collaboration_scope_id && sharedAdmission === "allowed") {
        const candidateSelection = CanonicalChatModelSelectionSchema.safeParse(
          safelyParseSharedJson(candidate.selection),
        );
        const candidateDriver = CanonicalChatRunSchema.shape.driverKind.safeParse(candidate.driver_kind);
        const provider = authoritativeSharedProvider({
          chat,
          actorId: candidate.requesting_actor_id ?? "",
          executionEligibility: sharedScope?.execution_eligibility,
          ...(candidateSelection.success && candidateDriver.success ? {
            canonicalProviderAuthority: {
              driverKind: candidateDriver.data,
              selection: candidateSelection.data,
              ...(sharedScope?.parent_scope_id != null ? { currentOwnerRoute: true as const } : {}),
              ...(candidate.accepted_provider_access_source_id !== null ? {
                providerAccessSourceId: candidate.accepted_provider_access_source_id,
              } : {}),
              ...(candidate.accepted_provider_route_generation !== null ? {
                routeGeneration: candidate.accepted_provider_route_generation,
              } : {}),
            },
          } : {}),
          currentOwnerRoute: sharedScope?.parent_scope_id != null,
        });
        if (provider.capability.status !== "available" || !provider.execution
          || !candidateSelection.success
          || !candidateDriver.success
          || candidate.driver_kind !== provider.execution.driverKind
          || candidate.instance_id !== provider.execution.selection.instanceId
          || !sameSelection(candidateSelection.data, provider.execution.selection)) {
          sharedAdmission = "unavailable";
        }
      }
      if (candidate.collaboration_scope_id && sharedAdmission === "allowed") {
        const root = candidate.execution_root === null ? null
          : CanonicalChatExecutionRootRefSchema.safeParse(safelyParseSharedJson(candidate.execution_root));
        if ((root === null) !== (candidate.execution_root_fingerprint === null)
          || (root && (!root.success || root.data.kind === "bot_workspace" || root.data.projectId !== chat.project_id))
          || (candidate.execution_root_fingerprint !== null && !/^[a-f0-9]{64}$/.test(candidate.execution_root_fingerprint))
          || (candidate.driver_kind === "matrix_bot" && root === null)) sharedAdmission = "unavailable";
      }
      if (candidate.collaboration_scope_id && sharedAdmission !== "allowed") {
        await this.terminalizeSharedCandidate(
          trx,
          chat,
          candidate,
          sharedScope,
          sharedAdmission,
          claimedAt,
        );
        return null;
      }
      const pendingSteer = await trx.selectFrom("chat_run_steers").select("id")
        .where("queued_turn_id", "=", candidate.id)
        .where("status", "=", "pending")
        .executeTakeFirst();
      // Recheck with the chat row locked in case a rewind began while this claim waited for the DB.
      if (pendingSteer || mayClaim?.() === false) return null;
      const row = await trx.updateTable("chat_queued_turns").set({
        status: "claimed",
        updated_at: claimedAt,
      }).where("id", "=", candidate.id)
        .where("chat_id", "=", chatId)
        .where("status", "=", "queued")
        .returningAll()
        .executeTakeFirst();
      if (!row) return null;
      const storedTurn = toQueuedTurn(row);
      const parts = await sanitizeClaimedSlackParts(trx, row, chat.owner_id, storedTurn.parts);
      const queuedTurn = { ...storedTurn, parts };
      const selection = CanonicalChatModelSelectionSchema.parse(parseJson(row.selection));
      const capabilitySnapshot = CanonicalChatRunSchema.shape.capabilitySnapshot.parse(parseJson(row.capability_snapshot));
      const message = CanonicalChatMessageSchema.parse({
        id: messageId,
        chatId,
        seq: Number(chat.message_count) + 1,
        role: "user",
        state: "committed",
        actorId: row.requesting_actor_id ?? chat.owner_id,
        purpose: "ai_request",
        turnId,
        parts,
        createdAt: claimedAt,
      });
      const turn = CanonicalChatTurnSchema.parse({
        id: turnId,
        chatId,
        clientRequestId: row.client_request_id,
        baseMessageSeq: Number(chat.message_count),
        inputMessageId: message.id,
        status: "accepted",
        createdAt: claimedAt,
        updatedAt: claimedAt,
      });
      const context = await queuedRunContext(trx, queuedTurn, chat.title, Number(chat.message_count), !row.collaboration_scope_id && chat.collaboration === null);
      const run = CanonicalChatRunSchema.parse({
        id: runId,
        chatId,
        turnId,
        attempt: 1,
        driverKind: row.driver_kind,
        instanceId: row.instance_id,
        selection,
        interactionMode: row.interaction_mode,
        permissionMode: row.permission_mode,
        ...(row.execution_root === null ? {} : { executionRoot: parseJson(row.execution_root) }),
        ...(row.execution_root_fingerprint === null ? {} : {
          executionRootFingerprint: row.execution_root_fingerprint,
        }),
        status: "accepted",
        historyBoundarySeq: Number(chat.message_count),
        capabilitySnapshot,
        ...(context ? { context } : {}),
        createdAt: claimedAt,
        updatedAt: claimedAt,
      });
      await trx.insertInto("chat_messages").values({
        id: message.id,
        chat_id: chatId,
        seq: message.seq,
        role: message.role,
        state: message.state,
        turn_id: turn.id,
        run_id: null,
        parts: jsonb(message.parts),
        byte_count: new TextEncoder().encode(JSON.stringify(message)).byteLength,
        search_text: messageSearchText(message),
        ...messageAttribution(message),
        created_at: claimedAt,
      }).execute();
      for (const part of message.parts) {
        if (part.type !== "attachment_reference") continue;
        await trx.insertInto("chat_attachments").values({
          id: part.attachmentId,
          chat_id: chatId,
          message_id: message.id,
          kind: part.kind,
          label: part.label,
          mime_type: part.mimeType ?? null,
          size_bytes: part.sizeBytes ?? null,
          owner_reference: part.ownerReference ?? null,
        }).execute();
      }
      await trx.insertInto("chat_turns").values({
        owner_http_input: chat.collaboration === null && promotedOwnerHttpInput(owner, row),
        id: turn.id,
        chat_id: chatId,
        client_request_id: turn.clientRequestId,
        base_message_seq: turn.baseMessageSeq,
        input_message_id: turn.inputMessageId,
        status: turn.status,
        created_at: claimedAt,
        updated_at: claimedAt,
      }).execute();
      await trx.insertInto("chat_runs").values({
        id: run.id,
        chat_id: chatId,
        turn_id: turn.id,
        client_request_id: turn.clientRequestId,
        attempt: run.attempt,
        driver_kind: run.driverKind,
        instance_id: run.instanceId,
        selection: jsonb(run.selection),
        interaction_mode: run.interactionMode,
        permission_mode: run.permissionMode,
        execution_root: run.executionRoot ? jsonb(run.executionRoot) : null,
        execution_root_fingerprint: run.executionRootFingerprint ?? null,
        status: run.status,
        outcome: null,
        started_at: null,
        completed_at: null,
        history_boundary_seq: run.historyBoundarySeq,
        context_snapshot: run.context ? jsonb(run.context) : null,
        capability_snapshot: jsonb(run.capabilitySnapshot),
        created_at: claimedAt,
        updated_at: claimedAt,
      }).execute();
      await trx.updateTable("chat_queued_turns").set({
        claimed_turn_id: turn.id,
        claimed_run_id: run.id,
        ...(parts === storedTurn.parts ? {} : { parts: jsonb(parts) }),
      }).where("id", "=", row.id).where("status", "=", "claimed").executeTakeFirstOrThrow();
      await trx.updateTable("chat_queued_turns").set({
        position: sql<number>`position - 1`,
        updated_at: claimedAt,
      }).where("chat_id", "=", chatId).where("status", "=", "queued")
        .where("position", ">", Number(row.position)).execute();
      const revision = Number(chat.revision) + 1;
      const usesCurrentOwnerRoute = row.collaboration_scope_id !== null
        && sharedScope?.parent_scope_id != null;
      const updatedChat = await trx.updateTable("chats").set({
        revision,
        last_turn_revision: revision,
        message_count: sql<number>`message_count + 1`,
        ...(!run.context?.agent ? {
          current_selection: jsonb(selection),
          bound_driver_kind: usesCurrentOwnerRoute ? run.driverKind : chat.bound_driver_kind ?? run.driverKind,
          bound_instance_id: usesCurrentOwnerRoute ? run.instanceId : chat.bound_instance_id ?? run.instanceId,
          bound_at_turn_id: usesCurrentOwnerRoute ? turn.id : chat.bound_at_turn_id ?? turn.id,
        } : {}),
        attention: "none",
        last_message_preview: message.parts.find((part) => part.type === "text")?.text.slice(0, 280) ?? null,
        updated_at: claimedAt,
      }).where("id", "=", chatId)
        .where("revision", "=", Number(chat.revision))
        .returning("id")
        .executeTakeFirst();
      if (!updatedChat) throw new ChatConflictError(chatId, Number(chat.revision));
      if (!row.collaboration_scope_id) await associateAdmittedDriveChat(trx, chatId, turn.clientRequestId, run.context);
      if (row.collaboration_scope_id && sharedScope) {
        await appendSharedEvent(trx as unknown as Transaction<OwnerCollaborationDatabase>, {
          scopeId: row.collaboration_scope_id,
          resourceId: chatId,
          revision,
          authorityGeneration: Number(sharedScope.authority_generation),
          eventType: "chat.ai_request.claimed",
          payload: { queuedTurnId: row.id, turnId: turn.id, runId: run.id, state: "claimed" },
          createdAt: claimedAt,
        });
      } else {
        await this.appendOutbox(trx, owner, chatId, revision, "queue.claimed", {
          queuedTurnId: row.id,
          turnId: turn.id,
          runId: run.id,
        });
        await this.appendOutbox(trx, owner, chatId, revision, "turn.accepted", {
          turnId: turn.id,
          runId: run.id,
        });
      }
      return {
        queuedTurn,
        message,
        turn,
        run,
        queueDepth: await this.queueDepth(trx, chatId),
        ...(row.collaboration_scope_id && row.requesting_actor_id && sharedScope?.execution_generation
          && sharedScope.execution_eligibility ? {
            sharedExecution: {
              scopeId: row.collaboration_scope_id,
              queuedTurnId: row.id,
              requestingActorId: row.requesting_actor_id,
              authEpoch: Number(sharedScope.auth_epoch),
              authorityGeneration: Number(sharedScope.authority_generation),
              executionGeneration: Number(sharedScope.execution_generation),
              executionEligibility: sharedScope.execution_eligibility,
              driverKind: run.driverKind,
              selection: run.selection,
              ...(row.accepted_provider_access_source_id !== null ? {
                providerAccessSourceId: row.accepted_provider_access_source_id,
              } : {}),
              ...(row.accepted_provider_route_generation !== null ? {
                routeGeneration: row.accepted_provider_route_generation,
              } : {}),
            },
          } : {}),
      };
    });
  }

  async listQueuedChatIds(ownerInput: ChatOwner, limit = MAX_QUEUED_TURNS, afterChatId?: string): Promise<string[]> {
    return listQueuedChatCandidates(this.kysely, ownerInput, limit, afterChatId);
  }

  private async queueDepth(executor: Executor, chatId: string): Promise<number> {
    const result = await executor.selectFrom("chat_queued_turns")
      .select(({ fn }) => fn.countAll<number>().as("count"))
      .where("chat_id", "=", chatId)
      .where("status", "=", "queued")
      .executeTakeFirstOrThrow();
    return Number(result.count);
  }

  private async sharedPendingCount(executor: Executor, chatId: string): Promise<number> {
    const row = await executor.selectFrom("chat_queued_turns")
      .select(({ fn }) => fn.countAll<number>().as("count"))
      .where("chat_id", "=", chatId)
      .where("collaboration_scope_id", "is not", null)
      .where("status", "=", "queued")
      .executeTakeFirstOrThrow();
    return Number(row.count);
  }

  private async terminalizeSharedCandidate(
    trx: Executor,
    chat: Selectable<ChatsTable>,
    candidate: Selectable<ChatQueuedTurnsTable>,
    sharedScope: {
      authority_generation: number;
    } | undefined,
    state: "unauthorized" | "unavailable",
    timestamp: string,
  ): Promise<void> {
    if (!candidate.collaboration_scope_id) return;
    const terminalized = await trx.updateTable("chat_queued_turns").set({
      status: state,
      updated_at: timestamp,
    }).where("id", "=", candidate.id)
      .where("status", "=", "queued")
      .returning("id")
      .executeTakeFirst();
    if (!terminalized) return;
    await trx.updateTable("chat_queued_turns")
      .set({ position: sql<number>`position - 1`, updated_at: timestamp })
      .where("chat_id", "=", candidate.chat_id)
      .where("status", "=", "queued")
      .where("position", ">", Number(candidate.position))
      .execute();
    const revision = Number(chat.revision) + 1;
    await trx.updateTable("chats").set({ revision, updated_at: timestamp })
      .where("id", "=", candidate.chat_id)
      .where("revision", "=", Number(chat.revision))
      .executeTakeFirstOrThrow();
    await appendSharedEvent(trx as unknown as Transaction<OwnerCollaborationDatabase>, {
      scopeId: candidate.collaboration_scope_id,
      resourceId: candidate.chat_id,
      revision,
      authorityGeneration: Number(sharedScope?.authority_generation ?? 0),
      eventType: `chat.ai_request.${state}`,
      payload: {
        queuedTurnId: candidate.id,
        actorId: candidate.requesting_actor_id,
        state,
      },
      createdAt: timestamp,
    });
  }
}

function toSharedQueuedTurn(row: Selectable<ChatQueuedTurnsTable> & {
  projected_run_id?: string | null;
  projected_message_id?: string | null;
  projected_run_status?: Selectable<ChatRunsTable>["status"] | null;
  projected_run_updated_at?: Date | string | null;
}): SharedQueuedTurn {
  const createdAt = asIso(row.created_at);
  const updatedAt = asIso(row.projected_run_updated_at ?? row.updated_at);
  if (!row.collaboration_scope_id || !row.requesting_actor_id || !row.actor_request_id || row.accepted_seq === null
    || row.accepted_auth_epoch === null || !createdAt || !updatedAt) {
    throw new SharedChatQueueError("unavailable");
  }
  return {
    id: row.id,
    chatId: row.chat_id,
    scopeId: row.collaboration_scope_id,
    clientRequestId: row.actor_request_id,
    requestingActorId: row.requesting_actor_id,
    acceptedSequence: Number(row.accepted_seq),
    acceptedAuthEpoch: Number(row.accepted_auth_epoch),
    ...(row.retry_of_queued_turn_id ? { retryOfRequestId: row.retry_of_queued_turn_id } : {}),
    state: projectedSharedRequestState(row.status, row.projected_run_status),
    ...(row.projected_run_id ? { runId: row.projected_run_id } : {}),
    ...(row.projected_message_id ? { messageId: row.projected_message_id } : {}),
    parts: CanonicalChatQueuedTurnSchema.shape.parts.parse(parseJson(row.parts)),
    selection: CanonicalChatModelSelectionSchema.parse(parseJson(row.selection)),
    createdAt,
    updatedAt,
  };
}

function projectedSharedRequestState(
  queued: Selectable<ChatQueuedTurnsTable>["status"],
  run: Selectable<ChatRunsTable>["status"] | null | undefined,
): SharedQueuedTurn["state"] {
  if (queued !== "claimed" || !run) return queued;
  if (run === "accepted") return "claimed";
  if (run === "aborted") return "cancelled";
  return run;
}

function authoritativeSharedProvider(input: {
  chat: Pick<Selectable<ChatsTable>,
    "current_selection" | "bound_driver_kind" | "bound_instance_id" | "bound_at_turn_id"
  > & Partial<Pick<Selectable<ChatsTable>, "owner_id">>;
  actorId: string;
  ownerId?: string;
  executionEligibility: unknown;
  canonicalProviderAuthority?: CanonicalSharedProviderAuthority;
  currentOwnerRoute?: boolean;
}): {
  capability: SharedAiCapability;
  execution?: {
    driverKind: CanonicalProviderDriverKind;
    selection: CanonicalQueueChatTurnRequest["selection"];
  };
} {
  if (input.currentOwnerRoute || input.canonicalProviderAuthority?.currentOwnerRoute) {
    const authorityDriver = CanonicalChatRunSchema.shape.driverKind.safeParse(
      input.canonicalProviderAuthority?.driverKind,
    );
    const authoritySelection = CanonicalChatModelSelectionSchema.safeParse(
      input.canonicalProviderAuthority?.selection,
    );
    if (!authorityDriver.success || !authoritySelection.success || !sharedRuntimeSupports(
      input.executionEligibility,
      authorityDriver.data,
      authoritySelection.data.instanceId,
    )) return { capability: { status: "unavailable" } };
    return {
      capability: { status: "available", effectiveSelection: authoritySelection.data },
      execution: { driverKind: authorityDriver.data, selection: authoritySelection.data },
    };
  }
  const selection = CanonicalChatModelSelectionSchema.safeParse(
    input.chat.current_selection === null
      ? undefined
      : safelyParseSharedJson(input.chat.current_selection),
  );
  const bindingFields = [
    input.chat.bound_driver_kind,
    input.chat.bound_instance_id,
    input.chat.bound_at_turn_id,
  ];
  const hasBinding = bindingFields.every((value) => value !== null);
  const hasPartialBinding = bindingFields.some((value) => value !== null) && !hasBinding;
  if (!selection.success || hasPartialBinding) return { capability: { status: "unavailable" } };

  if (hasBinding) {
    if (selection.data.instanceId !== input.chat.bound_instance_id) {
      return { capability: { status: "unavailable" } };
    }
    const boundDriver = CanonicalChatRunSchema.shape.driverKind.safeParse(input.chat.bound_driver_kind);
    const authorityDriver = input.canonicalProviderAuthority === undefined ? undefined
      : CanonicalChatRunSchema.shape.driverKind.safeParse(input.canonicalProviderAuthority.driverKind);
    const authoritySelection = input.canonicalProviderAuthority === undefined ? undefined
      : CanonicalChatModelSelectionSchema.safeParse(input.canonicalProviderAuthority.selection);
    if (!boundDriver.success
      || (authorityDriver !== undefined && (!authorityDriver.success || authorityDriver.data !== boundDriver.data))
      || (authoritySelection !== undefined && (!authoritySelection.success
        || authoritySelection.data.instanceId !== input.chat.bound_instance_id))) {
      return { capability: { status: "unavailable", effectiveSelection: selection.data } };
    }
    const effectiveSelection = authoritySelection?.success ? authoritySelection.data : selection.data;
    if (!sharedRuntimeSupports(
      input.executionEligibility,
      boundDriver.data,
      effectiveSelection.instanceId,
    )) {
      return {
        capability: { status: "unavailable", effectiveSelection: selection.data },
      };
    }
    return {
      capability: { status: "available", effectiveSelection },
      execution: { driverKind: boundDriver.data, selection: effectiveSelection },
    };
  }

  const authorityDriver = CanonicalChatRunSchema.shape.driverKind.safeParse(
    input.canonicalProviderAuthority?.driverKind,
  );
  const authoritySelection = CanonicalChatModelSelectionSchema.safeParse(
    input.canonicalProviderAuthority?.selection,
  );
  if (!authorityDriver.success || !authoritySelection.success
    || selection.data.instanceId !== authoritySelection.data.instanceId
    || !sharedRuntimeSupports(
      input.executionEligibility,
      authorityDriver.data,
      authoritySelection.data.instanceId,
    )) {
    return {
      capability: { status: "owner_binding_required", effectiveSelection: selection.data },
    };
  }
  return {
    capability: { status: "available", effectiveSelection: authoritySelection.data },
    execution: { driverKind: authorityDriver.data, selection: authoritySelection.data },
  };
}

function sharedRuntimeSupports(
  eligibility: unknown,
  driverKind: CanonicalProviderDriverKind,
  instanceId: string,
): boolean {
  const value = typeof eligibility === "string"
    ? safelyParseSharedJson(eligibility)
    : eligibility;
  return sharedAiEligibilitySupportsDriver(value, driverKind, instanceId);
}

function sameSelection(
  left: CanonicalQueueChatTurnRequest["selection"],
  right: CanonicalQueueChatTurnRequest["selection"],
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function safelyParseSharedJson(value: unknown): unknown {
  try {
    return parseJson(value);
  } catch (error: unknown) {
    console.warn("[chat/queue] shared authority JSON decode failed", {
      errorType: error instanceof Error ? error.name : "UnknownError",
    });
    return undefined;
  }
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(safelyParseSharedJson(left)) === JSON.stringify(safelyParseSharedJson(right));
}

async function appendSharedEvent(
  trx: Transaction<OwnerCollaborationDatabase>,
  input: {
    scopeId: string;
    resourceId: string;
    revision: number;
    authorityGeneration: number;
    eventType: string;
    payload: Record<string, unknown>;
    createdAt: string;
  },
): Promise<void> {
  const latest = await trx.selectFrom("collaboration_events")
    .select(({ fn }) => fn.max<number>("scope_seq").as("scope_seq"))
    .where("scope_id", "=", input.scopeId)
    .executeTakeFirst();
  await trx.insertInto("collaboration_events").values({
    scope_id: input.scopeId,
    scope_seq: Number(latest?.scope_seq ?? 0) + 1,
    event_id: randomUUID(),
    resource_kind: "chat",
    resource_id: input.resourceId,
    revision: input.revision,
    authority_generation: input.authorityGeneration,
    event_type: input.eventType,
    payload: jsonb(input.payload),
    created_at: input.createdAt,
  }).execute();
}
