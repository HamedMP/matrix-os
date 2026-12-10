import { CanonicalChatMessagePartSchema, type NotificationPreferences } from "@matrix-os/contracts";
import { sql, type Kysely } from "kysely";
import { ROUTINE_DIRECT_CHAT_ID_PATTERN } from "../bots/routine-direct-chat-identity.js";
import { visibleChatMessagePredicate } from "../chat/records.js";
import type { NotificationEventKind } from "./events-schema.js";
import type { NotificationDatabase } from "./schema.js";

type RunKind = Extract<NotificationEventKind, "reply_finished" | "run_failed">;
export function isTerminalNotification(kind: NotificationEventKind): kind is RunKind {
  return kind === "reply_finished" || kind === "run_failed";
}

export interface CanonicalRunNotification {
  ref: string;
  source: "canonical_chat";
  kind: RunKind;
  chatId: string;
  runId: string;
  dedupeKey: string;
  messageSeq: number | null;
  createdAt: Date;
  expiresAt: Date;
  durationMs: number;
  muted: boolean;
  read: boolean;
  preview?: string;
}

export function runDeliveryTime(createdAt: Date, preferences: NotificationPreferences): number {
  return createdAt.getTime() + (preferences.phone.mode === "always" ? 0 : preferences.phone.replyDelaySeconds * 1000);
}

export function createCanonicalRunSource(db: Kysely<NotificationDatabase>, ownerId: string) {
  return async function findRun(chatId: string, runId: string, kind: RunKind, showPreview = false): Promise<CanonicalRunNotification | undefined> {
    const outcome = kind === "reply_finished" ? "completed" : "failed";
    const { rows: [row] } = await sql<{
      completed_at: Date; started_at: Date; seq: string | null; read: boolean; muted: boolean; preview?: unknown;
    }>`
      SELECT r.completed_at, r.started_at, m.seq,
        COALESCE(s.muted, false) AS muted,
        COALESCE(s.read_through_seq >= m.seq, false) AS read
        ${showPreview && kind === "reply_finished" ? sql`, (
          SELECT value FROM jsonb_array_elements(m.parts) WHERE value->>'type'='text' LIMIT 1
        ) AS preview` : sql``}
      FROM chat_runs r
      JOIN chats c ON c.id=r.chat_id
      LEFT JOIN chat_user_state s ON s.chat_id=c.id AND s.principal_id=${ownerId}
      LEFT JOIN LATERAL (
        SELECT seq ${showPreview && kind === "reply_finished" ? sql`, parts` : sql``}
        FROM chat_messages m
        WHERE m.chat_id=r.chat_id AND m.run_id=r.id AND m.role='assistant'
          AND m.state=${kind === "reply_finished" ? "committed" : "failed"} AND ${visibleChatMessagePredicate("m")}
        ORDER BY m.seq DESC LIMIT 1
      ) m ON true
      WHERE r.id=${runId} AND c.id=${chatId} AND c.owner_type='personal' AND c.owner_id=${ownerId}
        AND c.lifecycle='active' AND c.id !~ ${ROUTINE_DIRECT_CHAT_ID_PATTERN.source}
        AND r.status=${outcome} AND r.completed_at IS NOT NULL
        AND (r.context_snapshot #>> '{projectSetupDraft,mode}') IS DISTINCT FROM 'interview'
    `.execute(db);
    // An empty successful run did not finish a reply. A failure need not have produced an assistant message.
    if (!row || (kind === "reply_finished" && row.seq === null)) return;
    const preview = CanonicalChatMessagePartSchema.safeParse(row.preview);
    return {
      ref: runId, source: "canonical_chat", kind, chatId, runId, dedupeKey: `run:${runId}:${outcome}`,
      messageSeq: row.seq === null ? null : Number(row.seq), createdAt: row.completed_at,
      expiresAt: new Date(row.completed_at.getTime() + 86_400_000),
      durationMs: row.completed_at.getTime() - row.started_at.getTime(), muted: row.muted, read: row.read,
      ...(preview.success && preview.data.type === "text" ? { preview: preview.data.text } : {}),
    };
  };
}
