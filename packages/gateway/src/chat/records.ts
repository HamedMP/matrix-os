import {
  CanonicalChatActiveRunProjectionSchema,
  CanonicalChatMessageSchema,
  CanonicalChatRunActivitySchema,
  CanonicalChatRunSchema,
  CanonicalChatSchema,
  CanonicalChatTurnSchema,
  CanonicalChatProviderBindingSchema,
  ChatFollowUpSuggestionPartSchema,
  type CanonicalChat,
  type CanonicalChatMessage,
  type CanonicalChatLatestSuccessfulCompletion,
  type CanonicalChatProviderBinding,
  type CanonicalChatRun,
  type CanonicalChatRunActivity,
  type CanonicalChatSummary,
  type CanonicalChatTurn,
  type CanonicalChatUserState,
  type CanonicalOwnerScope,
} from "@matrix-os/contracts";
import { sql, type RawBuilder, type Selectable } from "kysely";
import { SLACK_REVIEW_PROPOSAL_MARKER } from "./activity-persistence.js";
import type {
  ChatLegacyImportsTable,
  ChatMigrationsTable,
  ChatMessagesTable,
  ChatOutboxTable,
  ChatRunEventsTable,
  ChatRunsTable,
  ChatTurnsTable,
  ChatsTable,
} from "./database.js";

export type ChatOwner = CanonicalOwnerScope;

export interface ChatRecord {
  importSource?: import("@matrix-os/contracts").CanonicalChatImportSource;
  readState?: import("@matrix-os/contracts").CanonicalChatReadState;
  chat: CanonicalChat;
  projectId?: string;
  providerBinding?: CanonicalChatProviderBinding;
  activeRun?: NonNullable<CanonicalChatSummary["activeRun"]>;
  latestSuccessfulCompletion?: CanonicalChatLatestSuccessfulCompletion;
}

export type ChatOutboxEventType = import("@matrix-os/contracts").CanonicalChatOutboxEventType;

export interface ChatOutboxEvent {
  cursor: number;
  chatId: string;
  revision: number;
  eventType: ChatOutboxEventType;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface ChatLegacyImportRecord {
  sourceKind: string;
  sourceId: string;
  chatId: string;
  sourceHash: string;
  importVersion: number;
  verificationStatus: "pending" | "verified" | "failed";
  updatedAt: string;
}

export interface ChatMigrationRecord {
  migrationId: string;
  phase: string;
  sourceFingerprint: string;
  importedCount: number;
  errorCount: number;
  cutoverAt?: string;
  legacyAliasExpiresAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatExport {
  chat: ChatRecord;
  messages: CanonicalChatMessage[];
  turns: CanonicalChatTurn[];
  runs: CanonicalChatRun[];
  activities: CanonicalChatRunActivity[];
  attachments: Array<{
    id: string;
    messageId: string;
    kind: "file" | "image" | "diff" | "structured_ref";
    label: string;
    mimeType?: string;
    sizeBytes?: number;
  }>;
}

export function asIso(value: Date | string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function parseJson<T>(value: unknown): T {
  return (typeof value === "string" ? JSON.parse(value) : value) as T;
}

export function jsonb(value: unknown): RawBuilder<unknown> {
  return sql`${JSON.stringify(value)}::jsonb`;
}

/** Private interview turns and rewound messages (spec 2783 R2) are excluded from the transcript and its read state. */
export function visibleChatMessagePredicate(alias = "chat_messages"): RawBuilder<boolean> {
  const chatId = sql.ref<string>(`${alias}.chat_id`);
  const turnId = sql.ref<string>(`${alias}.turn_id`);
  const rewoundBy = sql.ref<string>(`${alias}.rewound_by`);
  return sql<boolean>`(${rewoundBy} IS NULL AND NOT EXISTS (
    SELECT 1 FROM chat_runs AS interview_run
    WHERE interview_run.chat_id = ${chatId}
      AND interview_run.turn_id = ${turnId}
      AND interview_run.context_snapshot #>> '{projectSetupDraft,mode}' = 'interview'
  ))`;
}

/** Rewound rows only. Execution reads use it where a private interview turn must stay readable to its own run. */
export function notRewoundChatMessage(alias = "chat_messages"): RawBuilder<boolean> {
  return sql<boolean>`${sql.ref(`${alias}.rewound_by`)} IS NULL`;
}

/** Records that hang off a message (its attachments, the Turn it opened) are visible only while that message is. */
export function visibleChatMessageRef(messageIdColumn: string): RawBuilder<boolean> {
  return sql<boolean>`EXISTS (SELECT 1 FROM chat_messages AS owning_message
    WHERE owning_message.id = ${sql.ref(messageIdColumn)} AND ${visibleChatMessagePredicate("owning_message")})`;
}

/**
 * A Run, and the activity it recorded, stays hidden while its reply or its Turn's input is rewound. A Run the rewind
 * cut between two of its replies stays: its retained reply is visible and `notAfterRewindCut` hides the rest.
 */
export function notRewoundRunRef(chatId: string | RawBuilder<unknown>, runIdColumn: string): RawBuilder<boolean> {
  const runId = sql.ref(runIdColumn);
  return sql<boolean>`NOT EXISTS (SELECT 1 FROM chat_messages AS rewound_message
    WHERE rewound_message.chat_id = ${chatId} AND rewound_message.rewound_by IS NOT NULL
      AND ((rewound_message.run_id = ${runId} AND NOT EXISTS (SELECT 1 FROM chat_rewinds AS retaining_rewind
          WHERE retaining_rewind.id = rewound_message.rewound_by AND retaining_rewind.retained_run_id = ${runId}))
        OR rewound_message.id = (
        SELECT rewound_turn.input_message_id FROM chat_turns AS rewound_turn
        JOIN chat_runs AS rewound_run ON rewound_run.turn_id = rewound_turn.id WHERE rewound_run.id = ${runId})))`;
}

/** Attempts of an applied rewind's anchor Turn that ran after its cut (spec 2783 R2). Undo brings them back. */
export function notRewoundAttempt(runAlias = "chat_runs"): RawBuilder<boolean> {
  const ref = (column: string) => sql.ref(`${runAlias}.${column}`);
  return sql<boolean>`NOT EXISTS (SELECT 1 FROM chat_rewinds AS attempt_cut
    WHERE attempt_cut.chat_id = ${ref("chat_id")} AND attempt_cut.status = 'applied'
      AND attempt_cut.anchor_turn_id = ${ref("turn_id")}
      AND ${ref("attempt")} > attempt_cut.hidden_after_attempt AND ${ref("attempt")} <= attempt_cut.hidden_through_attempt)`;
}

/** The activity row's current state was written at or before every applied cut that retains its Run. */
function currentStateBeforeRewindCut(eventAlias: string): RawBuilder<boolean> {
  const ref = (column: string) => sql.ref(`${eventAlias}.${column}`);
  return sql<boolean>`NOT EXISTS (SELECT 1 FROM chat_rewinds AS activity_cut
    WHERE activity_cut.chat_id = ${ref("chat_id")} AND activity_cut.status = 'applied'
      AND activity_cut.retained_run_id = ${ref("run_id")} AND ${runEventWritePosition(eventAlias)} > activity_cut.retained_run_seq)`;
}

/** The newest kept state of an activity at or before the tightest applied cut retaining its Run. */
function keptStateAtRewindCut(eventAlias: string, column: "event" | "write_seq"): RawBuilder<unknown> {
  const ref = (name: string) => sql.ref(`${eventAlias}.${name}`);
  return sql`(SELECT ${sql.ref(`cut_version.${column}`)} FROM chat_run_event_versions AS cut_version
    WHERE cut_version.event_id = ${ref("id")} AND cut_version.write_seq <= (SELECT min(activity_cut.retained_run_seq)
      FROM chat_rewinds AS activity_cut WHERE activity_cut.chat_id = ${ref("chat_id")} AND activity_cut.status = 'applied'
        AND activity_cut.retained_run_id = ${ref("run_id")})
    ORDER BY cut_version.write_seq DESC LIMIT 1)`;
}

/**
 * Activity a retained Run recorded after the reply an applied rewind cut to. An activity rewritten after the cut stays
 * when it existed at the cut (`runEventAtRewindCut` shows that state). Undo brings the rest back.
 */
export function notAfterRewindCut(eventAlias = "chat_run_events"): RawBuilder<boolean> {
  return sql<boolean>`(${currentStateBeforeRewindCut(eventAlias)} OR ${keptStateAtRewindCut(eventAlias, "write_seq")} IS NOT NULL)`;
}

/** The activity payload a reader shows: its state at an applied cut that retains its Run, else its current state. */
export function runEventAtRewindCut(eventAlias = "chat_run_events"): RawBuilder<Selectable<ChatRunEventsTable>["event"]> {
  return sql<Selectable<ChatRunEventsTable>["event"]>`CASE WHEN ${currentStateBeforeRewindCut(eventAlias)} THEN ${sql.ref(`${eventAlias}.event`)}
    ELSE ${keptStateAtRewindCut(eventAlias, "event")} END`;
}

/** `chat_run_events` columns for a reader that applies rewind cuts; `event` is the state at the cut. */
export function visibleRunEventColumns(eventAlias = "chat_run_events") {
  const column = <C extends "id" | "chat_id" | "run_id" | "run_seq" | "write_seq" | "occurred_at" | "slack_review_proposal">(name: C) =>
    sql.ref<Selectable<ChatRunEventsTable>[C]>(`${eventAlias}.${name}`).as(name);
  return [column("id"), column("chat_id"), column("run_id"), column("run_seq"), column("write_seq"), column("occurred_at"), column("slack_review_proposal"),
    runEventAtRewindCut(eventAlias).as("event")] as const;
}

/**
 * Where an activity row last changed in its Run's write order. A rewrite in place (a tool finishing) keeps its display
 * `run_seq` but moves this position, so a cut taken before the rewrite hides the rewritten row. Rows written before
 * `write_seq` existed fall back to `run_seq`, which was the same counter.
 */
function runEventWritePosition(alias: string): RawBuilder<number> {
  return sql<number>`COALESCE(${sql.ref(`${alias}.write_seq`)}, ${sql.ref(`${alias}.run_seq`)})`;
}

/** Which Runs a reader sees after a rewind. Detail and export both apply this one rule, so they never disagree. */
export function visibleRunPredicate(runAlias = "chat_runs"): RawBuilder<boolean> {
  return sql<boolean>`(${notRewoundRunRef(sql.ref(`${runAlias}.chat_id`), `${runAlias}.id`)} AND ${notRewoundAttempt(runAlias)})`;
}

/** Activity of a visible Run, up to the cut of an applied rewind that retained the Run. */
export function visibleRunActivityPredicate(eventAlias = "chat_run_events"): RawBuilder<boolean> {
  return sql<boolean>`(${notAfterRewindCut(eventAlias)} AND EXISTS (SELECT 1 FROM chat_runs AS activity_run
    WHERE activity_run.id = ${sql.ref(`${eventAlias}.run_id`)} AND ${visibleRunPredicate("activity_run")}))`;
}

/**
 * The Run's latest activity write position, stamped on a reply it writes. Every writer holds the Chat lock that
 * activity writes take, so this is exactly the activity recorded, or last rewritten, before the reply's text.
 */
export function currentRunActivitySeq(runId: string): RawBuilder<number> {
  return sql<number>`(SELECT COALESCE(max(${runEventWritePosition("chat_run_events")}), 0) FROM chat_run_events WHERE run_id = ${runId})`;
}

/** The write position for the next activity insert or rewrite of a Run, under the Chat lock. */
export function nextRunActivityWriteSeq(runId: string): RawBuilder<number> {
  return sql<number>`(${currentRunActivitySeq(runId)} + 1)`;
}

/** Stored server receipts count as incoming; user text/metadata never does. */
export function incomingChatMessagePredicate(alias = "chat_messages"): RawBuilder<boolean> {
  const role = sql.ref<string>(`${alias}.role`), parts = sql.ref(`${alias}.parts`), state = sql.ref<string>(`${alias}.state`);
  const chatId = sql.ref<string>(`${alias}.chat_id`), runId = sql.ref<string>(`${alias}.run_id`);
  return sql<boolean>`((${state}='committed' AND (${role}='assistant' OR (${role}='system'
    AND ${parts} @> '[{"type":"routine_receipt","engine":"matrix"}]'::jsonb)))
    OR (${state}='failed' AND ${role}='assistant' AND EXISTS (
      SELECT 1 FROM chat_runs failed_run WHERE failed_run.chat_id=${chatId} AND failed_run.id=${runId} AND failed_run.status='failed'
    )))
    AND ${visibleChatMessagePredicate(alias)}`;
}

export function messageSearchText(message: CanonicalChatMessage): string {
  return message.parts
    .flatMap((part) => {
      if (part.type === "text" || part.type === "summary") return [part.text];
      if (part.type === "status") return [part.label, part.detail ?? ""];
      return [];
    })
    .join("\n")
    .slice(0, 96 * 1024);
}

export function messageAttribution(message: CanonicalChatMessage): {
  actor_id: string | null;
  purpose: "discussion" | "ai_request" | "assistant" | "system";
} {
  return {
    actor_id: message.actorId ?? null,
    purpose: message.purpose
      ?? (message.role === "user" ? "ai_request" : message.role === "assistant" ? "assistant" : "system"),
  };
}

export function toChatRecord(
  row: Selectable<ChatsTable>,
  activeRun?: Selectable<ChatRunsTable>,
  userState?: CanonicalChatUserState,
  latestSuccessfulCompletionRow?: Pick<Selectable<ChatRunsTable>, "id" | "completed_at">,
  attentionAcknowledgedAt?: Date | string | null,
): ChatRecord {
  const chat = CanonicalChatSchema.parse({
    id: row.id,
    ownerScope: { type: row.owner_type, ownerId: row.owner_id },
    title: row.title,
    titleVersion: Number(row.title_version),
    activityAt: asIso(row.activity_at),
    lifecycle: row.lifecycle,
    ...(row.archived_at ? { archivedAt: asIso(row.archived_at) } : {}),
    attention: row.attention,
    revision: Number(row.revision),
    messageCount: Number(row.message_count),
    ...(row.collaboration === null ? {} : { collaboration: parseJson(row.collaboration) }),
    userState: userState
      ?? (row.user_state === null
        ? { readThroughSeq: 0, pinned: false, muted: false }
        : parseJson(row.user_state)),
    ...(row.shell_state === null ? {} : { shellState: parseJson(row.shell_state) }),
    ...(row.fork_provenance === null ? {} : { forkProvenance: parseJson(row.fork_provenance) }),
    ...(row.last_message_preview === null ? {} : { lastMessagePreview: row.last_message_preview }),
    ...(row.current_selection === null ? {} : { currentSelection: parseJson(row.current_selection) }),
    createdAt: asIso(row.created_at),
    updatedAt: asIso(row.updated_at),
  });
  const providerBinding = row.bound_driver_kind && row.bound_instance_id && row.bound_at_turn_id
    ? CanonicalChatProviderBindingSchema.parse({
        driverKind: row.bound_driver_kind,
        instanceId: row.bound_instance_id,
        lockedAtTurnId: row.bound_at_turn_id,
      })
    : undefined;
  const completion = projectSuccessfulCompletion(latestSuccessfulCompletionRow, attentionAcknowledgedAt);
  return {
    chat,
    ...(row.project_id === null ? {} : { projectId: row.project_id }),
    ...(providerBinding ? { providerBinding } : {}),
    ...(activeRun ? {
      activeRun: CanonicalChatActiveRunProjectionSchema.parse({
        runId: activeRun.id,
        turnId: activeRun.turn_id,
        status: activeRun.status,
      }),
    } : {}),
    ...(completion ? { latestSuccessfulCompletion: completion } : {}),
  };
}

/** Completion acknowledgement is shared by canonical details and navigation summaries. */
export function projectSuccessfulCompletion(
  row: { id: string; completed_at: Date | string | null } | undefined,
  attentionAcknowledgedAt?: Date | string | null,
): CanonicalChatLatestSuccessfulCompletion | undefined {
  const completedAt = asIso(row?.completed_at);
  const acknowledgedAt = asIso(attentionAcknowledgedAt);
  return row && completedAt ? { runId: row.id, completedAt,
    unacknowledged: acknowledgedAt === undefined || acknowledgedAt < completedAt } : undefined;
}

export function toMessage(row: Selectable<ChatMessagesTable>): CanonicalChatMessage {
  return CanonicalChatMessageSchema.parse({
    id: row.id,
    chatId: row.chat_id,
    seq: Number(row.seq),
    role: row.role,
    state: row.state,
    ...(row.actor_id === null ? {} : { actorId: row.actor_id }),
    purpose: row.purpose,
    ...(row.turn_id === null ? {} : { turnId: row.turn_id }),
    ...(row.run_id === null ? {} : { runId: row.run_id }),
    parts: parseJson(row.parts),
    createdAt: asIso(row.created_at),
  });
}

/** Attach private composer metadata to a response without widening storage. */
export function withChatFollowUpSuggestion(message: CanonicalChatMessage, text: unknown): CanonicalChatMessage {
  if (typeof text !== "string") return message;
  const suggestion = ChatFollowUpSuggestionPartSchema.safeParse({ type: "follow_up_suggestion", text, grounded: true });
  if (!suggestion.success) return message;
  const projected = CanonicalChatMessageSchema.safeParse({ ...message, parts: [...message.parts, suggestion.data] });
  return projected.success ? projected.data : message;
}

export function toTurn(row: Selectable<ChatTurnsTable>): CanonicalChatTurn {
  return CanonicalChatTurnSchema.parse({
    id: row.id,
    chatId: row.chat_id,
    clientRequestId: row.client_request_id,
    baseMessageSeq: Number(row.base_message_seq),
    inputMessageId: row.input_message_id,
    status: row.status,
    createdAt: asIso(row.created_at),
    updatedAt: asIso(row.updated_at),
  });
}

export function toRun(row: Selectable<ChatRunsTable>): CanonicalChatRun {
  return CanonicalChatRunSchema.parse({
    id: row.id,
    chatId: row.chat_id,
    turnId: row.turn_id,
    attempt: row.attempt,
    driverKind: row.driver_kind,
    instanceId: row.instance_id,
    selection: parseJson(row.selection),
    interactionMode: row.interaction_mode,
    permissionMode: row.permission_mode,
    ...(row.execution_root === null ? {} : { executionRoot: parseJson(row.execution_root) }),
    ...(row.execution_root_fingerprint === null
      ? {}
      : { executionRootFingerprint: row.execution_root_fingerprint }),
    status: row.status,
    ...(row.outcome === null ? {} : { outcome: row.outcome }),
    ...(row.started_at === null ? {} : { startedAt: asIso(row.started_at) }),
    ...(row.completed_at === null ? {} : { completedAt: asIso(row.completed_at) }),
    historyBoundarySeq: Number(row.history_boundary_seq),
    ...(row.context_snapshot == null ? {} : { context: parseJson(row.context_snapshot) }),
    capabilitySnapshot: parseJson(row.capability_snapshot),
    createdAt: asIso(row.created_at),
    updatedAt: asIso(row.updated_at),
  });
}

export function toActivity(row: Selectable<ChatRunEventsTable>, includeSlackReviewProposal = false): CanonicalChatRunActivity | null {
  const storedEvent = parseJson<unknown>(row.event);
  const event = row.run_seq === null || typeof storedEvent !== "object" || storedEvent === null
    ? storedEvent
    : { ...storedEvent, sequence: Number(row.run_seq) };
  const parsed = CanonicalChatRunActivitySchema.safeParse(event);
  if (parsed.success) {
    if (includeSlackReviewProposal && parsed.data.type === "agent.activity" && parsed.data.activityId === SLACK_REVIEW_PROPOSAL_MARKER
      && row.slack_review_proposal != null) {
      const proposal = CanonicalChatRunActivitySchema.safeParse(parseJson<unknown>(row.slack_review_proposal));
      if (proposal.success && proposal.data.type === "bot.draft.proposed" && "slackReviewPolicy" in proposal.data.patch
        && proposal.data.id === row.id && proposal.data.chatId === row.chat_id && proposal.data.runId === row.run_id
        && proposal.data.sequence === parsed.data.sequence && proposal.data.occurredAt === parsed.data.occurredAt) return proposal.data;
    }
    return parsed.data;
  }
  if (
    typeof event === "object"
    && event !== null
    && "type" in event
    && event.type === "terminal.bound"
    && !("terminalSessionCreatedAt" in event)
  ) {
    return null;
  }
  return CanonicalChatRunActivitySchema.parse(event);
}

export function toActivities(
  rows: readonly Selectable<ChatRunEventsTable>[],
  record: ChatRecord,
): CanonicalChatRunActivity[] {
  const includeSlackReviewProposal = record.chat.ownerScope.type === "personal" && !record.chat.collaboration && !record.projectId;
  return rows.flatMap((row) => {
    const activity = toActivity(row, includeSlackReviewProposal);
    return activity ? [activity] : [];
  });
}

export function toOutbox(row: Omit<Selectable<ChatOutboxTable>, "revision_run_id">): ChatOutboxEvent {
  return {
    cursor: Number(row.cursor),
    chatId: row.chat_id,
    revision: Number(row.revision),
    eventType: row.event_type as ChatOutboxEventType,
    payload: parseJson<Record<string, unknown>>(row.payload),
    createdAt: asIso(row.created_at) ?? new Date(0).toISOString(),
  };
}

export function toLegacyImport(row: Selectable<ChatLegacyImportsTable>): ChatLegacyImportRecord {
  return {
    sourceKind: row.source_kind,
    sourceId: row.source_id,
    chatId: row.chat_id,
    sourceHash: row.source_hash,
    importVersion: row.import_version,
    verificationStatus: row.verification_status,
    updatedAt: asIso(row.updated_at) ?? new Date(0).toISOString(),
  };
}

export function toMigration(row: Selectable<ChatMigrationsTable>): ChatMigrationRecord {
  return {
    migrationId: row.migration_id,
    phase: row.phase,
    sourceFingerprint: row.source_fingerprint,
    importedCount: row.imported_count,
    errorCount: row.error_count,
    ...(row.cutover_at === null ? {} : { cutoverAt: asIso(row.cutover_at) }),
    ...(row.legacy_alias_expires_at === null ? {} : { legacyAliasExpiresAt: asIso(row.legacy_alias_expires_at) }),
    createdAt: asIso(row.created_at) ?? new Date(0).toISOString(),
    updatedAt: asIso(row.updated_at) ?? new Date(0).toISOString(),
  };
}
