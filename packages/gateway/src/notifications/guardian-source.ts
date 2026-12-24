import { sql, type Kysely } from "kysely";
import type { NotificationEvent } from "./repository.js";
import type { NotificationDatabase } from "./schema.js";

/** A Guardian tip (spec 2711) appended to the owner's "Matrix Guardian" chat. */
export interface GuardianTipNotification {
  ref: string;
  source: "canonical_chat";
  kind: "guardian_tip";
  chatId: string;
  runId: null;
  dedupeKey: string;
  messageSeq: number;
  createdAt: Date;
  expiresAt: Date;
  read?: boolean;
  muted?: boolean;
  preview?: undefined;
}

const GUARDIAN_TIP_TTL_MS = 24 * 60 * 60_000;

export function guardianTipNotification(input: {
  messageId: string; guardianMessageId: string; chatId: string; messageSeq: number; createdAt: Date;
}): GuardianTipNotification {
  return {
    ref: input.messageId, source: "canonical_chat", kind: "guardian_tip", chatId: input.chatId, runId: null,
    dedupeKey: `guardian:${input.guardianMessageId}`, messageSeq: input.messageSeq,
    createdAt: input.createdAt, expiresAt: new Date(input.createdAt.getTime() + GUARDIAN_TIP_TTL_MS),
  };
}

/**
 * Pending while the Guardian chat is active and the tip is unread; undefined once it no longer needs a push.
 * Muted when either the chat is muted or Setup tips is off (guardian_local_state, read at send time so a tip
 * waiting out the phone reply delay is suppressed if the owner turns tips off meanwhile).
 */
export function createGuardianTipSource(db: Kysely<NotificationDatabase>, ownerId: string) {
  return async function pendingGuardianTip(event: NotificationEvent): Promise<GuardianTipNotification | undefined> {
    if (!event.chat_id || event.message_seq === null) return undefined;
    const { rows: [row] } = await sql<{ read: boolean; muted: boolean }>`
      SELECT COALESCE(s.read_through_seq >= ${event.message_seq}, false) AS read,
        (COALESCE(s.muted, false) OR COALESCE(g.muted, false)) AS muted
      FROM chats c
      LEFT JOIN chat_user_state s ON s.chat_id=c.id AND s.principal_id=${ownerId}
      LEFT JOIN guardian_local_state g ON g.owner_id=${ownerId}
      WHERE c.id=${event.chat_id} AND c.owner_type='personal' AND c.owner_id=${ownerId} AND c.lifecycle='active'
    `.execute(db);
    if (!row) return undefined;
    return {
      ref: event.source_ref, source: "canonical_chat", kind: "guardian_tip", chatId: event.chat_id, runId: null,
      dedupeKey: event.dedupe_key, messageSeq: Number(event.message_seq), createdAt: new Date(event.created_at),
      expiresAt: new Date(event.expires_at), read: row.read, muted: row.muted,
    };
  };
}
