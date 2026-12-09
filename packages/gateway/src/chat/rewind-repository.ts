import { randomUUID } from "node:crypto";
import { sql, type Transaction } from "kysely";
import {
  CanonicalChatIdSchema, CanonicalChatRewindIdSchema, CanonicalRewindChatRequestSchema, CanonicalUndoRewindRequestSchema,
  type CanonicalChatRewind, type CanonicalRewindChatRequest, type CanonicalUndoRewindRequest,
} from "@matrix-os/contracts";
import type { ChatDatabase } from "./database.js";
import { ChatBusyError, ChatConflictError, ChatNotFoundError } from "./errors.js";
import { visibleChatMessagePredicate, type ChatOwner, type ChatRecord } from "./records.js";
import type { ChatRepository } from "./repository.js";

/** Undo is no longer possible (a turn was admitted since), or there is nothing after the chosen reply. */
export class ChatRewindUnavailableError extends Error {
  constructor(readonly reason: "nothing_to_rewind" | "undo_expired" | "target") {
    super("Rewind unavailable"); this.name = "ChatRewindUnavailableError";
  }
}

const ACTIVE_RUNS = ["accepted", "running", "waiting_for_approval", "waiting_for_input"];

interface RewindRow {
  id: string; chat_id: string; through_message_id: string; through_seq: string; hidden_messages: number;
  revision_after: string; status: "applied" | "undone"; files_restored: boolean; created_at: string | Date;
}

// Chats written before last_turn_revision was introduced use the existing admission events.
const undoAvailable = sql<boolean>`(CASE WHEN c.last_turn_revision IS NOT NULL THEN c.last_turn_revision <= r.revision_after
  ELSE NOT EXISTS (SELECT 1 FROM chat_outbox admission WHERE admission.chat_id = r.chat_id
    AND admission.event_type = 'turn.accepted' AND admission.revision > r.revision_after) END)
  AND NOT EXISTS (SELECT 1 FROM chat_rewinds newer WHERE newer.chat_id = r.chat_id AND newer.revision_after > r.revision_after)`;

function toRewind(row: RewindRow): CanonicalChatRewind {
  return {
    id: row.id, chatId: row.chat_id, throughMessageId: row.through_message_id, throughSeq: Number(row.through_seq),
    hiddenMessages: row.hidden_messages, revisionAfter: Number(row.revision_after), status: row.status,
    filesRestored: row.files_restored, createdAt: new Date(row.created_at).toISOString(),
  };
}

export interface ChatRewindResult { rewind: CanonicalChatRewind; record: ChatRecord }

interface RewindTarget {
  id: string; seq: string; search_text: string; turn_id: string | null; run_id: string | null; run_activity_seq: string | null;
}

interface RewindCut {
  anchorTurnId: string | null; hiddenAfterAttempt: number | null; hiddenThroughAttempt: number | null;
  retainedRunId: string | null; retainedRunSeq: string | null;
}

/**
 * R2 rewind with Undo. Every write takes the chat row lock first (chat → messages → adapter state), checks the
 * revision in the same transaction, and never runs a cancel, git or harness call inside it. Rewound messages are
 * kept (hidden by the shared visibility predicate); `message_count` keeps tracking the highest seq because turn
 * admission allocates the next seq from it.
 */
export class ChatRewindRepository {
  constructor(private readonly chats: ChatRepository) {}

  private async lockChat(tx: Transaction<ChatDatabase>, owner: ChatOwner, chatId: string) {
    const row = await sql<{ revision: string; lifecycle: string }>`SELECT revision::text AS revision, lifecycle FROM chats
      WHERE id=${chatId} AND owner_type=${owner.type} AND owner_id=${owner.ownerId} FOR UPDATE`.execute(tx);
    if (!row.rows[0]) throw new ChatNotFoundError(chatId);
    return { revision: Number(row.rows[0].revision), lifecycle: row.rows[0].lifecycle };
  }

  async rewind(owner: ChatOwner, chatIdInput: string, input: CanonicalRewindChatRequest): Promise<ChatRewindResult> {
    const chatId = CanonicalChatIdSchema.parse(chatIdInput);
    const request = CanonicalRewindChatRequestSchema.parse(input);
    const rewindId = await this.chats.withTransaction(async (scoped) => {
      const tx = scoped.kysely as Transaction<ChatDatabase>;
      await sql`SET LOCAL statement_timeout = '3s'`.execute(tx);
      const chat = await this.lockChat(tx, owner, chatId);
      const prior = await sql<{ id: string }>`SELECT id FROM chat_rewinds WHERE chat_id=${chatId} AND client_request_id=${request.clientRequestId}`.execute(tx);
      if (prior.rows[0]) return prior.rows[0].id;
      // Busy is checked before the revision: a running reply moves the revision with every delta, and the caller
      // needs to know a run is the reason, so it can offer "Stop and rewind".
      const activeRunId = await this.activeRunId(tx, chatId);
      if (activeRunId) throw new ChatBusyError(chatId, activeRunId);
      await this.assertRewindBoundary(tx, chatId, chat, request);
      const target = await this.rewindTarget(tx, chatId, request.throughMessageId);
      const id = `rwd_${randomUUID().replaceAll("-", "")}`;
      const hidden = await sql<{ id: string; run_id: string | null }>`UPDATE chat_messages SET rewound_by=${id}
        WHERE chat_id=${chatId} AND seq > ${target.seq}::bigint AND rewound_by IS NULL RETURNING id, run_id`.execute(tx);
      const hiddenCount = hidden.rows.length;
      if (hiddenCount === 0) throw new ChatRewindUnavailableError("nothing_to_rewind");
      const cut = await this.turnCut(tx, chatId, target, hidden.rows);
      // The stale native session must never be resumed: the next run starts fresh with canonical replay.
      await sql`UPDATE chat_run_adapter_state SET invalidated_at=now()
        WHERE invalidated_at IS NULL AND run_id IN (SELECT id FROM chat_runs WHERE chat_id=${chatId})`.execute(tx);
      const revisionAfter = chat.revision + 1;
      await sql`UPDATE chats SET revision=${revisionAfter}, last_message_preview=${target.search_text.slice(0, 280) || null},
        updated_at=now() WHERE id=${chatId} AND revision=${chat.revision}`.execute(tx);
      await sql`INSERT INTO chat_rewinds (id, chat_id, owner_type, owner_id, client_request_id, through_message_id, through_seq,
          hidden_messages, revision_after, status, anchor_turn_id, hidden_after_attempt, hidden_through_attempt,
          retained_run_id, retained_run_seq)
        VALUES (${id}, ${chatId}, ${owner.type}, ${owner.ownerId}, ${request.clientRequestId}, ${request.throughMessageId},
          ${target.seq}::bigint, ${hiddenCount}, ${revisionAfter}, 'applied', ${cut.anchorTurnId}, ${cut.hiddenAfterAttempt},
          ${cut.hiddenThroughAttempt}, ${cut.retainedRunId}, ${cut.retainedRunSeq}::bigint)`.execute(tx);
      await scoped.appendOutboxEvent(owner, chatId, revisionAfter, "chat.updated", { rewound: hiddenCount });
      return id;
    });
    return this.result(owner, chatId, rewindId);
  }

  /** Validate before calling the external canceller. The write repeats validation under the chat lock. */
  async runToCancel(owner: ChatOwner, chatId: string, request: CanonicalRewindChatRequest): Promise<string | undefined> {
    if (!request.cancelRunId) return undefined;
    return this.chats.withTransaction(async (scoped) => {
      const tx = scoped.kysely as Transaction<ChatDatabase>;
      await sql`SET LOCAL statement_timeout = '3s'`.execute(tx);
      const chat = await this.lockChat(tx, owner, chatId);
      const prior = await sql`SELECT 1 FROM chat_rewinds WHERE chat_id=${chatId} AND client_request_id=${request.clientRequestId}`.execute(tx);
      if (prior.rows.length) return undefined;
      const activeRunId = await this.activeRunId(tx, chatId);
      if (activeRunId && activeRunId !== request.cancelRunId) throw new ChatConflictError(chatId, chat.revision);
      await this.assertRewindBoundary(tx, chatId, chat, request);
      await this.rewindTarget(tx, chatId, request.throughMessageId);
      return activeRunId;
    });
  }

  /**
   * What the cut hides inside its own Turn, read under the rewind's Chat lock. Attempts of the anchor Turn that ran
   * after the cut are hidden by number, so a retry admitted after the rewind stays visible. The retained reply's Run
   * keeps the activity it recorded up to that reply's last text.
   */
  private async turnCut(
    tx: Transaction<ChatDatabase>, chatId: string, target: RewindTarget, hidden: Array<{ run_id: string | null }>,
  ): Promise<RewindCut> {
    const none: RewindCut = { anchorTurnId: null, hiddenAfterAttempt: null, hiddenThroughAttempt: null, retainedRunId: null, retainedRunSeq: null };
    if (!target.turn_id) return none;
    const attempts = await sql<{ after: number | null; through: number | null }>`SELECT
        CASE WHEN ${target.run_id}::text IS NOT NULL
          THEN (SELECT attempt FROM chat_runs WHERE chat_id=${chatId} AND id=${target.run_id})
          WHEN turn.input_message_id = ${target.id} THEN 0 END AS after,
        (SELECT max(attempt) FROM chat_runs WHERE chat_id=${chatId} AND turn_id=turn.id) AS through
      FROM chat_turns turn WHERE turn.chat_id=${chatId} AND turn.id=${target.turn_id}`.execute(tx);
    const after = attempts.rows[0]?.after ?? null;
    const through = attempts.rows[0]?.through ?? null;
    const hidesAttempts = after !== null && through !== null && Number(through) > Number(after);
    // The retained reply's Run keeps only the activity it recorded up to that reply, whether the hidden suffix holds
    // more of its replies or only later Runs' messages: its post-reply activity is after the cut either way. A legacy
    // reply with no stamp cannot place its Run's activity, so it is cut only when the Run's own later replies hide.
    const ownRepliesHidden = hidden.some((row) => row.run_id === target.run_id);
    const retainsRun = target.run_id !== null && (target.run_activity_seq !== null || ownRepliesHidden);
    return {
      anchorTurnId: hidesAttempts ? target.turn_id : null,
      hiddenAfterAttempt: hidesAttempts ? Number(after) : null,
      hiddenThroughAttempt: hidesAttempts ? Number(through) : null,
      retainedRunId: retainsRun ? target.run_id : null,
      // A reply stored before sequences were stamped proves no activity preceded it, so the cut keeps none.
      retainedRunSeq: retainsRun ? target.run_activity_seq ?? "0" : null,
    };
  }

  private async rewindTarget(tx: Transaction<ChatDatabase>, chatId: string, messageId: string): Promise<RewindTarget> {
    const result = await sql<RewindTarget & { has_suffix: boolean }>`SELECT target.id, target.seq::text AS seq, target.search_text,
      target.turn_id, target.run_id, target.run_activity_seq::text AS run_activity_seq,
      EXISTS (SELECT 1 FROM chat_messages suffix WHERE suffix.chat_id = target.chat_id AND suffix.seq > target.seq
        AND ${visibleChatMessagePredicate("suffix")}) AS has_suffix
      FROM chat_messages target WHERE target.chat_id = ${chatId} AND target.id = ${messageId}
        AND target.state = 'committed' AND ${visibleChatMessagePredicate("target")}`.execute(tx);
    const target = result.rows[0];
    if (!target) throw new ChatRewindUnavailableError("target");
    if (!target.has_suffix) throw new ChatRewindUnavailableError("nothing_to_rewind");
    return target;
  }

  private async activeRunId(tx: Transaction<ChatDatabase>, chatId: string): Promise<string | undefined> {
    const active = await sql<{ id: string }>`SELECT id FROM chat_runs WHERE chat_id=${chatId} AND status IN (${sql.join(ACTIVE_RUNS)})`.execute(tx);
    return active.rows[0]?.id;
  }

  private async assertRewindBoundary(
    tx: Transaction<ChatDatabase>, chatId: string, chat: { revision: number; lifecycle: string }, request: CanonicalRewindChatRequest,
  ): Promise<void> {
    const conflict = () => new ChatConflictError(chatId, chat.revision);
    if (chat.lifecycle !== "active" || request.baseRevision > chat.revision) throw conflict();
    if (!request.cancelRunId) {
      if (request.baseRevision !== chat.revision) throw conflict();
      return;
    }
    const run = await sql`SELECT 1 FROM chat_runs WHERE chat_id=${chatId} AND id=${request.cancelRunId}`.execute(tx);
    if (!run.rows.length) throw conflict();
    if (request.baseRevision === chat.revision) return;
    // Every intervening revision must be attributable to output or completion of the confirmed run.
    // In particular, turn.accepted is never allowed (including an admission of the confirmed run).
    const revisions = await sql<{ covered: string; incompatible: boolean }>`SELECT count(DISTINCT revision)::text AS covered,
      coalesce(bool_or(NOT (event_type IN ('run.message', 'run.activity', 'run.completed', 'run.failed', 'run.aborted')
        AND coalesce(coalesce(revision_run_id, payload->>'runId') = ${request.cancelRunId}, false))), false) AS incompatible
      FROM chat_outbox WHERE chat_id=${chatId} AND revision > ${request.baseRevision} AND revision <= ${chat.revision}
        AND event_type NOT IN ('chat.user_state_updated', 'chat.memory.remembered')`.execute(tx);
    const boundary = revisions.rows[0]!;
    if (boundary.incompatible || Number(boundary.covered) !== chat.revision - request.baseRevision) throw conflict();
  }

  /** Validate Undo against later admissions and rewinds while holding the chat lock. */
  async undo(owner: ChatOwner, chatIdInput: string, rewindIdInput: string, input: CanonicalUndoRewindRequest): Promise<ChatRewindResult> {
    const chatId = CanonicalChatIdSchema.parse(chatIdInput);
    const rewindId = CanonicalChatRewindIdSchema.parse(rewindIdInput);
    CanonicalUndoRewindRequestSchema.parse(input);
    await this.chats.withTransaction(async (scoped) => {
      const tx = scoped.kysely as Transaction<ChatDatabase>;
      await sql`SET LOCAL statement_timeout = '3s'`.execute(tx);
      const chat = await this.lockChat(tx, owner, chatId);
      const row = await sql<RewindRow & { undo_available: boolean }>`SELECT r.*, (${undoAvailable}) AS undo_available
        FROM chat_rewinds r JOIN chats c ON c.id = r.chat_id WHERE r.id=${rewindId} AND r.chat_id=${chatId}`.execute(tx);
      const rewind = row.rows[0];
      if (!rewind) throw new ChatNotFoundError(chatId);
      if (rewind.status === "undone") return;
      if (!rewind.undo_available) {
        throw new ChatRewindUnavailableError("undo_expired");
      }
      const revision = chat.revision + 1;
      await sql`UPDATE chat_messages SET rewound_by=NULL WHERE chat_id=${chatId} AND rewound_by=${rewindId}`.execute(tx);
      const last = await sql<{ search_text: string }>`SELECT search_text FROM chat_messages WHERE chat_id=${chatId} AND rewound_by IS NULL
        ORDER BY seq DESC LIMIT 1`.execute(tx);
      await sql`UPDATE chats SET revision=${revision}, last_message_preview=${last.rows[0]?.search_text.slice(0, 280) || null}, updated_at=now()
        WHERE id=${chatId} AND revision=${chat.revision}`.execute(tx);
      await sql`UPDATE chat_rewinds SET status='undone', undone_at=now() WHERE id=${rewindId}`.execute(tx);
      await scoped.appendOutboxEvent(owner, chatId, revision, "chat.updated", { rewindUndone: rewindId });
    });
    return this.result(owner, chatId, rewindId);
  }

  /** The newest applied rewind whose Undo is still available, so a reload keeps offering it. */
  async latest(owner: ChatOwner, chatIdInput: string): Promise<CanonicalChatRewind | null> {
    const chatId = CanonicalChatIdSchema.parse(chatIdInput);
    const row = await sql<RewindRow>`SELECT r.* FROM chat_rewinds r JOIN chats c ON c.id = r.chat_id
      WHERE r.chat_id=${chatId} AND c.owner_type=${owner.type} AND c.owner_id=${owner.ownerId}
        AND r.status='applied' AND ${undoAvailable}
      ORDER BY r.revision_after DESC LIMIT 1`.execute(this.chats.kysely);
    return row.rows[0] ? toRewind(row.rows[0]) : null;
  }

  private async result(owner: ChatOwner, chatId: string, rewindId: string): Promise<ChatRewindResult> {
    const row = await sql<RewindRow>`SELECT * FROM chat_rewinds WHERE id=${rewindId}`.execute(this.chats.kysely);
    const record = await this.chats.get(owner, chatId);
    if (!row.rows[0] || !record) throw new ChatNotFoundError(chatId);
    return { rewind: toRewind(row.rows[0]), record };
  }
}
