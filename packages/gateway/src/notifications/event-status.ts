import { sql, type Kysely } from "kysely";
import type { ChatDatabase } from "../chat/database.js";
import { unreadChatPredicate } from "../chat/read-state-repository.js";
import { publicChatIdPredicate } from "../chat/routine-direct-visibility.js";
import type { NotificationDatabase } from "./schema.js";

const PENDING = ["open", "inline", "delivered", "sending", "pushed"] as const;
const INCOMPLETE_DELIVERY = ["failed", "suppressed"] as const;

function wasPresented(event: string) {
  const id = sql.ref(`${event}.id`);
  return sql<boolean>`(${hasAcceptedDevice(event)} OR EXISTS (SELECT 1 FROM notification_attempts attempt
    WHERE attempt.event_id=${id} AND attempt.outcome='displayed'))`;
}

function hasAcceptedDevice(event: string) {
  const id = sql.ref(`${event}.id`);
  return sql<boolean>`EXISTS (SELECT 1 FROM notification_attempts receipt
    WHERE receipt.event_id=${id} AND receipt.outcome='sent' AND receipt.device_id IS NOT NULL)`;
}

export function unresolvedNotificationPredicate(event = "notification_events") {
  const state = sql.ref(`${event}.state`);
  return sql<boolean>`(${state} IN ('open','inline','delivered','sending','pushed')
    OR (${state} IN ('failed','suppressed') AND ${hasAcceptedDevice(event)}))`;
}

/** Opening a previously shown alert also releases any recorded phone copies for dismissal. */
export function watchedNotificationUpdate(now: number, previouslyPushed = false) {
  const presented = sql<boolean>`(${previouslyPushed} OR notification_events.state IN ('delivered','pushed')
    OR notification_events.delivered_device IS NOT NULL OR ${wasPresented("notification_events")})`;
  return {
    state: sql<"resolved" | "inline">`CASE WHEN ${presented} THEN 'resolved' ELSE 'inline' END`,
    resolved_at: sql<Date | null>`CASE WHEN ${presented} THEN ${new Date(now)}::timestamptz ELSE NULL END`,
    phone_send_after: null,
    claim_token: null,
  };
}

export async function countUnreadNotificationChats(db: Kysely<NotificationDatabase>, ownerId: string): Promise<number> {
  const result = await (db as unknown as Kysely<ChatDatabase>).selectFrom("chats")
    .select(({ fn }) => fn.countAll<string>().as("count"))
    .where("owner_type", "=", "personal").where("owner_id", "=", ownerId)
    .where("chats.lifecycle", "=", "active")
    .where(publicChatIdPredicate(sql.ref("chats.id"))).where(unreadChatPredicate(ownerId))
    .executeTakeFirstOrThrow();
  return Number(result.count);
}

export function createNotificationEventStatus(db: Kysely<NotificationDatabase>, ownerId: string) {
  return {
    async listOpen(now: number, limit: number, afterId?: string) {
      return db.transaction().setIsolationLevel("repeatable read").execute(async trx => {
        await sql`SET LOCAL statement_timeout='5s'`.execute(trx);
        let query = trx.selectFrom("notification_events as event").select("event.id")
          .where("event.owner_id", "=", ownerId).where("event.expires_at", ">", new Date(now))
          .where(unresolvedNotificationPredicate("event"));
        if (afterId) query = query.where("event.id", ">", afterId);
        const rows = await query.orderBy("event.id").limit(limit + 1).execute();
        return { notifications: rows.slice(0, limit), nextId: rows.length > limit ? rows[limit - 1]?.id : undefined,
          badge: await countUnreadNotificationChats(trx, ownerId) };
      });
    },

    async listDelivered(now: number, afterId?: string) {
      return db.transaction().execute(async trx => {
        await sql`SET LOCAL statement_timeout='5s'`.execute(trx);
        let query = trx.selectFrom("notification_events as event").selectAll("event")
          .where("event.owner_id", "=", ownerId).where("event.expires_at", ">", new Date(now))
          .where("event.state", "in", [...PENDING, ...INCOMPLETE_DELIVERY]).where(wasPresented("event"));
        if (afterId) query = query.where("event.id", ">", afterId);
        const rows = await query.orderBy("event.id").limit(20).execute();
        return { rows, nextId: rows.length === 20 ? rows.at(-1)?.id : undefined };
      });
    },

    async opened(id: string, now: number) {
      return db.transaction().execute(async trx => {
        await sql`SET LOCAL statement_timeout='5s'`.execute(trx);
        const row = await trx.updateTable("notification_events").set({ state: "resolved", resolved_at: new Date(now), claim_token: null, phone_send_after: null })
          .where("owner_id", "=", ownerId).where("id", "=", id)
          .where("state", "in", [...PENDING, ...INCOMPLETE_DELIVERY]).returning("id").executeTakeFirst();
        return row !== undefined;
      });
    },
  };
}
