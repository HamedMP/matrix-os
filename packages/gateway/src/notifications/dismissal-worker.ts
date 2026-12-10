import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import { MAX_NOTIFICATION_DISMISS_IDS } from "@matrix-os/contracts";
import { NotificationDeferredError, NotificationPermanentError } from "./copy.js";
import type { NotificationDatabase } from "./schema.js";

export type NotificationDismissal = { tokenHash: string; notificationId: string };
const CLAIM_LEASE_MS = 60_000;
const MAX_ATTEMPTS = 3;
const DISMISSAL_MAX_AGE_MS = 24 * 60 * 60_000;

export async function addNotificationDismissalColumns(trx: Transaction<NotificationDatabase>) {
  await sql`ALTER TABLE notification_attempts ADD COLUMN dismiss_after timestamptz,
    ADD COLUMN dismiss_claim_token uuid, ADD COLUMN dismiss_attempts smallint NOT NULL DEFAULT 0,
    ADD COLUMN dismissed_at timestamptz`.execute(trx);
  await sql`CREATE INDEX notification_attempts_dismissal ON notification_attempts(event_id, dismiss_after)
    WHERE outcome='sent' AND device_id IS NOT NULL AND dismissed_at IS NULL AND dismiss_attempts < 3`.execute(trx);
  await sql`CREATE INDEX notification_events_resolved ON notification_events(owner_id, resolved_at)
    WHERE state IN ('resolved','expired')`.execute(trx);
}

export function createNotificationDismissalWorker(options: {
  db: Kysely<NotificationDatabase>;
  ownerId: string;
  now: () => number;
  send(deliveries: readonly NotificationDismissal[]): Promise<readonly string[]>;
  warn(error: unknown): void;
}) {
  const { db, ownerId, now, send, warn } = options;
  return async function tick(): Promise<void> {
    const at = now();
    const token = randomUUID();
    const receipts = await db.transaction().execute(async trx => {
      await sql`SET LOCAL statement_timeout='5s'`.execute(trx);
      // A device receipt appears only after Expo accepts its visible alert. Joining the
      // terminal event here also picks up receipts that arrived after it resolved.
      const due = trx.selectFrom("notification_attempts as receipt")
        .innerJoin("notification_events as event", "event.id", "receipt.event_id")
        .select("receipt.id")
        .where("event.owner_id", "=", ownerId).where("event.state", "in", ["resolved", "expired"])
        .where("event.resolved_at", ">=", eb => eb.selectFrom("notification_schema_migrations")
          .select("applied_at").where("version", "=", 7))
        .where("event.resolved_at", ">=", new Date(at - DISMISSAL_MAX_AGE_MS))
        .where("receipt.outcome", "=", "sent").where("receipt.device_id", "is not", null)
        .where("receipt.dismissed_at", "is", null).where("receipt.dismiss_attempts", "<", MAX_ATTEMPTS)
        .where(eb => eb.or([eb("receipt.dismiss_after", "is", null), eb("receipt.dismiss_after", "<=", new Date(at))]))
        .orderBy("event.resolved_at").orderBy("receipt.id").limit(MAX_NOTIFICATION_DISMISS_IDS)
        .forUpdate("receipt").skipLocked();
      return trx.updateTable("notification_attempts").set({ dismiss_claim_token: token,
        dismiss_after: new Date(at + CLAIM_LEASE_MS), dismiss_attempts: sql`dismiss_attempts + 1` })
        .where("id", "in", due)
        .where("dismissed_at", "is", null).where("dismiss_attempts", "<", MAX_ATTEMPTS)
        .where(eb => eb.or([eb("dismiss_after", "is", null), eb("dismiss_after", "<=", new Date(at))]))
        .returning(["id", "device_id", "event_id as notificationId"]).execute();
    });
    const deliveries = receipts.flatMap(row => row.device_id ? [{ tokenHash: row.device_id, notificationId: row.notificationId }] : []);
    if (!deliveries.length) return;
    const claimed = db.updateTable("notification_attempts").where("id", "in", receipts.map(row => row.id))
      .where("dismiss_claim_token", "=", token);
    let retryableHashes: readonly string[];
    try {
      retryableHashes = await send(deliveries);
    } catch (error: unknown) {
      if (error instanceof NotificationDeferredError) {
        await claimed.set({ dismiss_claim_token: null, dismiss_after: new Date(error.retryAt),
          dismiss_attempts: sql`dismiss_attempts - 1` }).execute();
      } else if (error instanceof NotificationPermanentError) {
        warn(error);
        // A refused relay request is never retried: spend the remaining attempts without marking it dismissed.
        await claimed.set({ dismiss_claim_token: null, dismiss_after: null, dismiss_attempts: MAX_ATTEMPTS }).execute();
      } else {
        warn(error);
        await claimed.set({ dismiss_claim_token: null, dismiss_after: new Date(now() + 8000) }).execute();
      }
      return;
    }
    const finishedAt = now();
    const retryable = retryableHashes.length
      ? sql<boolean>`device_id IN (${sql.join(retryableHashes)})`
      : sql<boolean>`FALSE`;
    await claimed.set({ dismiss_claim_token: null,
      dismiss_after: sql`CASE WHEN ${retryable} THEN ${new Date(finishedAt + 8000)}::timestamptz ELSE NULL END`,
      dismissed_at: sql`CASE WHEN ${retryable} THEN NULL ELSE ${new Date(finishedAt)}::timestamptz END`,
    }).execute();
  };
}
