import { sql, type Kysely } from "kysely";
import type { PushAdapter } from "../channels/push.js";
import type { NotificationTransport } from "./copy.js";
import { countUnreadNotificationChats } from "./event-status.js";
import type { NotificationDatabase } from "./schema.js";

/** The phone badge (unread canonical chats) both phone transports send with every alert and dismissal. */
export function createNotificationBadgeReader(db: Kysely<NotificationDatabase>, ownerId: string): () => Promise<number> {
  return () => db.transaction().execute(async trx => {
    await sql`SET LOCAL statement_timeout='5s'`.execute(trx);
    return countUnreadNotificationChats(trx, ownerId);
  });
}

export function createExpoNotificationTransport(options: {
  db: Kysely<NotificationDatabase>;
  ownerId: string;
  push: PushAdapter;
}): NotificationTransport {
  const { ownerId, push } = options;
  const badge = createNotificationBadgeReader(options.db, ownerId);
  return {
    async send(notification, canSend) { return push.sendAttention(notification, await badge(), canSend); },
    async dismiss(deliveries) { return push.sendDismiss(ownerId, deliveries, await badge()); },
  };
}
