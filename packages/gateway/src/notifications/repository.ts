import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Selectable } from "kysely";
import type { NotificationDatabase } from "./schema.js";
import type { NotificationEventsTable } from "./events-schema.js";
import type { AttentionRequest } from "./request-source.js";
import type { CanonicalRunNotification } from "./run-source.js";
import type { ThreadNotification } from "./thread-source.js";
import type { AgentNotification } from "./agent-source.js";
import { unresolvedNotificationPredicate, watchedNotificationUpdate } from "./event-status.js";

export type NotificationEvent = Selectable<NotificationEventsTable>;
export type NotificationWork = AttentionRequest | CanonicalRunNotification | ThreadNotification | AgentNotification;
export function createNotificationRepository(db: Kysely<NotificationDatabase>, ownerId: string) {
  return {
    async insert(request: NotificationWork, dueAt = request.createdAt.getTime() + 15_000, state: "open" | "suppressed" = "open") {
      const inserted = await db.insertInto("notification_events").values({
        id: randomUUID(), owner_id: ownerId, dedupe_key: request.dedupeKey, kind: request.kind, source: request.source,
        source_ref: request.ref, chat_id: request.chatId, run_id: request.runId, title: "Matrix OS", preview: null,
        message_seq: "messageSeq" in request ? request.messageSeq : null,
        thread_id: request.source === "coding_agent" ? request.threadId : null,
        agent_item_id: request.source === "agents" ? request.agentItemId : null,
        urgency: request.kind === "approval" || request.kind === "question" ? "high" : "normal",
        state, phone_send_after: new Date(dueAt),
        evaluated_at: null, claimed_at: null, claim_token: null, push_attempts: 0,
        expires_at: request.expiresAt, created_at: request.createdAt, resolved_at: null,
      }).onConflict(conflict => conflict.columns(["owner_id", "dedupe_key"]).doNothing()).returning("id").executeTakeFirst();
      return !!inserted;
    },
    async readThreadResolutionCandidates(threadId: string, now: number) {
      return db.selectFrom("notification_events").select(["id", "kind", "source_ref"])
        .where("owner_id", "=", ownerId).where("thread_id", "=", threadId).where("source", "=", "coding_agent")
        .where(unresolvedNotificationPredicate()).where("expires_at", ">", new Date(now))
        .orderBy("created_at").orderBy("id").limit(500).execute();
    },
    async resolveThread(threadId: string, eventIds: string[], now: number) {
      if (!eventIds.length) return [];
      return db.updateTable("notification_events").set({ state: "resolved", resolved_at: new Date(now), claim_token: null })
        .where("owner_id", "=", ownerId).where("thread_id", "=", threadId).where("source", "=", "coding_agent")
        .where("id", "in", eventIds).where(unresolvedNotificationPredicate())
        .where("expires_at", ">", new Date(now)).returning("id").execute();
    },
    async expire(now: number) {
      return db.updateTable("notification_events").set({ state: "expired", resolved_at: new Date(now), claim_token: null })
        .where("owner_id", "=", ownerId).where(unresolvedNotificationPredicate())
        .where("expires_at", "<=", new Date(now)).returning("id").execute();
    },
    async claim(now: number, computer?: { devices: readonly string[]; away: boolean }) {
      return db.transaction().execute(async trx => {
        await sql`SET LOCAL statement_timeout='5s'`.execute(trx);
        await trx.updateTable("notification_events").set({
          state: sql`CASE WHEN EXISTS (SELECT 1 FROM notification_attempts attempt WHERE attempt.event_id=notification_events.id
            AND attempt.channel='expo_push' AND attempt.outcome='sent') THEN 'pushed' ELSE 'open' END`,
          claim_token: null, claimed_at: null,
        }).where("owner_id", "=", ownerId).where("state", "=", "sending")
          .where("claimed_at", "<", new Date(now - 60_000)).execute();
        let query = trx.selectFrom("notification_events").select(["id", "state", "evaluated_at"])
          .where("owner_id", "=", ownerId).where("expires_at", ">", new Date(now));
        if (computer) {
          const devices = computer.devices;
          const eligible = devices.length ? sql<boolean>`EXISTS (SELECT 1 FROM unnest(ARRAY[${sql.join(devices)}]::text[]) candidate(device_id)
              WHERE NOT EXISTS (SELECT 1 FROM notification_attempts attempt WHERE attempt.event_id=notification_events.id
                AND attempt.channel IN ('electron','web','mobile_live') AND attempt.device_id=candidate.device_id))
            AND (SELECT count(*) FROM notification_attempts attempt WHERE attempt.event_id=notification_events.id
              AND attempt.channel IN ('electron','web','mobile_live'))<2
            AND NOT EXISTS (SELECT 1 FROM notification_attempts attempt WHERE attempt.event_id=notification_events.id
              AND attempt.outcome IN ('displayed','inline'))` : sql<boolean>`false`;
          query = query.where(sql<boolean>`(state IN ('open','delivered') AND phone_send_after<=${new Date(now)})
            OR (state='open' AND evaluated_at IS NULL)
            OR (state IN ('open','pushed') AND kind IN ('approval','question') AND (${eligible}))
            OR (state='open' AND kind IN ('approval','question') AND phone_send_after>${new Date(now)}
              AND NOT EXISTS (SELECT 1 FROM notification_attempts attempt WHERE attempt.event_id=notification_events.id
                AND attempt.outcome IN ('displayed','inline','sent','failed')) AND ${computer.away})`);
        } else {
          query = query.where("state", "=", "open").where("phone_send_after", "<=", new Date(now));
        }
        // Claim only work that starts immediately. A bounded batch keeps waits and claims short.
        const due = await query.orderBy("phone_send_after").orderBy("id").limit(4).forUpdate().skipLocked().execute();
        if (!due.length) return [];
        const rows = await trx.updateTable("notification_events").set({ state: "sending", claimed_at: new Date(now),
          claim_token: randomUUID(), evaluated_at: new Date(now) })
          .where("id", "in", due.map(row => row.id)).returningAll().execute();
        return rows.map(row => {
          const selected = due.find(item => item.id === row.id)!;
          return { ...row, previouslyPushed: selected.state === "pushed", firstEvaluation: selected.evaluated_at === null };
        });
      });
    },
    async finishWatched(event: NotificationEvent & { previouslyPushed: boolean }, now: number) {
      return db.updateTable("notification_events").set(watchedNotificationUpdate(now, event.previouslyPushed))
        .where("id", "=", event.id).where("owner_id", "=", ownerId).where("state", "=", "sending")
        .where("claim_token", "=", event.claim_token).where("expires_at", ">", new Date(now))
        .returning("id").executeTakeFirst();
    },
    async finishComputer(event: NotificationEvent, state: "open" | "pushed", dueAt: number | null, deviceId?: string) {
      return db.updateTable("notification_events").set({ state, phone_send_after: dueAt === null ? null : new Date(dueAt),
        claim_token: null, ...(deviceId ? { delivered_device: deviceId } : {}) })
        .where("id", "=", event.id).where("owner_id", "=", ownerId).where("state", "=", "sending")
        .where("claim_token", "=", event.claim_token).returning("id").executeTakeFirst();
    },
    async finish(event: NotificationEvent, state: "resolved" | "suppressed" | "pushed" | "failed", now: number) {
      await db.transaction().execute(async trx => {
        const updated = await trx.updateTable("notification_events").set({ state, claim_token: null,
          ...(state === "resolved" ? { resolved_at: new Date(now) } : {}) })
          .where("id", "=", event.id).where("owner_id", "=", ownerId).where("state", "=", "sending")
          .where("claim_token", "=", event.claim_token).returning("id").executeTakeFirst();
        if (updated && (state === "pushed" || state === "failed")) await trx.insertInto("notification_attempts").values({
          id: randomUUID(), event_id: event.id, channel: "expo_push", device_id: null,
          outcome: state === "pushed" ? "sent" : "failed", created_at: new Date(now),
        }).execute();
      });
    },
    async retry(event: NotificationEvent, now: number) {
      const attempts = event.push_attempts + 1;
      const due = now + [2_000, 8_000, 30_000][Math.min(attempts - 1, 2)]!;
      await db.transaction().execute(async trx => {
        const updated = await trx.updateTable("notification_events").set({
          state: attempts >= 3 || due >= new Date(event.expires_at).getTime() ? "failed" : "open",
          push_attempts: attempts, phone_send_after: new Date(due), claim_token: null,
        }).where("id", "=", event.id).where("owner_id", "=", ownerId).where("state", "=", "sending")
          .where("claim_token", "=", event.claim_token).returning("id").executeTakeFirst();
        if (updated) await trx.insertInto("notification_attempts").values({ id: randomUUID(), event_id: event.id,
          channel: "expo_push", device_id: null, outcome: "failed", created_at: new Date(now) }).execute();
      });
    },
    async defer(event: NotificationEvent, retryAt: number) {
      await db.updateTable("notification_events").set({ state: "open", phone_send_after: new Date(retryAt), claim_token: null })
        .where("id", "=", event.id).where("owner_id", "=", ownerId).where("state", "=", "sending")
        .where("claim_token", "=", event.claim_token).execute();
    },
    async stillClaimed(event: NotificationEvent): Promise<boolean> {
      return !!await db.selectFrom("notification_events").select("id").where("id", "=", event.id)
        .where("owner_id", "=", ownerId).where("state", "=", "sending").where("claim_token", "=", event.claim_token).executeTakeFirst();
    },
    async sweep(now: number) {
      await db.deleteFrom("notification_events").where("owner_id", "=", ownerId)
        .where("created_at", "<", new Date(now - 30 * 24 * 60 * 60_000)).execute();
    },
  };
}
