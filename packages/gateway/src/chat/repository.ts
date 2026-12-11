import { CanonicalChatMemoryRememberedPayloadSchema, CanonicalDeleteArchivedChatRequestSchema } from "@matrix-os/contracts";
import { appendProjectSetupTranscript, type SetupTranscriptMessage } from "./project-setup-transcript.js";
import { lockRunCollaborationScope } from "./run-scope-lock.js";
import { recordSharedBotHostedLaunch, type SharedBotHostedLaunchIdentity, type SharedBotHostedLaunchObservation } from "../collaboration/shared-bot-hosted-launch.js";
import { projectChatChanged, projectChatSnapshot, type ProjectChatHook } from "./project-chat-hook.js";
import { assertPrivateRoutineTurn } from "./private-routine-authority.js";
import { inheritResumedSessionPrivacy } from "../memory/chat-sharing.js";
import { publicChatIdPredicate } from "./routine-direct-visibility.js";
import { appendRoutineReceiptWithin, type AppendRoutineReceiptInput } from "./routine-receipt-repository.js";
import { snapshotContextWriteInput, type ChatContextWriteHook, type ChatContextWriteKey } from "./context-write-hook.js";
import type { ChatActivityWriteHook } from "./activity-write-hook.js";
import { metadataOnlyOutboxEvent, type ChatContentProjectionMode } from "./outbox-projection.js";
import type { AssistantDeltaInput, AssistantDeltaWriteHook, AssistantDeltaTransact } from "./assistant-delta-repository.js";
import { createChat, type ChatCreationOptions } from "./creation-repository.js";
import { readChatImportSource } from "./import-source.js";
import { archiveProjectChats, listChats, searchChats, updateChat, renameChat } from "./metadata-repository.js";
import { ownerSharedProjection, sharedBindingScopeId } from "./owner-shared-projection.js";
import type { CanonicalUpdateChatTitleRequest } from "@matrix-os/contracts";
import { projectChatReadState, writeChatReadState } from "./read-state-repository.js";
import { CanonicalUpdateChatReadStateRequestSchema, type CanonicalUpdateChatReadStateRequest } from "@matrix-os/contracts";
import { findChatTurnAdmission, findChatRetryAdmission } from "./admission-replay.js";
import {
  NativeScheduledSourceSchema, readNativeScheduledCheckpoint, readNativeScheduledSource,
  type NativeScheduledCheckpoint, type NativeScheduledSource, type NativeScheduledSourceRecord,
} from "./native-scheduled-source.js";
import type { ClaudeNativeRecoveryAdmissionFence } from "./claude-native-recovery-store.js";
import { SESSION_HISTORY_MESSAGE_LIMIT } from "./session-history-limits.js";
import { admitNativeScheduledChatTurn, admitChatTurn } from "./turn-admission-repository.js";
import { randomUUID } from "node:crypto";
import { captureChatContent } from "./content-projection.js";
import { captureChatFailureMetadata } from "./failure-telemetry.js";
import { redactAssistantCredentials, redactSharedAssistantText } from "./safe-activity-projection.js";
import { createOwnerToolOutputProjection, stripProtectedCommandPreviews } from "./owner-tool-output.js";
import type { ChatRunFailureDiagnostic } from "./failure-diagnostic.js";
import {
  CanonicalChatContentSchema,
  CanonicalChatRunActivitySchema,
  CanonicalChatIdSchema,
  CanonicalChatMessageSchema,
  CanonicalChatMessageIdSchema,
  ChatFollowUpSuggestionPartSchema,
  CanonicalChatModelSelectionSchema,
  CanonicalChatRequestIdSchema,
  CanonicalChatRunIdSchema,
  CanonicalChatRunSchema,
  CanonicalChatTurnSchema,
  CanonicalOwnerScopeSchema,
  CollaborationIdSchema,
  TerminalSessionIdSchema,
  type CanonicalChatCollaboration,
  type CanonicalChatContent,
  type CanonicalChatMessage,
  type CanonicalChatQueuedTurn,
  type CanonicalChatModelSelection,
  type CanonicalChatRun,
  type CanonicalChatRunActivity,
  type CanonicalChatTurn,
  type CanonicalChatUserState,
} from "@matrix-os/contracts";
import { Kysely, sql, type Dialect, type Selectable, type Transaction } from "kysely";
import { readChatExecutionDefault } from "./execution-defaults.js";
import { z } from "zod/v4";
import { bootstrapChatDatabase, type ChatDatabase, type ChatRunsTable, type ChatsTable } from "./database.js";
import type { OwnerCollaborationDatabase } from "../collaboration/database.js";
import { ChatDetailRepository, type ChatDetailPage } from "./detail-repository.js";
import {
  ChatBusyError,
  ChatConflictError,
  ChatNotFoundError,
  ChatProviderInstanceLockedError,
  ChatRunNotAcknowledgeableError,
} from "./errors.js";
import {
  asIso,
  jsonb,
  messageAttribution,
  messageSearchText,
  parseJson,
  toActivities,
  toChatRecord,
  toLegacyImport,
  toMessage,
  toMigration,
  toOutbox,
  toRun,
  toTurn,
  nextRunActivityWriteSeq, notRewoundChatMessage, notTeamDiscussionPredicate, visibleChatMessagePredicate, visibleChatMessageRef, visibleRunActivityPredicate, visibleRunEventColumns, visibleRunPredicate,
  withChatFollowUpSuggestion,
  type ChatExport,
  type ChatLegacyImportRecord,
  type ChatMigrationRecord,
  type ChatOutboxEvent,
  type ChatOutboxEventType,
  type ChatOwner,
  type ChatRecord,
} from "./records.js";
import { ChatRunLifecycleRepository } from "./run-lifecycle-repository.js";
import { ChatRecoveredArtifactRepository } from "./recovered-artifact-repository.js";
import {
  reconcileProviderBindings,
  type ProviderBindingReconciliationResult,
} from "./provider-binding-reconciliation.js";
import {
  ChatQueueRepository,
  type EnqueueQueuedTurnInput,
  type EnqueuedQueuedTurn,
  type CancelQueuedTurnInput,
  type ReorderQueuedTurnsInput,
  type UpdateQueuedTurnInput,
  type ClaimNextQueuedTurnInput,
  type ClaimedQueuedTurn,
  type EnqueueSharedQueuedTurnInput,
  type EnqueuedSharedQueuedTurn,
  type SharedQueuedTurn,
  type SharedAiCapability,
  type SharedAiCapabilityProjection,
  type CanonicalSharedProviderAuthority,
  type SharedProviderAuthorityResolver,
} from "./queue-repository.js";
import {
  ChatSteeringRepository,
  type BeginSteerInput,
  type BegunSteer,
  type BeginQueuedTurnSteerInput,
  type BegunQueuedTurnSteer,
} from "./steering-repository.js";
import {
  ChatOutboxDelivery,
  type ChatOutboxSink,
} from "./outbox-delivery.js";

export type { ChatOutboxSink } from "./outbox-delivery.js";

export {
  ChatBusyError,
  ChatConflictError,
  ChatNotFoundError,
  ChatProviderInstanceLockedError,
  ChatRunNotAcknowledgeableError,
  ChatRunNotActiveError,
} from "./errors.js";
export type { ChatDetailPage } from "./detail-repository.js";
export type {
  EnqueueQueuedTurnInput,
  EnqueuedQueuedTurn,
  CancelQueuedTurnInput,
  ReorderQueuedTurnsInput,
  ClaimNextQueuedTurnInput,
  ClaimedQueuedTurn,
  EnqueueSharedQueuedTurnInput,
  EnqueuedSharedQueuedTurn,
  SharedQueuedTurn,
  SharedAiCapability,
  SharedAiCapabilityProjection,
  CanonicalSharedProviderAuthority,
  SharedProviderAuthorityResolver,
} from "./queue-repository.js";
export { SharedChatQueueError } from "./queue-repository.js";
export type { BeginSteerInput, BegunSteer } from "./steering-repository.js";

type Executor = Kysely<ChatDatabase> | Transaction<ChatDatabase>;
const ACTIVE_RUNS = ["accepted", "running", "waiting_for_approval", "waiting_for_input"] as const;
const SAFE_INTERNAL_REF = z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);
const encoded = new TextEncoder();

export interface CreateChatInput {
  id: string;
  clientRequestId: string;
  title: string;
  projectId?: string;
  currentSelection?: CanonicalChatModelSelection;
  /** Server-only: the worktree turns without a root run in (see execution-defaults.ts). Requires `projectId`. */
  defaultWorktreeId?: string;
  /** Server-only: the board's task seed for a project chat, passed to the project chat hook. */
  ticket?: unknown;
}

export interface UpdateChatInput {
  baseRevision: number;
  title?: string;
  projectId?: string | null;
  lifecycle?: "active" | "archived";
  currentSelection?: CanonicalChatModelSelection;
}

export interface AdmitTurnInput {
  requestHash?: string;
  chatId: string;
  baseRevision: number;
  message: CanonicalChatMessage;
  turn: CanonicalChatTurn;
  run: CanonicalChatRun;
  adapterState?: ResumedAdapterState;
  /** Server-proven account and this gateway's runtime slot, recorded once on the run. */
  runSnapshot?: { accountRef: string | null; runtimeSlot: string | null };
}

/** The resumed native session copied onto the admitted run, and the run whose checkpoint it came from. */
export interface ResumedAdapterState { schemaVersion: number; state: unknown; sourceRunId: string }

export interface AdmittedTurn {
  chat: ChatRecord;
  message: CanonicalChatMessage;
  turn: CanonicalChatTurn;
  run: CanonicalChatRun;
  alreadyAccepted: boolean;
}

export interface AdmitRetryInput {
  chatId: string;
  turnId: string;
  clientRequestId: string;
  baseRevision: number;
  run: CanonicalChatRun;
  adapterState?: ResumedAdapterState;
}

export interface AdmittedRun {
  chat: ChatRecord;
  turn: CanonicalChatTurn;
  run: CanonicalChatRun;
  alreadyAccepted: boolean;
}

export interface ChatTurnRunContext {
  chat: ChatRecord;
  message: CanonicalChatMessage;
  userMessages: CanonicalChatMessage[];
  turn: CanonicalChatTurn;
  latestRun: CanonicalChatRun;
  /** Scope of the queue claim that produced this active run, when read for recovery. */
  sharedScopeId?: string;
  /** Earlier releases could retain Team discussion in a private Retry snapshot. */
  rebuildPrivateHistory?: true;
}

export interface SharedPendingApproval {
  approvalId: string;
  runId: string;
  requestId: string;
  title: string;
  risk: "low" | "medium" | "high";
  allowedDecisions: Array<"approve" | "approve_for_session" | "decline" | "cancel">;
}

export interface ChatListCursor {
  activityAt: string;
  chatId: string;
}

export interface ChatListPage {
  items: ChatRecord[];
  nextCursor?: ChatListCursor;
}

function validateOwner(owner: ChatOwner): ChatOwner {
  return CanonicalOwnerScopeSchema.parse(owner);
}

function requireSafeRef(value: string): string {
  return SAFE_INTERNAL_REF.parse(value);
}

function postgresUniqueConstraint(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)
    || (error as { code?: unknown }).code !== "23505") return null;
  const constraint = "constraint" in error ? (error as { constraint?: unknown }).constraint : undefined;
  return typeof constraint === "string" ? constraint : "";
}

function preview(message: CanonicalChatMessage): string | null {
  const text = message.parts.find((part) => part.type === "text");
  return text?.type === "text" ? text.text.slice(0, 280) : null;
}

function activeRunQuery(executor: Executor, chatId: string) {
  return executor.selectFrom("chat_runs").selectAll()
    .where("chat_id", "=", chatId)
    .where("status", "in", [...ACTIVE_RUNS])
    .executeTakeFirst();
}

function userStateQuery(executor: Executor, owner: ChatOwner, chatId: string) {
  return executor.selectFrom("chat_user_state").selectAll()
    .where("chat_id", "=", chatId)
    .where("principal_id", "=", owner.ownerId)
    .executeTakeFirst();
}

function latestSuccessfulCompletionQuery(executor: Executor, chatId: string) {
  return executor.selectFrom("chat_runs")
    .select(["id", "completed_at"])
    .where("chat_id", "=", chatId)
    .where("status", "=", "completed")
    .where("outcome", "=", "completed")
    .where("completed_at", "is not", null)
    .orderBy("completed_at", "desc")
    .orderBy("created_at", "desc")
    .orderBy("id", "desc")
    .executeTakeFirst();
}

function toUserState(row: {
  read_through_seq: number;
  pinned: boolean;
  muted: boolean;
}): CanonicalChatUserState {
  return {
    readThroughSeq: Number(row.read_through_seq),
    pinned: row.pinned,
    muted: row.muted,
  };
}

async function insertOutbox(
  executor: Executor,
  owner: ChatOwner,
  chatId: string,
  revision: number,
  eventType: ChatOutboxEventType,
  payload: Record<string, unknown> = {},
  revisionRunId = typeof payload.runId === "string" ? payload.runId : null,
): Promise<ChatOutboxEvent> {
  const row = await executor.insertInto("chat_outbox").values({
    owner_type: owner.type,
    owner_id: owner.ownerId,
    chat_id: chatId,
    revision,
    event_type: eventType,
    revision_run_id: revisionRunId,
    payload: jsonb(payload),
  }).returningAll().executeTakeFirstOrThrow();
  return toOutbox(row);
}

async function selectOwnedChat(
  executor: Executor,
  owner: ChatOwner,
  chatId: string,
  lock = false,
): Promise<Selectable<ChatsTable> | undefined> {
  let query = executor.selectFrom("chats").selectAll()
    .where("id", "=", chatId)
    .where("owner_type", "=", owner.type)
    .where("owner_id", "=", owner.ownerId);
  if (lock) query = query.forUpdate();
  return query.executeTakeFirst();
}

async function hydrateRecord(
  executor: Executor,
  owner: ChatOwner,
  chatId: string,
  collaborationProjection?: CanonicalChatCollaboration,
): Promise<ChatRecord | null> {
  const row = await selectOwnedChat(executor, owner, chatId);
  if (!row) return null;
  return toPrincipalRecord(executor, owner, row, collaborationProjection);
}

async function toPrincipalRecord(
  executor: Executor,
  owner: ChatOwner,
  row: Selectable<ChatsTable>,
  collaborationProjection?: CanonicalChatCollaboration,
  knownImportSource?: ChatRecord["importSource"] | null,
): Promise<ChatRecord> {
  const importSource = knownImportSource === undefined ? await readChatImportSource(executor, owner, row.id) : knownImportSource;
  const internalScopeId = collaborationProjection ? undefined : sharedBindingScopeId(row.collaboration);
  const [activeRun, userState, latestSuccessfulCompletion, internalProjection] = await Promise.all([
    activeRunQuery(executor, row.id),
    userStateQuery(executor, owner, row.id),
    latestSuccessfulCompletionQuery(executor, row.id),
    !collaborationProjection && (internalScopeId || row.project_id)
      ? ownerSharedProjection(executor, owner, internalScopeId, row.id, row.project_id) : undefined,
  ]);
  const effectiveProjection = collaborationProjection ?? internalProjection;
  const providerConsistentRow = await projectPersonalProviderSelection(executor, row);
  const record = toChatRecord(
    effectiveProjection
      ? { ...providerConsistentRow, collaboration: JSON.stringify(effectiveProjection) }
      : providerConsistentRow,
    activeRun,
    userState ? toUserState(userState) : undefined,
    latestSuccessfulCompletion,
    userState?.attention_acknowledged_at,
  );
  return { ...record,
    ...(importSource ? { importSource } : {}),
    ...(record.chat.lastMessagePreview
      ? { chat: { ...record.chat, lastMessagePreview: effectiveProjection?.mode === "shared"
        ? redactSharedAssistantText(record.chat.lastMessagePreview)
        : redactAssistantCredentials(record.chat.lastMessagePreview) } }
      : {}),
    readState: await projectChatReadState(executor, owner, row.id),
  };
}

/**
 * The immutable binding is authoritative for an ordinary Chat. Older or stale
 * metadata can disagree with it, so read the accepted binding Run rather than
 * returning a self-contradictory canonical record. Shared Chat reconciliation
 * is owned by the collaboration lifecycle and deliberately remains untouched.
 */
async function projectPersonalProviderSelection(
  executor: Executor,
  row: Selectable<ChatsTable>,
): Promise<Selectable<ChatsTable>> {
  if (row.collaboration !== null || !row.bound_driver_kind || !row.bound_instance_id || !row.bound_at_turn_id) {
    return row;
  }
  const currentSelection = row.current_selection === null
    ? undefined
    : CanonicalChatModelSelectionSchema.safeParse(parseJson(row.current_selection)).data;
  if (currentSelection?.instanceId === row.bound_instance_id) return row;
  const bindingRun = await executor.selectFrom("chat_runs")
    .select(["selection", "driver_kind", "instance_id"])
    .where("chat_id", "=", row.id)
    .where("turn_id", "=", row.bound_at_turn_id)
    .where("driver_kind", "=", row.bound_driver_kind)
    .where("instance_id", "=", row.bound_instance_id)
    .orderBy("attempt", "asc")
    .executeTakeFirst();
  if (!bindingRun) return row;
  const bindingSelection = CanonicalChatModelSelectionSchema.safeParse(parseJson(bindingRun.selection)).data;
  if (bindingSelection?.instanceId !== row.bound_instance_id) return row;
  return { ...row, current_selection: bindingRun.selection };
}


async function hydrateAdmission(
  executor: Executor,
  owner: ChatOwner,
  existingTurn: CanonicalChatTurn,
): Promise<AdmittedTurn> {
  const [chat, messageRow, runRow] = await Promise.all([
    hydrateRecord(executor, owner, existingTurn.chatId),
    executor.selectFrom("chat_messages").selectAll().where("id", "=", existingTurn.inputMessageId).executeTakeFirst(),
    executor.selectFrom("chat_runs").selectAll().where("turn_id", "=", existingTurn.id).orderBy("attempt", "asc").executeTakeFirst(),
  ]);
  if (!chat || !messageRow || !runRow) throw new ChatNotFoundError(existingTurn.chatId);
  return {
    chat,
    message: toMessage(messageRow),
    turn: existingTurn,
    run: toRun(runRow),
    alreadyAccepted: true,
  };
}

export interface ChatRepositoryOptions extends ChatCreationOptions {
  assistantDeltaWrites?: AssistantDeltaWriteHook;
  activityWrites?: ChatActivityWriteHook;
  contextWrites?: ChatContextWriteHook;
  /** Server-only pilot boundary: persist notifications without copied chat content. */
  contentProjectionMode?: ChatContentProjectionMode;
}

/** Prepares a project chat's first turn; returns text for the agent to read before the message, or null. */
export type FirstTurnPreparer = (owner: ChatOwner, chatId: string, options: { worktree: boolean }) => Promise<string | null>;

export class ChatRepository {
  readonly kysely: Kysely<ChatDatabase>;
  private readonly transactionScoped: boolean;
  private readonly detail: ChatDetailRepository;
  private readonly runLifecycle: ChatRunLifecycleRepository;
  private readonly recoveredArtifacts: ChatRecoveredArtifactRepository;
  private readonly queue: ChatQueueRepository;
  private readonly steering: ChatSteeringRepository;
  private readonly outboxDelivery: ChatOutboxDelivery;
  private projectChatHook: ProjectChatHook | null = null;
  private firstTurnPreparer: FirstTurnPreparer | null = null;

  /**
   * Installed by the project board: gives a task chat its worktree before its first turn picks a root
   * (only when `worktree` is true), and returns the task's brief for that turn, or null.
   */
  setFirstTurnPreparer(prepare: FirstTurnPreparer | null): void {
    this.firstTurnPreparer = prepare;
  }

  async prepareFirstTurn(owner: ChatOwner, chatId: string, options: { worktree: boolean }): Promise<string | null> {
    return await this.firstTurnPreparer?.(owner, chatId, options) ?? null;
  }

  /** Installed by the project board at startup; runs inside every project chat write (spec 2699). */
  setProjectChatHook(hook: ProjectChatHook | null): void {
    this.projectChatHook = hook;
  }

  async canAccessProject(owner: ChatOwner, projectId: string): Promise<boolean> {
    return this.projectChatHook?.canAccessProject?.(owner, projectId) ?? false;
  }

  /**
   * Chat writes made outside this repository (the collaboration lifecycle) report them here, in
   * their transaction, so the project board sees them as it sees this repository's own writes.
   */
  async projectChatUpdated(owner: ChatOwner, before: Selectable<ChatsTable>, after: Selectable<ChatsTable>): Promise<void> {
    if (!this.projectChatHook) return;
    const previous = projectChatSnapshot(before);
    const next = projectChatSnapshot(after);
    if (projectChatChanged(previous, next)) await this.projectChatHook.updated(this.kysely, owner, previous, next);
  }

  /** A chat about to be deleted by a write outside this repository (see `projectChatUpdated`). */
  async projectChatDeleted(owner: ChatOwner, chatId: string): Promise<void> {
    await this.projectChatHook?.deleted(this.kysely, owner, chatId);
  }

  /** Installed by the collaboration runtime before accepting shared requests. */
  setSharedAuthorizer(authorize: import("../collaboration/shared-chat-authority.js").SharedChatAuthorizer): void {
    this.queue.setSharedAuthorizer(authorize);
  }

  /** Installed with the shared runtime so queued project work can revalidate its exact owner route. */
  setSharedProviderAuthorityResolver(resolve: SharedProviderAuthorityResolver): void {
    this.queue.setSharedProviderAuthorityResolver(resolve);
  }

  constructor(
    dialectOrKysely: Dialect | Kysely<ChatDatabase>,
    transactionScoped = false,
    outboxDelivery?: ChatOutboxDelivery,
    private readonly repositoryOptions: ChatRepositoryOptions = {},
  ) {
    this.kysely = dialectOrKysely instanceof Kysely
      ? dialectOrKysely
      : new Kysely<ChatDatabase>({ dialect: dialectOrKysely });
    this.transactionScoped = transactionScoped;
    this.repositoryOptions = Object.freeze({ ...repositoryOptions });
    this.outboxDelivery = outboxDelivery ?? new ChatOutboxDelivery();
    this.detail = new ChatDetailRepository(this.kysely, hydrateRecord.bind(null, this.kysely));
    this.runLifecycle = new ChatRunLifecycleRepository(
      this.kysely,
      (fn, check) => this.transact(fn, check),
      (executor, owner, chatId, revision, eventType, payload) => this.appendOutbox(
        executor,
        owner,
        chatId,
        revision,
        eventType,
        payload,
      ),
      this.repositoryOptions.assistantDeltaWrites,
      this.repositoryOptions.activityWrites,
    );
    this.recoveredArtifacts = new ChatRecoveredArtifactRepository(
      this.kysely,
      (fn) => this.transact(fn),
      (executor, owner, chatId, revision, eventType, payload) => this.appendOutbox(
        executor, owner, chatId, revision, eventType, payload,
      ),
    );
    this.queue = new ChatQueueRepository(
      this.kysely,
      (fn) => this.transact(fn),
      (executor, owner, chatId, revision, eventType, payload) => this.appendOutbox(
        executor,
        owner,
        chatId,
        revision,
        eventType,
        payload,
      ),
    );
    this.steering = new ChatSteeringRepository(
      (fn) => this.transact(fn),
      (executor, owner, chatId, revision, eventType, payload) => this.appendOutbox(
        executor,
        owner,
        chatId,
        revision,
        eventType,
        payload,
      ),
    );
  }

  async ownsAttachmentPath(ownerInput: ChatOwner, pathInput: string): Promise<boolean> {
    const owner = validateOwner(ownerInput);
    const parsedPath = z.string().regex(
      /^data\/chat-artifacts\/codex\/sha256\/[a-f0-9]{64}\.[a-z0-9]{1,10}$/,
    ).safeParse(pathInput);
    if (!parsedPath.success) return false;
    const path = parsedPath.data;
    const row = await this.kysely
      .selectFrom("chat_attachments as attachment")
      .innerJoin("chats as chat", "chat.id", "attachment.chat_id")
      .select("attachment.id")
      .where("chat.owner_type", "=", owner.type)
      .where("chat.owner_id", "=", owner.ownerId)
      .where("attachment.owner_reference", "=", path)
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  }

  async bootstrap(): Promise<void> {
    await bootstrapChatDatabase(this.kysely);
    await this.reconcileProviderBindings();
  }

  async reconcileProviderBindings(): Promise<ProviderBindingReconciliationResult> {
    return reconcileProviderBindings(this.kysely);
  }

  async release(): Promise<void> {
    this.outboxDelivery.release();
    // The Gateway owns and closes the shared Kysely instance after Chat drains.
  }

  registerOutboxSink(sink: ChatOutboxSink): { dispose(): void } {
    return this.outboxDelivery.registerSink(sink);
  }

  /** A committed-event observer beside the event-stream sink (see ChatOutboxDelivery.addObserver). */
  addOutboxObserver(observer: ChatOutboxSink): { dispose(): void } {
    return this.outboxDelivery.addObserver(observer);
  }

  /** Deliver an event written by another owner-database transaction after its commit. */
  publishCommittedExternalOutbox(owner: ChatOwner, event: ChatOutboxEvent): void {
    this.outboxDelivery.flush([{ owner, event: this.repositoryOptions.contentProjectionMode === "metadata-only"
      ? metadataOnlyOutboxEvent(event) : event }]);
  }

  /** Server-only context admission uses the same owning transaction and commit release ledger as mutations. */
  readonly withContextTransaction: import('./assistant-delta-repository.js').AssistantDeltaTransact =
    (work, beforeRelease) => this.transact(work, beforeRelease);

  /** Run `fn` with a repository bound to one transaction; events go out after it commits. */
  async withTransaction<T>(fn: (repository: ChatRepository) => Promise<T>): Promise<T> {
    return this.transact((trx) => {
      const scoped = new ChatRepository(trx, true, this.outboxDelivery, this.repositoryOptions);
      scoped.projectChatHook = this.projectChatHook;
      return fn(scoped);
    });
  }

  /** Known setup transitions append within the same owner-database transaction. */
  async appendProjectSetupMessages(owner: ChatOwner, chatId: string, entries: SetupTranscriptMessage[]): Promise<string | undefined> {
    return this.transact(trx => appendProjectSetupTranscript(trx, owner, chatId, entries,
      (revision, content) => this.appendOutbox(trx, owner, chatId, revision, "chat.updated", {}, undefined, content)));
  }

  /** Server-only source projection, committed independently of canonical target work. */
  async appendRoutineReceipt(ownerId: string, input: AppendRoutineReceiptInput) {
    return this.transact(trx => appendRoutineReceiptWithin(trx, ownerId, input,
      (executor, owner, revision, message) => this.appendOutbox(
        executor, owner, message.chatId, revision, "chat.updated", { messageId: message.id, seq: message.seq }, undefined, { messages: [message] },
      )));
  }

  async appendOutboxEvent(
    ownerInput: ChatOwner,
    chatId: string,
    revision: number,
    eventType: ChatOutboxEventType,
    payload: Record<string, unknown> = {},
    collaborationProjection?: CanonicalChatCollaboration,
  ): Promise<void> {
    const owner = validateOwner(ownerInput);
    CanonicalChatIdSchema.parse(chatId);
    z.number().int().nonnegative().parse(revision);
    await this.transact((trx) => this.appendOutbox(
      trx,
      owner,
      chatId,
      revision,
      eventType,
      payload,
      collaborationProjection,
    ));
  }

  private async transact<T>(fn: (trx: Executor) => Promise<T>, beforeRelease?: Parameters<AssistantDeltaTransact>[1]): Promise<T> {
    if (this.transactionScoped) {
      if (beforeRelease) this.outboxDelivery.beforeRelease(this.kysely, beforeRelease);
      return fn(this.kysely);
    }
    let executor: Executor | undefined;
    try {
      const result = await this.kysely.transaction().execute(async (trx) => {
        executor = trx;
        const batch = this.outboxDelivery.begin(trx);
        if (beforeRelease) this.outboxDelivery.beforeRelease(trx, beforeRelease);
        const value = await fn(trx);
        this.outboxDelivery.seal(trx);
        return { value, batch };
      });
      this.outboxDelivery.commit(result.batch);
      return result.value;
    } finally {
      if (executor) this.outboxDelivery.end(executor);
    }
  }

  private async appendOutbox(
    executor: Executor,
    owner: ChatOwner,
    chatId: string,
    revision: number,
    eventType: ChatOutboxEventType,
    { followUpSuggestion, ...payload }: Record<string, unknown> = {},
    collaborationProjection?: CanonicalChatCollaboration,
    committedContent?: Pick<CanonicalChatContent, "messages" | "turns">,
  ): Promise<void> {
    const metadataOnly = this.repositoryOptions.contentProjectionMode === "metadata-only";
    if (eventType === "chat.memory.remembered") {
      const notice = CanonicalChatMemoryRememberedPayloadSchema.parse(payload);
      if (notice.chatId !== chatId) throw new Error("Chat memory notice identity mismatch");
      const event = await insertOutbox(executor, owner, chatId, revision, eventType, notice);
      this.outboxDelivery.capture(executor, { owner, event });
      return;
    }
    if (typeof payload.runId === "string") {
      const queuedRun = await executor.selectFrom("chat_queued_turns")
        .select("collaboration_scope_id")
        .where("claimed_run_id", "=", payload.runId)
        .where("chat_id", "=", chatId)
        .executeTakeFirst();
      if (queuedRun?.collaboration_scope_id) {
        const collaborationExecutor = executor as unknown as Kysely<OwnerCollaborationDatabase>;
        const sharedRun = await collaborationExecutor.selectFrom("collaboration_scopes")
          .select([
            "id as scope_id",
            "authority_generation",
          ])
          .where("id", "=", queuedRun.collaboration_scope_id)
          .where("lifecycle", "=", "shared")
          .executeTakeFirst();
        if (sharedRun) {
          const latest = await collaborationExecutor.selectFrom("collaboration_events")
            .select(({ fn }) => fn.max<number>("scope_seq").as("scope_seq"))
            .where("scope_id", "=", sharedRun.scope_id)
            .executeTakeFirst();
          const metadata = metadataOnly ? {} : (() => {
            const { messageDelta: _delta, failureDiagnostic: _diagnostic, ...value } = payload;
            return value;
          })();
          await collaborationExecutor.insertInto("collaboration_events").values({
            scope_id: sharedRun.scope_id,
            scope_seq: Number(latest?.scope_seq ?? 0) + 1,
            event_id: randomUUID(),
            resource_kind: "chat",
            resource_id: chatId,
            revision,
            authority_generation: Number(sharedRun.authority_generation),
            event_type: eventType,
            payload: jsonb(metadata),
          }).execute();
          return;
        }
      }
    }
    if (metadataOnly) {
      // Keep the internal revision attribution while stripping the public payload.
      const event = await insertOutbox(executor, owner, chatId, revision, eventType, {},
        typeof payload.runId === "string" ? payload.runId : null);
      this.outboxDelivery.capture(executor, { owner, event });
      return;
    }
    const getRecord = (projectionOwner: ChatOwner, projectionChatId: string) =>
      hydrateRecord(executor, projectionOwner, projectionChatId, collaborationProjection);
    let captured: CanonicalChatContent | undefined;
    if (committedContent) {
      // Deterministic Chat appends have no Run to drive ordinary content capture.
      const record = await getRecord(owner, chatId);
      if (record) captured = CanonicalChatContentSchema.parse({ record, ...committedContent });
    } else {
      captured = await captureChatContent(executor, owner, chatId, eventType, payload, getRecord);
    }
    const streamContent = captured && new TextEncoder().encode(JSON.stringify(captured)).byteLength < 512 * 1024 - 2048
      ? captured : undefined;
    const failureTelemetry = captureChatFailureMetadata(eventType, captured, payload.runId, payload.failureDiagnostic);
    const { messageDelta: _delta, activityIds: _activities, removedActivityIds: _removed, ...metadata } = payload;
    const event = await insertOutbox(executor, owner, chatId, revision, eventType, {
      ...metadata, ...(streamContent ? { streamContent } : {}),
      ...(failureTelemetry ? { failureTelemetry } : {}),
    });
    const draft = eventType === "run.completed" && followUpSuggestion !== undefined
      ? z.object({ messageId: CanonicalChatMessageIdSchema, text: ChatFollowUpSuggestionPartSchema.shape.text }).safeParse(followUpSuggestion)
      : undefined;
    // Replay already refetches via current owner authorization. Only the
    // post-commit live frame needs the draft in its in-memory snapshot.
    const liveContent = draft?.success && streamContent?.messages ? {
      ...streamContent,
      messages: streamContent.messages.map(message => message.id === draft.data.messageId
        ? withChatFollowUpSuggestion(message, draft.data.text) : message),
    } : undefined;
    this.outboxDelivery.capture(executor, { owner, event: liveContent
      ? { ...event, payload: { ...event.payload, streamContent: liveContent } } : event });
  }

  async create(ownerInput: ChatOwner, input: CreateChatInput): Promise<ChatRecord> {
    return createChat({
      transact: (fn) => this.transact(fn), hydrateRecord, toPrincipalRecord,
      appendOutbox: (tx, owner, chatId, revision, event) => this.appendOutbox(tx, owner, chatId, revision, event),
      ...this.repositoryOptions,
      projectChatHook: this.projectChatHook,
    }, ownerInput, input);
  }

  async get(ownerInput: ChatOwner, chatId: string): Promise<ChatRecord | null> {
    const owner = validateOwner(ownerInput);
    CanonicalChatIdSchema.parse(chatId);
    return hydrateRecord(this.kysely, owner, chatId);
  }

  /** The worktree a turn without a root runs in, while the Chat still belongs to its Project. */
  async getExecutionDefault(ownerInput: ChatOwner, chatId: string): Promise<{ projectId: string; worktreeId: string } | null> {
    return readChatExecutionDefault(this.kysely, validateOwner(ownerInput), CanonicalChatIdSchema.parse(chatId));
  }

  async getTerminalBinding(
    ownerInput: ChatOwner,
    chatId: string,
    sessionId: string,
  ): Promise<{ sessionCreatedAt: string | null } | null> {
    const owner = validateOwner(ownerInput);
    const parsedChatId = CanonicalChatIdSchema.parse(chatId);
    const parsedSessionId = TerminalSessionIdSchema.parse(sessionId);
    const durableMatch = await this.kysely.selectFrom("chat_terminal_bindings")
      .innerJoin("chats", "chats.id", "chat_terminal_bindings.chat_id")
      .select("chat_terminal_bindings.session_created_at")
      .where("chats.owner_type", "=", owner.type)
      .where("chats.owner_id", "=", owner.ownerId)
      .where("chat_terminal_bindings.chat_id", "=", parsedChatId)
      .where("chat_terminal_bindings.session_id", "=", parsedSessionId)
      .executeTakeFirst();
    return durableMatch
      ? { sessionCreatedAt: durableMatch.session_created_at }
      : null;
  }

  async getChatForTerminalBinding(
    ownerInput: ChatOwner,
    chatId: string,
  ): Promise<{ projectId?: string } | null> {
    const owner = validateOwner(ownerInput);
    const parsedChatId = CanonicalChatIdSchema.parse(chatId);
    const chat = await this.kysely.selectFrom("chats")
      .select("project_id")
      .where("id", "=", parsedChatId)
      .where("owner_type", "=", owner.type)
      .where("owner_id", "=", owner.ownerId)
      .executeTakeFirst();
    if (!chat) return null;
    return chat.project_id ? { projectId: chat.project_id } : {};
  }

  async getLatestRunForTerminalBinding(
    ownerInput: ChatOwner,
    chatId: string,
  ): Promise<Pick<CanonicalChatRun, "id" | "executionRoot"> | null> {
    const owner = validateOwner(ownerInput);
    const parsedChatId = CanonicalChatIdSchema.parse(chatId);
    const row = await this.kysely.selectFrom("chat_runs")
      .innerJoin("chats", "chats.id", "chat_runs.chat_id")
      .selectAll("chat_runs")
      .where("chats.owner_type", "=", owner.type)
      .where("chats.owner_id", "=", owner.ownerId)
      .where("chat_runs.chat_id", "=", parsedChatId)
      .orderBy("chat_runs.created_at", "desc")
      .limit(1)
      .executeTakeFirst();
    if (!row) return null;
    const run = toRun(row);
    return { id: run.id, ...(run.executionRoot ? { executionRoot: run.executionRoot } : {}) };
  }

  async bindTerminalSession(ownerInput: ChatOwner, input: {
    chatId: string;
    runId?: string;
    sessionId: string;
    sessionCreatedAt: string;
  }): Promise<boolean> {
    const owner = validateOwner(ownerInput);
    const chatId = CanonicalChatIdSchema.parse(input.chatId);
    const runId = input.runId === undefined ? undefined : requireSafeRef(input.runId);
    const sessionId = TerminalSessionIdSchema.parse(input.sessionId);
    const sessionCreatedAt = z.iso.datetime().parse(input.sessionCreatedAt);
    const activityId = runId ? `activity_${randomUUID()}` : undefined;
    const content = async (trx: Executor) => {
      const chat = await selectOwnedChat(trx, owner, chatId, true);
      if (!chat) throw new ChatNotFoundError(chatId);
      if (runId) {
        const run = await trx.selectFrom("chat_runs").select("id")
          .where("id", "=", runId)
          .where("chat_id", "=", chatId)
          .executeTakeFirst();
        if (!run) throw new ChatNotFoundError(chatId);
      }
      const occurredAt = new Date().toISOString();
      const binding = await trx.insertInto("chat_terminal_bindings").values({
        chat_id: chatId,
        session_id: sessionId,
        session_created_at: sessionCreatedAt,
        run_id: runId ?? null,
        bound_at: occurredAt,
      }).onConflict((conflict) => conflict.columns(["chat_id", "session_id"]).doUpdateSet({
        session_created_at: sessionCreatedAt,
        run_id: runId ?? null,
        bound_at: occurredAt,
      }).where(sql<boolean>`chat_terminal_bindings.session_created_at IS DISTINCT FROM ${sessionCreatedAt}`))
        .returning("session_id")
        .executeTakeFirst();
      if (!binding) return false;
      if (runId) {
        const activity = CanonicalChatRunActivitySchema.parse({
          id: activityId,
          chatId,
          runId,
          occurredAt,
          type: "terminal.bound",
          terminalSessionId: sessionId,
          terminalSessionCreatedAt: sessionCreatedAt,
        });
        const latestSequence = await trx.selectFrom("chat_run_events")
          .select(({ fn }) => fn.max("run_seq").as("sequence"))
          .where("run_id", "=", runId)
          .executeTakeFirst();
        const sequence = Number(latestSequence?.sequence ?? 0) + 1;
        const sequenced = CanonicalChatRunActivitySchema.parse({ ...activity, sequence });
        await trx.insertInto("chat_run_events").values({
          id: sequenced.id,
          chat_id: chatId,
          run_id: runId,
          run_seq: sequence,
          write_seq: nextRunActivityWriteSeq(runId),
          event: jsonb(sequenced),
          occurred_at: occurredAt,
        }).execute();
      }
      const revision = Number(chat.revision) + 1;
      await trx.updateTable("chats").set({ revision, updated_at: sql`now()` })
        .where("id", "=", chatId)
        .execute();
      await this.appendOutbox(
        trx,
        owner,
        chatId,
        revision,
        runId ? "run.activity" : "chat.terminal_bound",
        runId ? { runId } : { terminalSessionId: sessionId },
      );
      return true;
    };
    return this.repositoryOptions.activityWrites && runId && activityId
      ? this.repositoryOptions.activityWrites.write({ owner, chatId, runId, activityIds: [activityId] }, (fn, check) => this.transact(fn, check), content)
      : this.transact(content);
  }

  async listBoundTerminalSessionIds(
    ownerInput: ChatOwner,
    sessionIds: readonly string[],
  ): Promise<string[]> {
    const owner = validateOwner(ownerInput);
    const parsedIds = z.array(TerminalSessionIdSchema).max(100).parse(sessionIds);
    if (parsedIds.length === 0) return [];
    const [durableRows, legacyRows] = await Promise.all([
      this.kysely.selectFrom("chat_terminal_bindings")
        .innerJoin("chats", "chats.id", "chat_terminal_bindings.chat_id")
        .select("chat_terminal_bindings.session_id")
        .distinct()
        .where("chats.owner_type", "=", owner.type)
        .where("chats.owner_id", "=", owner.ownerId)
        .where("chat_terminal_bindings.session_id", "in", parsedIds)
        .execute(),
      this.kysely.selectFrom("chat_run_events")
        .innerJoin("chats", "chats.id", "chat_run_events.chat_id")
        .select(sql<string>`chat_run_events.event ->> 'terminalSessionId'`.as("session_id"))
        .distinct()
        .where("chats.owner_type", "=", owner.type)
        .where("chats.owner_id", "=", owner.ownerId)
        .where(sql<boolean>`chat_run_events.event ->> 'type' = 'terminal.bound'`)
        .where(sql<string>`chat_run_events.event ->> 'terminalSessionId'`, "in", parsedIds)
        .execute(),
    ]);
    const bound = new Set([
      ...durableRows.map((row) => row.session_id),
      ...legacyRows.map((row) => row.session_id),
    ]);
    return parsedIds.filter((sessionId) => bound.has(sessionId));
  }

  private metadataDependencies() {
    return {
      kysely: this.kysely,
      transact: <T>(fn: (trx: Executor) => Promise<T>) => this.transact(fn),
      selectOwnedChat, toPrincipalRecord, activeRunQuery,
      appendOutbox: this.appendOutbox.bind(this),
      projectChatHook: this.projectChatHook,
    };
  }

  async list(owner: ChatOwner, input: { unreadOnly?: boolean; limit: number; lifecycle?: "active" | "archived"; projectId?: string | null; cursor?: ChatListCursor }): Promise<ChatListPage> {
    return listChats(this.metadataDependencies(), owner, input);
  }

  async update(owner: ChatOwner, chatId: string, input: UpdateChatInput): Promise<ChatRecord> {
    return updateChat(this.metadataDependencies(), owner, chatId, input);
  }

  async archiveProjectChats(ownerInput: ChatOwner, projectIdInput: string): Promise<{
    archivedIds: string[]; archived: Array<{ chatId: string; revision: number }>;
    skippedIds: string[]; archivedCount: number; skippedCount: number;
  }> {
    return archiveProjectChats(this.metadataDependencies(), ownerInput, projectIdInput);
  }

  async rename(owner: ChatOwner, chatId: string, input: CanonicalUpdateChatTitleRequest): Promise<ChatRecord> {
    return renameChat(this.metadataDependencies(), owner, chatId, input);
  }

  async updateGeneratedTitle(owner: ChatOwner, chatId: string, input: CanonicalUpdateChatTitleRequest): Promise<ChatRecord> {
    return renameChat(this.metadataDependencies(), owner, chatId, input, true);
  }

  async updateReadState(ownerInput: ChatOwner, chatId: string, input: CanonicalUpdateChatReadStateRequest): Promise<ChatRecord> {
    const owner = validateOwner(ownerInput);
    CanonicalChatIdSchema.parse(chatId);
    const request = CanonicalUpdateChatReadStateRequestSchema.parse(input);
    return this.transact(async (trx) => {
      const chat = await selectOwnedChat(trx, owner, chatId, true);
      if (!chat) throw new ChatNotFoundError(chatId);
      if (await writeChatReadState(trx, owner, chat, request)) {
        await this.appendOutbox(trx, owner, chatId, Number(chat.revision), "chat.user_state_updated");
      }
      return toPrincipalRecord(trx, owner, chat);
    });
  }

  async updateUserState(
    ownerInput: ChatOwner,
    chatId: string,
    input: { pinned: boolean },
  ): Promise<ChatRecord> {
    const owner = validateOwner(ownerInput);
    CanonicalChatIdSchema.parse(chatId);

    return this.transact(async (trx) => {
      const chat = await selectOwnedChat(trx, owner, chatId);
      if (!chat) throw new ChatNotFoundError(chatId);
      const changedState = await trx.insertInto("chat_user_state").values({
        chat_id: chatId,
        principal_id: owner.ownerId,
        read_through_seq: 0,
        pinned: input.pinned,
        muted: false,
        attention_acknowledged_at: null,
        last_opened_at: null,
      }).onConflict((conflict) => conflict.columns(["chat_id", "principal_id"]).doUpdateSet({
        pinned: input.pinned,
        updated_at: sql`now()`,
      }).where(sql<boolean>`chat_user_state.pinned IS DISTINCT FROM ${input.pinned}`))
        .returningAll().executeTakeFirst();
      if (changedState) {
        await this.appendOutbox(trx, owner, chatId, Number(chat.revision), "chat.user_state_updated", {
          pinned: input.pinned,
        });
      }
      return toPrincipalRecord(trx, owner, chat);
    });
  }

  async acknowledgeCompletion(
    ownerInput: ChatOwner,
    chatId: string,
    runId: string,
  ): Promise<ChatRecord> {
    const owner = validateOwner(ownerInput);
    CanonicalChatIdSchema.parse(chatId);
    const parsedRunId = CanonicalChatRunIdSchema.parse(runId);

    return this.transact(async (trx) => {
      await lockRunCollaborationScope(trx, owner, chatId, parsedRunId);
      const chat = await selectOwnedChat(trx, owner, chatId, true);
      if (!chat) throw new ChatNotFoundError(chatId);
      const completedRun = await trx.selectFrom("chat_runs")
        .select(["id", "status", "outcome", "completed_at"])
        .where("id", "=", parsedRunId)
        .where("chat_id", "=", chatId)
        .executeTakeFirst();
      if (!completedRun) throw new ChatNotFoundError(chatId);
      if (completedRun.status !== "completed"
        || completedRun.outcome !== "completed"
        || completedRun.completed_at === null) {
        throw new ChatRunNotAcknowledgeableError(chatId, parsedRunId);
      }
      const completedAt = asIso(completedRun.completed_at)!;
      const changedState = await trx.insertInto("chat_user_state").values({
        chat_id: chatId,
        principal_id: owner.ownerId,
        read_through_seq: 0,
        pinned: false,
        muted: false,
        attention_acknowledged_at: completedAt,
        last_opened_at: null,
      }).onConflict((conflict) => conflict.columns(["chat_id", "principal_id"]).doUpdateSet({
        attention_acknowledged_at: completedAt,
        updated_at: sql`now()`,
      }).where(sql<boolean>`chat_user_state.attention_acknowledged_at IS NULL
        OR chat_user_state.attention_acknowledged_at < ${completedAt}::timestamptz`))
        .returning("attention_acknowledged_at")
        .executeTakeFirst();
      if (changedState) {
        await this.appendOutbox(trx, owner, chatId, Number(chat.revision), "chat.user_state_updated", {
          runId: parsedRunId,
          completedAt,
        });
      }
      return toPrincipalRecord(trx, owner, chat);
    });
  }

  async findTurnAdmission(owner: ChatOwner, chatId: string, clientRequestId: string, requestHash: string) {
    return findChatTurnAdmission({ transact: (operation) => this.transact(operation), selectOwnedChat,
      toPrincipalRecord }, owner, chatId, clientRequestId, requestHash);
  }

  async findRetryAdmission(owner: ChatOwner, chatId: string, turnId: string, clientRequestId: string) {
    return findChatRetryAdmission({ transact: (operation) => this.transact(operation), selectOwnedChat,
      toPrincipalRecord }, owner, chatId, turnId, clientRequestId);
  }

  private contextMutation<T>(key: ChatContextWriteKey, operation: (scoped: ChatRepository) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const hook = this.repositoryOptions.contextWrites;
    if (!hook) return operation(this);
    return hook.write(key, (fn, check) => this.transact(fn, check), tx => operation(new ChatRepository(tx, true,
      this.outboxDelivery, { ...this.repositoryOptions, contextWrites: undefined })), signal);
  }

  async admitTurn(ownerInput: ChatOwner, input: AdmitTurnInput, signal?: AbortSignal): Promise<AdmittedTurn> {
    if (this.repositoryOptions.contextWrites) {
      ownerInput = validateOwner(ownerInput); input = snapshotContextWriteInput(input);
      return this.contextMutation({ owner: ownerInput, chatId: input.chatId, runIds: [input.run.id], requestId: input.turn.clientRequestId },
        scoped => scoped.admitTurn(ownerInput, input), signal);
    }
    return admitChatTurn({
      transact: (operation) => this.transact(operation),
      appendOutbox: (...args) => this.appendOutbox(...args),
      selectOwnedChat, hydrateAdmission, toPrincipalRecord, activeRunQuery, postgresUniqueConstraint, preview,
    }, ownerInput, input);
  }

  /** Server-only source lookup; the write path revalidates it under the same Chat lock. */
  async getNativeScheduledSource(ownerInput: ChatOwner, chatId: string, sourceValue: NativeScheduledSource): Promise<NativeScheduledSourceRecord | null> {
    const owner = validateOwner(ownerInput);
    const source = NativeScheduledSourceSchema.parse(sourceValue);
    CanonicalChatIdSchema.parse(chatId);
    return this.transact(async trx => {
      const chat = await selectOwnedChat(trx, owner, chatId);
      if (!chat) return null;
      return { chat: await toPrincipalRecord(trx, owner, chat), ...await readNativeScheduledSource(trx, owner, chat, source) };
    });
  }

  /** Read a recoverable run without fabricating a scheduled callback or granting execution. */
  async getClaudeNativeRecoveryCheckpoint(
    ownerInput: ChatOwner,
    chatId: string,
    checkpoint: NativeScheduledCheckpoint,
    { includeHistory = false } = {},
  ): Promise<(NativeScheduledSourceRecord & {
    history?: { chatId: string; throughSeq: number; messages: CanonicalChatMessage[] };
  }) | null> {
    const owner = validateOwner(ownerInput);
    CanonicalChatIdSchema.parse(chatId);
    return this.transact(async trx => {
      await sql`SET LOCAL lock_timeout = '2s'`.execute(trx);
      await sql`SET LOCAL statement_timeout = '5s'`.execute(trx);
      const chat = await selectOwnedChat(trx, owner, chatId, true);
      if (!chat) return null;
      const source = await readNativeScheduledCheckpoint(trx, owner, chat, checkpoint, { requireLatestRun: true });
      const record = { chat: await toPrincipalRecord(trx, owner, chat), ...source };
      if (!includeHistory) return record;
      const throughSeq = record.chat.chat.messageCount;
      const rows = await trx.selectFrom("chat_messages").selectAll()
        .where("chat_id", "=", chatId).where("seq", "<=", throughSeq).where("state", "=", "committed")
        .where("role", "in", ["user", "assistant"]).where(visibleChatMessagePredicate()).where(notTeamDiscussionPredicate())
        .orderBy("seq", "desc").limit(SESSION_HISTORY_MESSAGE_LIMIT).execute();
      return { ...record, history: { chatId, throughSeq, messages: rows.reverse().map(toMessage) } };
    });
  }

  async admitNativeScheduledTurn(owner: ChatOwner, input: AdmitTurnInput, source: NativeScheduledSource,
    recovery?: ClaudeNativeRecoveryAdmissionFence): Promise<AdmittedTurn> {
    return admitNativeScheduledChatTurn({ transact: operation => this.transact(operation),
      appendOutbox: (...args) => this.appendOutbox(...args), selectOwnedChat, hydrateAdmission,
      toPrincipalRecord, activeRunQuery, postgresUniqueConstraint, preview }, owner, input, source, recovery);
  }

  async enqueueQueuedTurn(
    owner: ChatOwner,
    input: EnqueueQueuedTurnInput,
    signal?: AbortSignal,
  ): Promise<EnqueuedQueuedTurn> {
    if (this.repositoryOptions.contextWrites) {
      owner = validateOwner(owner); input = snapshotContextWriteInput(input);
      return this.contextMutation({ owner, chatId: input.chatId, queueIds: [input.queuedTurnId], requestId: input.clientRequestId },
        scoped => scoped.enqueueQueuedTurn(owner, input), signal);
    }
    return this.queue.enqueue(owner, input);
  }

  async findQueuedAdmission(owner: ChatOwner, chatId: string, clientRequestId: string, requestHash?: string) {
    return this.queue.findAdmission(owner, chatId, clientRequestId, requestHash);
  }

  async enqueueSharedQueuedTurn(
    owner: ChatOwner,
    input: EnqueueSharedQueuedTurnInput,
  ): Promise<EnqueuedSharedQueuedTurn> {
    return this.queue.enqueueShared(owner, input);
  }

  async listSharedQueuedTurns(owner: ChatOwner, chatId: string): Promise<SharedQueuedTurn[]> {
    return this.queue.listShared(owner, chatId);
  }

  async getSharedAiCapability(
    owner: ChatOwner,
    input: { chatId: string; scopeId: string; actorId: string },
  ): Promise<SharedAiCapabilityProjection> {
    return this.queue.getSharedAiCapability(owner, input);
  }

  async listSharedPendingApprovals(
    ownerInput: ChatOwner,
    chatIdInput: string,
    scopeIdInput: string,
  ): Promise<SharedPendingApproval[]> {
    const owner = validateOwner(ownerInput);
    const chatId = CanonicalChatIdSchema.parse(chatIdInput);
    const scopeId = CollaborationIdSchema.parse(scopeIdInput);
    const rows = await this.kysely.selectFrom("chat_run_events as events")
      .innerJoin("chat_runs as runs", "runs.id", "events.run_id")
      .innerJoin("chat_queued_turns as queued", "queued.claimed_run_id", "runs.id")
      .innerJoin("chats", "chats.id", "runs.chat_id")
      .select(["events.event", "events.run_id", "queued.id as request_id"])
      .where("runs.chat_id", "=", chatId)
      .where("chats.owner_type", "=", owner.type)
      .where("chats.owner_id", "=", owner.ownerId)
      .where("queued.collaboration_scope_id", "=", scopeId)
      .where(sql<string>`events.event ->> 'type'`, "=", "approval.requested")
      .where(sql<boolean>`NOT EXISTS (
        SELECT 1 FROM chat_approval_outcomes outcomes
        WHERE outcomes.run_id = events.run_id
          AND outcomes.approval_id = (events.event ->> 'approvalId')
      )`)
      .where(sql<boolean>`NOT EXISTS (
        SELECT 1 FROM chat_run_events resolved
        WHERE resolved.run_id = events.run_id
          AND (resolved.event ->> 'type') = 'approval.resolved'
          AND (resolved.event ->> 'approvalId') = (events.event ->> 'approvalId')
      )`)
      .orderBy("events.occurred_at", "desc")
      .orderBy("events.run_seq", "desc")
      .limit(100)
      .execute();
    const pending: SharedPendingApproval[] = [];
    for (const row of rows.reverse()) {
      const parsed = CanonicalChatRunActivitySchema.safeParse(parseJson(row.event));
      if (!parsed.success) {
        console.warn("[chat/repository] invalid shared approval activity");
        continue;
      }
      const activity = parsed.data;
      if (activity.type === "approval.requested") {
        const projected: SharedPendingApproval = {
          approvalId: activity.approvalId,
          runId: row.run_id,
          requestId: row.request_id,
          title: activity.title,
          risk: activity.risk,
          allowedDecisions: activity.allowedDecisions,
        };
        const existing = pending.findIndex((candidate) => candidate.runId === row.run_id
          && candidate.approvalId === activity.approvalId);
        if (existing === -1) pending.push(projected);
        else pending[existing] = projected;
      }
      if (activity.type === "approval.resolved") {
        const existing = pending.findIndex((candidate) => candidate.runId === row.run_id
          && candidate.approvalId === activity.approvalId);
        if (existing !== -1) pending.splice(existing, 1);
      }
    }
    return pending.slice(-100);
  }

  async listQueuedTurns(owner: ChatOwner, chatId: string): Promise<CanonicalChatQueuedTurn[]> {
    return this.queue.list(owner, chatId);
  }

  async cancelQueuedTurn(owner: ChatOwner, input: CancelQueuedTurnInput) {
    return this.queue.cancel(owner, input);
  }

  async reorderQueuedTurns(owner: ChatOwner, input: ReorderQueuedTurnsInput) {
    return this.queue.reorder(owner, input);
  }

  async updateQueuedTurn(owner: ChatOwner, input: UpdateQueuedTurnInput) {
    return this.queue.update(owner, input);
  }

  async claimNextQueuedTurn(
    owner: ChatOwner,
    input: ClaimNextQueuedTurnInput,
    signal?: AbortSignal,
    mayClaim?: () => boolean,
  ): Promise<ClaimedQueuedTurn | null> {
    if (this.repositoryOptions.contextWrites) {
      owner = validateOwner(owner); input = snapshotContextWriteInput(input);
      return this.contextMutation({ owner, chatId: input.chatId, runIds: [input.runId], discoverQueued: true },
        scoped => scoped.claimNextQueuedTurn(owner, input, signal, mayClaim), signal);
    }
    return this.queue.claimNext(owner, input, mayClaim);
  }

  async listQueuedChatIds(owner: ChatOwner, limit?: number, afterChatId?: string): Promise<string[]> {
    return this.queue.listQueuedChatIds(owner, limit, afterChatId);
  }

  async beginSteer(owner: ChatOwner, input: BeginSteerInput): Promise<BegunSteer> {
    return this.steering.begin(owner, input);
  }

  async beginQueuedTurnSteer(
    owner: ChatOwner,
    input: BeginQueuedTurnSteerInput,
  ): Promise<BegunQueuedTurnSteer> {
    return this.steering.beginQueuedTurn(owner, input);
  }

  async acceptSteer(
    owner: ChatOwner,
    input: { chatId: string; runId: string; clientRequestId: string; acceptedAt: string },
  ): Promise<CanonicalChatMessage> {
    return this.steering.accept(owner, input);
  }

  async failSteer(
    owner: ChatOwner,
    input: { chatId: string; runId: string; clientRequestId: string; acceptedAt: string },
  ): Promise<void> {
    return this.steering.fail(owner, input);
  }

  async acceptQueuedTurnSteer(
    owner: ChatOwner,
    input: {
      chatId: string;
      runId: string;
      queuedTurnId: string;
      clientRequestId: string;
      acceptedAt: string;
    },
  ): Promise<CanonicalChatMessage> {
    return this.steering.acceptQueuedTurn(owner, input);
  }

  async failQueuedTurnSteer(
    owner: ChatOwner,
    input: {
      chatId: string;
      runId: string;
      queuedTurnId: string;
      clientRequestId: string;
      acceptedAt: string;
    },
  ): Promise<void> {
    return this.steering.failQueuedTurn(owner, input);
  }

  async admitRetry(ownerInput: ChatOwner, input: AdmitRetryInput, signal?: AbortSignal): Promise<AdmittedRun> {
    if (this.repositoryOptions.contextWrites) {
      ownerInput = validateOwner(ownerInput); input = snapshotContextWriteInput(input);
      return this.contextMutation({ owner: ownerInput, chatId: input.chatId, runIds: [input.run.id], requestId: input.clientRequestId },
        scoped => scoped.admitRetry(ownerInput, input), signal);
    }
    const owner = validateOwner(ownerInput);
    const chatId = CanonicalChatIdSchema.parse(input.chatId);
    const turnId = requireSafeRef(input.turnId);
    const clientRequestId = CanonicalChatRequestIdSchema.parse(input.clientRequestId);
    const run = CanonicalChatRunSchema.parse(input.run);
    const stateBytes = input.adapterState ? encoded.encode(JSON.stringify(input.adapterState.state)).byteLength : 0;
    if (run.chatId !== chatId || run.turnId !== turnId || run.status !== "accepted" || run.attempt < 2) {
      throw new ChatConflictError(chatId, input.baseRevision);
    }
    if (input.adapterState && (!Number.isInteger(input.adapterState.schemaVersion)
      || input.adapterState.schemaVersion < 1 || stateBytes > 64 * 1024)) {
      throw new ChatConflictError(chatId, input.baseRevision);
    }
    return this.transact(async (trx) => {
      const current = await selectOwnedChat(trx, owner, chatId, true);
      if (!current) throw new ChatNotFoundError(chatId);
      await assertPrivateRoutineTurn(trx, owner, chatId, turnId);
      const existing = await trx.selectFrom("chat_runs").selectAll()
        .where("turn_id", "=", turnId)
        .where("client_request_id", "=", clientRequestId)
        .executeTakeFirst();
      if (existing) {
        const turnRow = await trx.selectFrom("chat_turns").selectAll()
          .where("id", "=", turnId).where("chat_id", "=", chatId).executeTakeFirst();
        if (!turnRow) throw new ChatNotFoundError(chatId);
        return {
          chat: await toPrincipalRecord(trx, owner, current),
          turn: toTurn(turnRow),
          run: toRun(existing),
          alreadyAccepted: true,
        };
      }
      if (current.lifecycle !== "active") {
        throw new ChatConflictError(chatId, Number(current.revision));
      }
      if (current.collaboration !== null) {
        throw new ChatConflictError(chatId, Number(current.revision));
      }
      if (Number(current.revision) !== input.baseRevision) {
        throw new ChatConflictError(chatId, Number(current.revision));
      }
      if (await activeRunQuery(trx, chatId)) throw new ChatBusyError(chatId);
      const turnRow = await trx.selectFrom("chat_turns").selectAll()
        .where("id", "=", turnId).where("chat_id", "=", chatId).forUpdate().executeTakeFirst();
      if (!turnRow) throw new ChatNotFoundError(chatId);
      const collaboratorTurn = await trx.selectFrom("chat_queued_turns").select("id")
        .where("chat_id", "=", chatId)
        .where("claimed_turn_id", "=", turnId)
        .where("collaboration_scope_id", "is not", null)
        .executeTakeFirst();
      if (collaboratorTurn) throw new ChatConflictError(chatId, Number(current.revision));
      // A rewound Turn cannot run again: its input stays hidden until Undo. Rewind takes this same Chat lock.
      if (!await trx.selectFrom("chat_messages").select("id").where("id", "=", turnRow.input_message_id)
        .where(notRewoundChatMessage()).executeTakeFirst()) throw new ChatConflictError(chatId, Number(current.revision));
      const latestTurn = await trx.selectFrom("chat_turns").select(["id"])
        .where("chat_id", "=", chatId)
        .orderBy("base_message_seq", "desc")
        .orderBy("created_at", "desc")
        .executeTakeFirst();
      if (latestTurn?.id !== turnId) {
        throw new ChatConflictError(chatId, Number(current.revision));
      }
      const latest = await trx.selectFrom("chat_runs").selectAll()
        .where("turn_id", "=", turnId).orderBy("attempt", "desc").forUpdate().executeTakeFirst();
      if (!latest || ACTIVE_RUNS.includes(latest.status as typeof ACTIVE_RUNS[number])
        || run.attempt !== latest.attempt + 1 || latest.attempt >= 100
        || run.driverKind !== latest.driver_kind || run.instanceId !== latest.instance_id) {
        throw new ChatConflictError(chatId, Number(current.revision));
      }
      if (!run.context?.agent && (current.bound_driver_kind !== run.driverKind || current.bound_instance_id !== run.instanceId)) {
        throw new ChatProviderInstanceLockedError(chatId);
      }
      await trx.insertInto("chat_runs").values({
        id: run.id,
        chat_id: chatId,
        turn_id: turnId,
        client_request_id: clientRequestId,
        attempt: run.attempt,
        driver_kind: run.driverKind,
        instance_id: run.instanceId,
        selection: jsonb(run.selection),
        interaction_mode: run.interactionMode,
        permission_mode: run.permissionMode,
        execution_root: run.executionRoot ? jsonb(run.executionRoot) : null,
        execution_root_fingerprint: run.executionRootFingerprint ?? null,
        status: "accepted",
        outcome: null,
        started_at: null,
        completed_at: null,
        history_boundary_seq: run.historyBoundarySeq,
        context_snapshot: run.context ? jsonb(run.context) : null,
        capability_snapshot: jsonb(run.capabilitySnapshot),
        created_at: run.createdAt,
        updated_at: run.updatedAt,
      }).execute();
      if (input.adapterState) {
        await trx.insertInto("chat_run_adapter_state").values({
          run_id: run.id,
          driver_kind: run.driverKind,
          instance_id: run.instanceId,
          schema_version: input.adapterState.schemaVersion,
          state: jsonb(input.adapterState.state),
          byte_count: stateBytes,
        }).execute();
        if (!await inheritResumedSessionPrivacy(trx as unknown as Transaction<unknown>, { chatId, runId: run.id, sourceRunId: input.adapterState.sourceRunId })) {
          throw new ChatConflictError(chatId, Number(current.revision));
        }
      }
      await trx.updateTable("chat_turns").set({ status: "accepted", updated_at: run.updatedAt })
        .where("id", "=", turnId).execute();
      const revision = input.baseRevision + 1;
      const updated = await trx.updateTable("chats").set({
        revision,
        last_turn_revision: revision,
        ...(!run.context?.agent ? { current_selection: jsonb(run.selection) } : {}),
        attention: "none",
        updated_at: run.updatedAt,
      }).where("id", "=", chatId).where("revision", "=", input.baseRevision)
        .returningAll().executeTakeFirst();
      if (!updated) throw new ChatConflictError(chatId, Number(current.revision));
      await this.appendOutbox(trx, owner, chatId, revision, "turn.accepted", {
        runId: run.id,
        turnId,
        attempt: run.attempt,
      });
      return {
        chat: await toPrincipalRecord(trx, owner, updated),
        turn: toTurn({ ...turnRow, status: "accepted", updated_at: run.updatedAt }),
        run,
        alreadyAccepted: false,
      };
    }).catch((error: unknown) => {
      if (error instanceof ChatNotFoundError || error instanceof ChatConflictError
        || error instanceof ChatBusyError || error instanceof ChatProviderInstanceLockedError) throw error;
      const constraint = postgresUniqueConstraint(error);
      if (constraint === "idx_chat_runs_one_active") throw new ChatBusyError(chatId);
      if (constraint !== null) throw new ChatConflictError(chatId, input.baseRevision);
      throw error;
    });
  }

  async getMessages(ownerInput: ChatOwner, chatId: string, input: {
    afterSeq: number;
    limit: number;
  }): Promise<CanonicalChatMessage[]> {
    const owner = validateOwner(ownerInput);
    if (!await selectOwnedChat(this.kysely, owner, CanonicalChatIdSchema.parse(chatId))) return [];
    const limit = Math.max(1, Math.min(200, Math.trunc(input.limit)));
    const rows = await this.kysely.selectFrom("chat_messages").selectAll()
      .where("chat_id", "=", chatId).where("seq", ">", Math.max(0, Math.trunc(input.afterSeq)))
      .orderBy("seq").limit(limit).execute();
    return rows.map(toMessage);
  }

  async getTurnRunContext(
    ownerInput: ChatOwner,
    chatId: string,
    turnId: string,
    { retry = false } = {},
  ): Promise<ChatTurnRunContext | null> {
    const owner = validateOwner(ownerInput);
    const parsedChatId = CanonicalChatIdSchema.parse(chatId);
    const parsedTurnId = requireSafeRef(turnId);
    const chat = await hydrateRecord(this.kysely, owner, parsedChatId);
    if (!chat) return null;
    const turnRow = await this.kysely.selectFrom("chat_turns").selectAll()
      .where("id", "=", parsedTurnId).where("chat_id", "=", parsedChatId).executeTakeFirst();
    if (!turnRow) return null;
    const [messageRow, userMessageRows, runRow] = await Promise.all([
      this.kysely.selectFrom("chat_messages").selectAll()
        .where("id", "=", turnRow.input_message_id).where("chat_id", "=", parsedChatId)
        .where(notRewoundChatMessage()).executeTakeFirst(),
      this.kysely.selectFrom("chat_messages").selectAll()
        .where("chat_id", "=", parsedChatId)
        .where("turn_id", "=", parsedTurnId)
        .where("role", "=", "user")
        .where("state", "=", "committed").where(notRewoundChatMessage())
        .orderBy("seq")
        .execute(),
      this.kysely.selectFrom("chat_runs").selectAll()
        .where("turn_id", "=", parsedTurnId).where("chat_id", "=", parsedChatId)
        .orderBy("attempt", "desc").executeTakeFirst(),
    ]);
    if (!messageRow || !runRow) return null;
    const latestRun = toRun(runRow);
    const teamDiscussion = retry && latestRun.context?.history
      && await this.kysely.selectFrom("chat_messages").select("id")
        .where("chat_id", "=", parsedChatId).where("seq", "<=", turnRow.base_message_seq)
        .where("purpose", "=", "discussion")
        .where(sql<boolean>`NOT ${notTeamDiscussionPredicate()}`)
        .limit(1).executeTakeFirst();
    return {
      chat,
      message: toMessage(messageRow),
      userMessages: userMessageRows.map(toMessage),
      turn: toTurn(turnRow),
      latestRun,
      ...(teamDiscussion ? { rebuildPrivateHistory: true as const } : {}),
    };
  }

  async listActiveRunContexts(
    ownerInput: ChatOwner,
    limit = 64,
  ): Promise<ChatTurnRunContext[]> {
    const owner = validateOwner(ownerInput);
    const boundedLimit = Math.max(1, Math.min(64, Math.trunc(limit)));
    const rows = await this.kysely.selectFrom("chat_runs")
      .innerJoin("chats", "chats.id", "chat_runs.chat_id")
      .select(["chat_runs.chat_id", "chat_runs.turn_id", "chat_runs.id"])
      .select(eb => eb.selectFrom("chat_queued_turns as claimed").select("collaboration_scope_id")
        .whereRef("claimed.claimed_run_id", "=", "chat_runs.id").whereRef("claimed.chat_id", "=", "chat_runs.chat_id")
        .where("claimed.collaboration_scope_id", "is not", null).limit(1).as("shared_scope_id"))
      .where("chats.owner_type", "=", owner.type)
      .where("chats.owner_id", "=", owner.ownerId)
      .where("chat_runs.status", "in", [...ACTIVE_RUNS])
      .orderBy("chat_runs.created_at")
      .limit(boundedLimit)
      .execute();
    const contexts: ChatTurnRunContext[] = [];
    for (const row of rows) {
      const context = await this.getTurnRunContext(owner, row.chat_id, row.turn_id);
      if (context?.latestRun.id === row.id) contexts.push({ ...context, ...(row.shared_scope_id ? { sharedScopeId: row.shared_scope_id } : {}) });
    }
    return contexts;
  }

  async getDetailPage(ownerInput: ChatOwner, chatId: string, input: {
    beforeSeq?: number;
    limit: number;
    modelHistory?: boolean;
  }): Promise<ChatDetailPage | null> {
    return this.detail.getDetailPage(ownerInput, chatId, input);
  }

  getApprovalOutcome(owner: ChatOwner, chatId: string, runId: string, approvalId: string) {
    return this.detail.getApprovalOutcome(owner, chatId, runId, approvalId);
  }

  async getAdapterState(ownerInput: ChatOwner, input: {
    runId: string;
    driverKind: string;
    instanceId: string;
    includeFollowUpFiltering?: true;
  }): Promise<{ schemaVersion: number; state: unknown; followUpFiltering?: boolean } | null> {
    return this.runLifecycle.getAdapterState(ownerInput, input);
  }

  async getInputState(owner: ChatOwner, input: { chatId: string; runId: string; requestId: string }) {
    return this.runLifecycle.getInputState(owner, input);
  }

  async reopenInputSubmission(owner: ChatOwner, input: { chatId: string; runId: string; requestId: string; submissionId: string }): Promise<boolean> {
    return this.runLifecycle.reopenInputSubmission(owner, input);
  }

  async getPendingApproval(ownerInput: ChatOwner, input: {
    chatId: string;
    runId: string;
    approvalId: string;
  }): Promise<Extract<CanonicalChatRunActivity, { type: "approval.requested" }> | null> {
    return this.runLifecycle.getPendingApproval(ownerInput, input);
  }

  async getLatestAdapterStateForChat(ownerInput: ChatOwner, input: {
    chatId: string;
    driverKind: string;
    instanceId: string;
    schemaVersion: number;
    executionRootFingerprint: string | null;
    includeInterrupted?: boolean;
  }) {
    return this.runLifecycle.getLatestAdapterStateForChat(ownerInput, input);
  }

  async bindResumeCheckpoint(owner: ChatOwner, input: { chatId: string; runId: string; sourceRunId: string }): Promise<boolean> {
    return this.runLifecycle.bindResumeCheckpoint(owner, input);
  }

  async hasRetryRequest(owner: ChatOwner, input: { chatId: string; turnId: string; clientRequestId: string }): Promise<boolean> {
    return this.runLifecycle.hasRetryRequest(owner, input);
  }

  async markRunRunning(ownerInput: ChatOwner, input: {
    chatId: string;
    runId: string;
    startedAt: string;
    followUpFiltering?: true;
    trackSharedBotLaunch?: true;
  }): Promise<CanonicalChatRun> {
    return this.runLifecycle.markRunRunning(ownerInput, input);
  }

  async recordSharedBotHostedLaunch(identity: SharedBotHostedLaunchIdentity, observation: SharedBotHostedLaunchObservation): Promise<void> {
    await recordSharedBotHostedLaunch(this.kysely, identity, observation);
  }

  async updateAdapterState(ownerInput: ChatOwner, input: {
    chatId: string;
    runId: string;
    driverKind: string;
    instanceId: string;
    schemaVersion: number;
    state: unknown;
  }): Promise<void> {
    return this.runLifecycle.updateAdapterState(ownerInput, input);
  }

  async appendRunActivities(
    ownerInput: ChatOwner,
    chatId: string,
    runId: string,
    input: CanonicalChatRunActivity[],
    signal?: AbortSignal,
  ): Promise<number> {
    return this.runLifecycle.appendRunActivities(ownerInput, chatId, runId, input, undefined, signal);
  }

  async appendAssistantDelta(ownerInput: ChatOwner, input: AssistantDeltaInput, signal?: AbortSignal): Promise<CanonicalChatMessage> {
    return this.runLifecycle.appendAssistantDelta(ownerInput, input, signal);
  }

  async appendAssistantAttachment(
    ownerInput: ChatOwner,
    input: Parameters<ChatRunLifecycleRepository["appendAssistantAttachment"]>[1],
    signal?: AbortSignal,
  ) {
    return this.runLifecycle.appendAssistantAttachment(ownerInput, input, signal);
  }

  async listFinishedCodexRuns(input: Parameters<ChatRecoveredArtifactRepository["listFinishedCodexRuns"]>[0]) {
    return this.recoveredArtifacts.listFinishedCodexRuns(input);
  }

  async attachRecoveredArtifact(
    ownerInput: ChatOwner,
    input: Parameters<ChatRecoveredArtifactRepository["attachToFinalReply"]>[1],
  ) {
    return this.recoveredArtifacts.attachToFinalReply(ownerInput, input);
  }

  async finishRun(ownerInput: ChatOwner, input: {
    chatId: string;
    runId: string;
    outcome: "completed" | "failed" | "aborted";
    sharedRequestState?: "interrupted" | "unauthorized" | "unavailable" | "cancelled";
    completedAt: string;
    diagnostic?: ChatRunFailureDiagnostic;
    output?: CanonicalChatMessage;
    followUpSuggestion?: { messageId: string; text: string };
  }, signal?: AbortSignal): Promise<{ run: CanonicalChatRun; transitioned: boolean }> {
    return this.runLifecycle.finishRun(ownerInput, input, signal);
  }

  async replayOutbox(ownerInput: ChatOwner, input: {
    afterCursor: number;
    limit: number;
  }): Promise<ChatOutboxEvent[]> {
    const owner = validateOwner(ownerInput);
    const rows = await this.kysely.selectFrom("chat_outbox").selectAll()
      .where("owner_type", "=", owner.type).where("owner_id", "=", owner.ownerId)
      .where(publicChatIdPredicate(sql.ref("chat_id")))
      .where("cursor", ">", Math.max(0, Math.trunc(input.afterCursor)))
      .orderBy("cursor").limit(Math.max(1, Math.min(100, Math.trunc(input.limit)))).execute();
    return rows.map(toOutbox);
  }

  async replayOutboxWindow(ownerInput: ChatOwner, input: {
    afterCursor?: number;
    limit: number;
  }): Promise<{ events: ChatOutboxEvent[]; gap: boolean; nextCursor?: number }> {
    const owner = validateOwner(ownerInput);
    const afterCursor = input.afterCursor === undefined
      ? undefined
      : Math.max(0, Math.trunc(input.afterCursor));
    if (afterCursor !== undefined && afterCursor > 0) {
      const cursorExists = await this.kysely.selectFrom("chat_outbox").select("cursor")
        .where("owner_type", "=", owner.type)
        .where("owner_id", "=", owner.ownerId)
        .where(publicChatIdPredicate(sql.ref("chat_id")))
        .where("cursor", "=", afterCursor)
        .executeTakeFirst();
      if (!cursorExists) return { events: [], gap: true };
    }
    // SSE replay is notification-only: never materialize persisted copied content into this delayed path.
    // The explicit owner inspection replayOutbox API retains its separate full-payload behavior.
    const rows = await this.kysely.selectFrom("chat_outbox")
      .select(["cursor", "owner_type", "owner_id", "chat_id", "revision", "event_type", "created_at",
        sql<Record<string, unknown>>`CASE WHEN event_type = 'chat.memory.remembered'
          THEN jsonb_build_object('chatId', chat_id, 'memoryId', payload->>'memoryId') ELSE '{}'::jsonb END`.as("payload")])
      .where("owner_type", "=", owner.type).where("owner_id", "=", owner.ownerId)
      .where(publicChatIdPredicate(sql.ref("chat_id")))
      .where("cursor", ">", afterCursor ?? 0).orderBy("cursor")
      .limit(Math.max(1, Math.min(100, Math.trunc(input.limit)))).execute();
    const events = rows.map(toOutbox);
    const nextCursor = events.at(-1)?.cursor;
    if (events.length >= Math.max(1, Math.min(100, Math.trunc(input.limit)))) {
      const latest = await this.kysely.selectFrom("chat_outbox").select("cursor")
        .where("owner_type", "=", owner.type).where("owner_id", "=", owner.ownerId)
        .where(publicChatIdPredicate(sql.ref("chat_id")))
        .orderBy("cursor", "desc").limit(1).executeTakeFirst();
      if (latest && Number(latest.cursor) > (nextCursor ?? 0)) {
        return { events: [], gap: true, nextCursor: Number(latest.cursor) };
      }
    }
    return {
      events,
      gap: false,
      ...(nextCursor === undefined ? {} : { nextCursor }),
    };
  }

  async search(
    ownerInput: ChatOwner,
    queryInput: string,
    limitInput = 20,
    projectId?: string | null,
    lifecycle?: "active" | "archived",
    cursor?: { updatedAt: string; chatId: string },
  ): Promise<ChatRecord[]> {
    return searchChats(this.metadataDependencies(), ownerInput, queryInput, limitInput, projectId, lifecycle, cursor);
  }

  async exportChat(ownerInput: ChatOwner, chatId: string): Promise<ChatExport | null> {
    const owner = validateOwner(ownerInput);
    const chat = await hydrateRecord(this.kysely, owner, CanonicalChatIdSchema.parse(chatId));
    if (!chat) return null;
    // A normal export: rewound messages and the records that hang off them stay out. Undo is their recovery path.
    const [messages, turns, runs, activities, attachments] = await Promise.all([
      this.kysely.selectFrom("chat_messages").selectAll().where("chat_id", "=", chatId).where(visibleChatMessagePredicate()).orderBy("seq").execute(),
      this.kysely.selectFrom("chat_turns").selectAll().where("chat_id", "=", chatId).where(visibleChatMessageRef("chat_turns.input_message_id")).orderBy("created_at").execute(),
      this.kysely.selectFrom("chat_runs").selectAll().where("chat_id", "=", chatId).where(visibleRunPredicate()).orderBy("created_at").execute(),
      this.kysely.selectFrom("chat_run_events").select(visibleRunEventColumns()).where("chat_id", "=", chatId).where(visibleRunActivityPredicate())
        .orderBy("occurred_at").orderBy("run_id").orderBy("run_seq").orderBy("id").execute(),
      this.kysely.selectFrom("chat_attachments").selectAll().where("chat_id", "=", chatId).where(visibleChatMessageRef("chat_attachments.message_id")).orderBy("created_at").execute(),
    ]);
    const content = { record: chat, messages: messages.map(toMessage), activities: toActivities(activities) };
    const projected = chat.chat.collaboration?.mode === "shared"
      ? createOwnerToolOutputProjection(undefined, [])(owner, content)
      : content;
    return {
      chat: projected.record,
      messages: projected.messages,
      turns: turns.map(toTurn),
      runs: runs.map(toRun),
      activities: stripProtectedCommandPreviews(projected.activities),
      attachments: attachments.map((row) => ({
        id: row.id,
        messageId: row.message_id,
        kind: row.kind,
        label: row.label,
        ...(row.mime_type === null ? {} : { mimeType: row.mime_type }),
        ...(row.size_bytes === null ? {} : { sizeBytes: row.size_bytes }),
      })),
    };
  }

  async hardDelete(ownerInput: ChatOwner, input: {
    chatId: string;
    clientRequestId: string;
    archivedRevision?: number;
  }): Promise<{ chatId: string; deletedAt: string }> {
    const owner = validateOwner(ownerInput);
    CanonicalChatIdSchema.parse(input.chatId);
    CanonicalChatRequestIdSchema.parse(input.clientRequestId);
    if (input.archivedRevision !== undefined) CanonicalDeleteArchivedChatRequestSchema.shape.baseRevision.parse(input.archivedRevision);
    return this.transact(async (trx) => {
      const priorRequest = await trx.selectFrom("chat_deletions").selectAll()
        .where("owner_type", "=", owner.type).where("owner_id", "=", owner.ownerId)
        .where("request_id", "=", input.clientRequestId)
        .executeTakeFirst();
      if (priorRequest) {
        if (priorRequest.chat_id !== input.chatId) throw new ChatConflictError(input.chatId, 0);
        return { chatId: priorRequest.chat_id, deletedAt: asIso(priorRequest.deleted_at) ?? new Date(0).toISOString() };
      }
      const priorChat = await trx.selectFrom("chat_deletions").selectAll()
        .where("owner_type", "=", owner.type).where("owner_id", "=", owner.ownerId)
        .where("chat_id", "=", input.chatId).executeTakeFirst();
      if (priorChat) {
        return { chatId: priorChat.chat_id, deletedAt: asIso(priorChat.deleted_at) ?? new Date(0).toISOString() };
      }
      const chat = await selectOwnedChat(trx, owner, input.chatId, true);
      if (!chat) {
        const committedDeletion = await trx.selectFrom("chat_deletions").selectAll()
          .where("owner_type", "=", owner.type).where("owner_id", "=", owner.ownerId)
          .where("chat_id", "=", input.chatId).executeTakeFirst();
        if (committedDeletion) {
          return {
            chatId: committedDeletion.chat_id,
            deletedAt: asIso(committedDeletion.deleted_at) ?? new Date(0).toISOString(),
          };
        }
        throw new ChatNotFoundError(input.chatId);
      }
      if (input.archivedRevision !== undefined && (chat.lifecycle !== "archived" || Number(chat.revision) !== input.archivedRevision)) {
        throw new ChatConflictError(input.chatId, Number(chat.revision));
      }
      if (await activeRunQuery(trx, input.chatId)) throw new ChatBusyError(input.chatId);
      // A chat taken out of its project still has its (archived) task; the hook finds it by chat id.
      await this.projectChatHook?.deleted(trx, owner, input.chatId);
      const deletion = await trx.insertInto("chat_deletions").values({
        owner_type: owner.type,
        owner_id: owner.ownerId,
        chat_id: input.chatId,
        request_id: input.clientRequestId,
      }).onConflict((oc) => oc.columns(["owner_type", "owner_id", "request_id"]).doNothing())
        .returningAll().executeTakeFirst();
      if (!deletion) {
        const conflictingRequest = await trx.selectFrom("chat_deletions").selectAll()
          .where("owner_type", "=", owner.type).where("owner_id", "=", owner.ownerId)
          .where("request_id", "=", input.clientRequestId).executeTakeFirst();
        if (conflictingRequest?.chat_id === input.chatId) {
          return {
            chatId: conflictingRequest.chat_id,
            deletedAt: asIso(conflictingRequest.deleted_at) ?? new Date(0).toISOString(),
          };
        }
        throw new ChatConflictError(input.chatId, Number(chat.revision));
      }
      await this.appendOutbox(trx, owner, input.chatId, Number(chat.revision) + 1, "chat.deleted");
      // Retain legacy cursor metadata, but never retain deleted transcript bodies.
      await trx.updateTable("chat_outbox").set({ payload: sql`payload - 'streamContent'` })
        .where("chat_id", "=", input.chatId)
        .where("owner_type", "=", owner.type).where("owner_id", "=", owner.ownerId).execute();
      await trx.deleteFrom("chats").where("id", "=", input.chatId)
        .where("owner_type", "=", owner.type).where("owner_id", "=", owner.ownerId).execute();
      return { chatId: input.chatId, deletedAt: asIso(deletion.deleted_at) ?? new Date(0).toISOString() };
    });
  }

  async upsertLegacyImport(ownerInput: ChatOwner, input: {
    sourceKind: string;
    sourceId: string;
    chatId: string;
    sourceHash: string;
    importVersion: number;
    verificationStatus: "pending" | "verified" | "failed";
  }): Promise<ChatLegacyImportRecord> {
    const owner = validateOwner(ownerInput);
    [input.sourceKind, input.sourceId, input.sourceHash].forEach(requireSafeRef);
    CanonicalChatIdSchema.parse(input.chatId);
    const row = await this.kysely.insertInto("chat_legacy_imports").values({
      owner_type: owner.type,
      owner_id: owner.ownerId,
      source_kind: input.sourceKind,
      source_id: input.sourceId,
      chat_id: input.chatId,
      source_hash: input.sourceHash,
      import_version: input.importVersion,
      verification_status: input.verificationStatus,
    }).onConflict((oc) => oc.columns(["owner_type", "owner_id", "source_kind", "source_id"]).doUpdateSet({
      chat_id: input.chatId,
      source_hash: input.sourceHash,
      import_version: input.importVersion,
      verification_status: input.verificationStatus,
      updated_at: sql`now()`,
    })).returningAll().executeTakeFirstOrThrow();
    return toLegacyImport(row);
  }

  async getLegacyImport(ownerInput: ChatOwner, sourceKind: string, sourceId: string): Promise<ChatLegacyImportRecord | null> {
    const owner = validateOwner(ownerInput);
    const row = await this.kysely.selectFrom("chat_legacy_imports").selectAll()
      .where("owner_type", "=", owner.type).where("owner_id", "=", owner.ownerId)
      .where("source_kind", "=", requireSafeRef(sourceKind)).where("source_id", "=", requireSafeRef(sourceId))
      .executeTakeFirst();
    return row ? toLegacyImport(row) : null;
  }

  async recordMigration(ownerInput: ChatOwner, input: {
    migrationId: string;
    phase: string;
    sourceFingerprint: string;
    importedCount: number;
    errorCount: number;
    cutoverAt?: string;
    legacyAliasExpiresAt?: string;
  }): Promise<ChatMigrationRecord> {
    const owner = validateOwner(ownerInput);
    [input.migrationId, input.phase, input.sourceFingerprint].forEach(requireSafeRef);
    const row = await this.kysely.insertInto("chat_migrations").values({
      owner_type: owner.type,
      owner_id: owner.ownerId,
      migration_id: input.migrationId,
      phase: input.phase,
      source_fingerprint: input.sourceFingerprint,
      imported_count: input.importedCount,
      error_count: input.errorCount,
      cutover_at: input.cutoverAt ?? null,
      legacy_alias_expires_at: input.legacyAliasExpiresAt ?? null,
    }).onConflict((oc) => oc.columns(["owner_type", "owner_id", "migration_id"]).doUpdateSet({
      phase: input.phase,
      source_fingerprint: input.sourceFingerprint,
      imported_count: input.importedCount,
      error_count: input.errorCount,
      cutover_at: input.cutoverAt ?? null,
      legacy_alias_expires_at: input.legacyAliasExpiresAt ?? null,
      updated_at: sql`now()`,
    })).returningAll().executeTakeFirstOrThrow();
    return toMigration(row);
  }

  async getMigration(ownerInput: ChatOwner, migrationId: string): Promise<ChatMigrationRecord | null> {
    const owner = validateOwner(ownerInput);
    const row = await this.kysely.selectFrom("chat_migrations").selectAll()
      .where("owner_type", "=", owner.type).where("owner_id", "=", owner.ownerId)
      .where("migration_id", "=", requireSafeRef(migrationId)).executeTakeFirst();
    return row ? toMigration(row) : null;
  }

  async pruneOutbox(ownerInput: ChatOwner, beforeCursor: number, limitInput = 1_000): Promise<number> {
    const owner = validateOwner(ownerInput);
    const rows = await this.kysely.selectFrom("chat_outbox").select("cursor")
      .where("owner_type", "=", owner.type).where("owner_id", "=", owner.ownerId)
      .where("cursor", "<", Math.max(0, Math.trunc(beforeCursor))).orderBy("cursor")
      .limit(Math.max(1, Math.min(1_000, Math.trunc(limitInput)))).execute();
    if (rows.length === 0) return 0;
    const result = await this.kysely.deleteFrom("chat_outbox").where("cursor", "in", rows.map((row) => row.cursor)).executeTakeFirst();
    return Number(result.numDeletedRows);
  }
}

export type { ChatDatabase, ChatExport, ChatOutboxEvent, ChatOwner, ChatRecord };
