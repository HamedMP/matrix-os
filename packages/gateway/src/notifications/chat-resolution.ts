import { sql, type Kysely } from "kysely";
import { unresolvedNotificationPredicate } from "./event-status.js";
import type { NotificationDatabase } from "./schema.js";

/** Apply authoritative read and terminal request state even to an in-flight or already sent alert. */
export async function resolveChatNotifications(
  db: Kysely<NotificationDatabase>, ownerId: string, chatId: string, now: number, interactionId?: string,
) {
  const result = await sql<{ id: string }>`
    UPDATE notification_events n SET state='resolved', resolved_at=${new Date(now)}, claim_token=NULL
    WHERE n.owner_id=${ownerId} AND n.chat_id=${chatId}
      AND ${unresolvedNotificationPredicate("n")} AND n.expires_at>${new Date(now)}
      AND (
        NOT EXISTS (SELECT 1 FROM chats c WHERE c.id=n.chat_id AND c.owner_type='personal'
          AND c.owner_id=n.owner_id AND c.lifecycle='active')
        OR (n.kind IN ('reply_finished','run_failed','guardian_tip') AND EXISTS (
          SELECT 1 FROM chat_user_state s WHERE s.chat_id=n.chat_id AND s.principal_id=n.owner_id
            AND s.read_through_seq>=n.message_seq
        ))
        ${interactionId ? sql`OR (n.source='bot' AND n.source_ref=${interactionId})` : sql``}
        OR (n.kind IN ('approval','question') AND n.source='canonical_chat' AND (
          EXISTS (SELECT 1 FROM chat_runs r WHERE r.id=n.run_id AND r.chat_id=n.chat_id
            AND r.status IN ('completed','failed','aborted'))
          OR EXISTS (SELECT 1 FROM chat_approval_outcomes a WHERE a.run_id=n.run_id AND n.kind='approval'
            AND n.dedupe_key=n.run_id || ':approval:' || a.approval_id)
          OR EXISTS (SELECT 1 FROM chat_run_events e WHERE e.run_id=n.run_id AND (
            (e.event->>'type'='approval.resolved' AND n.dedupe_key=n.run_id || ':approval:' || (e.event->>'approvalId'))
            OR (e.event->>'type'='input.resolved' AND n.dedupe_key=n.run_id || ':question:' || (e.event->>'requestId'))
          ))
        ))
      )
    RETURNING n.id
  `.execute(db);
  return result.rows;
}
