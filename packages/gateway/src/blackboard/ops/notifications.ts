/**
 * `notifications.list` and `notifications.events`, backed by the
 * notification events store in `notifications/` (spec 2797 → Operations to
 * add). Only notices that are still open are listed, newest first, with the
 * same "unresolved" rule the notification routes use.
 */
import { sql, type Kysely } from "kysely";
import type { AppOsInput } from "@matrix-os/contracts/app-os";
import { unresolvedNotificationPredicate } from "../../notifications/event-status.js";
import type { NotificationDatabase } from "../../notifications/schema.js";
import { errorName, OpError, type CallHandler, type SubscribeHandler } from "./types.js";

export interface NoticeRow {
  id: string; kind: string; source: string; title: string; preview: string; urgency: string; chatId: string; at: string;
}

export interface NotificationsPort {
  listOpen(limit: number): Promise<NoticeRow[]>;
}

const DEFAULT_LIMIT = 50;
const POLL_MS = 15_000;

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function notificationsFromDb(db: Kysely<NotificationDatabase>, ownerId: string, now: () => number = Date.now): NotificationsPort {
  return {
    async listOpen(limit) {
      return db.transaction().execute(async (trx) => {
        await sql`SET LOCAL statement_timeout='5s'`.execute(trx);
        const rows = await trx.selectFrom("notification_events as event")
          .select(["event.id", "event.kind", "event.source", "event.title", "event.preview", "event.urgency", "event.chat_id", "event.created_at"])
          .where("event.owner_id", "=", ownerId)
          .where("event.expires_at", ">", new Date(now()))
          .where(unresolvedNotificationPredicate("event"))
          .orderBy("event.created_at", "desc")
          .orderBy("event.id")
          .limit(limit)
          .execute();
        return rows.map((row) => ({
          id: row.id,
          kind: row.kind,
          source: row.source,
          title: row.title.slice(0, 200),
          preview: (row.preview ?? "").slice(0, 280),
          urgency: row.urgency,
          chatId: row.chat_id ?? "",
          at: iso(row.created_at as Date | string),
        }));
      });
    },
  };
}

export function notificationsOperations(port: NotificationsPort | undefined): Record<string, CallHandler | SubscribeHandler> {
  const notices = (): NotificationsPort => {
    if (!port) throw new OpError("unavailable");
    return port;
  };
  return {
    "notifications.list": {
      kind: "call",
      run: (input: AppOsInput<"notifications.list">) => notices().listOpen(input.limit ?? DEFAULT_LIMIT),
    },
    "notifications.events": {
      kind: "subscribe",
      // TODO(2797): `notifications/` has no in-process event hook, so the
      // stream re-reads open notices every 15 s (the spec's poll interval for
      // sources without events) and sends a new snapshot when they changed.
      open: async (_input: AppOsInput<"notifications.events">, _ctx, sink) => {
        let last = await notices().listOpen(DEFAULT_LIMIT);
        sink.event({ type: "snapshot", notices: last });
        let reading = false;
        const timer = setInterval(() => {
          if (reading) return;
          reading = true;
          notices().listOpen(DEFAULT_LIMIT).then((next) => {
            if (JSON.stringify(next) === JSON.stringify(last)) return;
            last = next;
            sink.event({ type: "snapshot", notices: next });
          }).catch((error: unknown) => console.warn("[blackboard/ops] notification poll failed", errorName(error)))
            .finally(() => { reading = false; });
        }, POLL_MS);
        timer.unref?.();
        return { close: () => clearInterval(timer) };
      },
    },
  };
}
