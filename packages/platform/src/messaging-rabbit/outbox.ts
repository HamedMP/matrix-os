import { sql, type Kysely, type Transaction } from "kysely";
import { DEFAULT_RABBIT_PREFERENCES, type MessagingNotifyRequest, type RabbitPreferences } from "@matrix-os/contracts";
import { encryptWhatsAppPayload } from "../whatsapp/crypto.js";
import { createMessagingPayloadKeyRing, type MessagingPayloadKeys } from "./payload-keys.js";
import { quietUntil } from "./quiet-hours.js";

/** Spec 2795 C4 tables (migrations/messaging-v2.ts). */
export interface RabbitOutboxDatabase {
  messaging_rabbit_preferences: { owner: string; voice_replies: boolean; message_first: boolean; ask_before_acting: boolean; quiet_start: string; quiet_end: string;
    timezone: string; revision: number; updated_at: Date | string };
  messaging_rabbit_outbox: { id: string; owner: string; kind: "reminder" | "done" | "needs_you"; payload_cipher: string; dedupe_key: string;
    state: "pending" | "sending" | "sent" | "dropped" | "unknown"; channel: string | null; reason: string | null; attempts: number; key_id: string | null;
    available_at: Date | string; expires_at: Date | string; created_at: Date | string; sent_at: Date | string | null };
}
export const OUTBOX_PENDING_PER_OWNER = 200;
export const NOTIFY_PER_HOUR = 3;
export const NOTIFY_PER_DAY = 20;
export const NOTIFY_TTL_MS = 24 * 3_600_000;
export const NOTIFY_DEDUPE_MS = 7 * 86_400_000;

export const OUTBOX_QUARANTINE_PER_CLAIM = 50;
const NOTIFY_IN_FLIGHT_RETRY_MS = 5_000;

function lockOutboxOwner(trx: Transaction<RabbitOutboxDatabase>, owner: string) {
  return sql`SELECT pg_advisory_xact_lock(hashtext(${`rabbit-outbox:${owner}`}))`.execute(trx);
}
/** The current payload key, plus keys it replaced that may still have unexpired rows. */
export type RabbitOutboxKeys = MessagingPayloadKeys;
export { messagingPayloadKeyId as outboxKeyId } from "./payload-keys.js";

export type OutboxItem ={ id: string; owner: string; kind: MessagingNotifyRequest["kind"]; text: string; chatId?: string };
export type DeliveryOutcome = { status: "sent"; channel: "whatsapp" | "telegram" } | { status: "no_channel" } | { status: "unknown"; channel: "whatsapp" | "telegram" } | { status: "failed" };
type EnqueueOutcome = "queued" | "duplicate" | "disabled" | "full";

/**
 * R-W6 messaging first. Pings are encrypted at rest, deduplicated by (owner, dedupeKey) for 7 days with
 * ON CONFLICT DO NOTHING, deferred through quiet hours and the 3/hour, 20/day limits, and dropped after
 * 24 h. An ambiguous send is marked unknown and never resent. "Message first" off stores nothing.
 */
export function createRabbitOutbox(db: Kysely<RabbitOutboxDatabase>, keys: RabbitOutboxKeys, now: () => Date = () => new Date()) {
  const { current: key, keyId, open } = createMessagingPayloadKeyRing(keys);
  async function preferences(owner: string): Promise<RabbitPreferences> {
    const row = await db.selectFrom("messaging_rabbit_preferences").selectAll().where("owner", "=", owner).executeTakeFirst();
    if (!row) return { ...DEFAULT_RABBIT_PREFERENCES };
    return { voiceReplies: row.voice_replies, messageFirst: row.message_first, askBeforeActing: row.ask_before_acting, quietStart: row.quiet_start,
      quietEnd: row.quiet_end, timezone: row.timezone, revision: row.revision };
  }

  async function updatePreferences(owner: string, input: Omit<RabbitPreferences, "revision"> & { baseRevision: number }): Promise<"ok" | "conflict"> {
    const values = { voice_replies: input.voiceReplies, message_first: input.messageFirst, ask_before_acting: input.askBeforeActing, quiet_start: input.quietStart,
      quiet_end: input.quietEnd, timezone: input.timezone, updated_at: now() };
    const written = input.baseRevision === 0
      ? await db.insertInto("messaging_rabbit_preferences").values({ owner, ...values, revision: 1 }).onConflict((oc) => oc.column("owner").doNothing()).returning("owner").executeTakeFirst()
      : await db.updateTable("messaging_rabbit_preferences").set({ ...values, revision: sql<number>`revision + 1` }).where("owner", "=", owner)
        .where("revision", "=", input.baseRevision).returning("owner").executeTakeFirst();
    return written ? "ok" : "conflict";
  }

  async function enqueue(owner: string, request: MessagingNotifyRequest, transaction?: Transaction<RabbitOutboxDatabase>): Promise<EnqueueOutcome> {
    const at = now();
    const write = async (trx: Transaction<RabbitOutboxDatabase>): Promise<EnqueueOutcome> => {
      await lockOutboxOwner(trx, owner);
      const prefs = await preferencesIn(trx, owner);
      if (!prefs.messageFirst) return "disabled";
      const pending = await trx.selectFrom("messaging_rabbit_outbox").select(sql<string>`count(*)::text`.as("count")).where("owner", "=", owner)
        .where("state", "=", "pending").executeTakeFirstOrThrow();
      if (Number(pending.count) >= OUTBOX_PENDING_PER_OWNER) return "full";
      const inserted = await trx.insertInto("messaging_rabbit_outbox").values({ id: crypto.randomUUID(), owner, kind: request.kind,
        payload_cipher: encryptWhatsAppPayload({ text: request.text, ...(request.chatId ? { chatId: request.chatId } : {}) }, key), dedupe_key: request.dedupeKey,
        state: "pending", channel: null, reason: null, attempts: 0, key_id: keyId, available_at: quietUntil(at, prefs) ?? at, expires_at: new Date(at.getTime() + NOTIFY_TTL_MS),
        created_at: at, sent_at: null }).onConflict((oc) => oc.columns(["owner", "dedupe_key"]).doNothing()).returning("id").executeTakeFirst();
      return inserted ? "queued" : "duplicate";
    };
    return transaction ? write(transaction) : db.transaction().execute(write);
  }

  /** Claim the next due ping, or defer it when quiet hours or the rate limits apply. */
  async function claim(): Promise<OutboxItem | null> {
    // Each quarantine commits by itself, so one unreadable row never blocks the rows behind it.
    for (let quarantined = 0; quarantined < OUTBOX_QUARANTINE_PER_CLAIM; quarantined++) {
      const next = await claimNext();
      if (next !== "quarantined") return next;
    }
    return null;
  }

  async function claimNext(): Promise<OutboxItem | "quarantined" | null> {
    return db.transaction().execute(async (trx) => {
      const at = now();
      await trx.updateTable("messaging_rabbit_outbox").set({ state: "dropped", reason: "expired", payload_cipher: "" }).where("state", "=", "pending").where("expires_at", "<=", at).execute();
      const row = await trx.selectFrom("messaging_rabbit_outbox").selectAll().where("state", "=", "pending").where("available_at", "<=", at)
        .orderBy("available_at").limit(1).forUpdate().skipLocked().executeTakeFirst();
      if (!row) return null;
      // Different workers can lock different rows for the same owner. Reserve quota before either sends.
      await lockOutboxOwner(trx, row.owner);
      const prefs = await preferencesIn(trx, row.owner);
      const quiet = quietUntil(at, prefs);
      const sent = await trx.selectFrom("messaging_rabbit_outbox").select([
        sql<string>`count(*) FILTER (WHERE state = 'sending')::text`.as("in_flight"),
        sql<string>`count(*) FILTER (WHERE sent_at > ${new Date(at.getTime() - 3_600_000)})::text`.as("hour"),
        sql<string>`count(*) FILTER (WHERE sent_at > ${new Date(at.getTime() - 86_400_000)})::text`.as("day"),
        sql<Date | null>`min(sent_at) FILTER (WHERE sent_at > ${new Date(at.getTime() - 3_600_000)})`.as("oldest_hour"),
        sql<Date | null>`min(sent_at) FILTER (WHERE sent_at > ${new Date(at.getTime() - 86_400_000)})`.as("oldest_day"),
      ]).where("owner", "=", row.owner).where("state", "in", ["sending", "sent", "unknown"]).executeTakeFirstOrThrow();
      const hour = Number(sent.hour);
      const day = Number(sent.day);
      const inFlight = Number(sent.in_flight);
      const dayLimit = day >= NOTIFY_PER_DAY && sent.oldest_day ? new Date(new Date(sent.oldest_day).getTime() + 86_400_000) : null;
      const hourLimit = hour >= NOTIFY_PER_HOUR && sent.oldest_hour ? new Date(new Date(sent.oldest_hour).getTime() + 3_600_000) : null;
      const inFlightLimit = inFlight > 0 && (hour + inFlight >= NOTIFY_PER_HOUR || day + inFlight >= NOTIFY_PER_DAY)
        ? new Date(at.getTime() + NOTIFY_IN_FLIGHT_RETRY_MS) : null;
      const deferTo = [quiet, dayLimit, hourLimit, inFlightLimit].filter((value): value is Date => value !== null)
        .sort((a, b) => b.getTime() - a.getTime())[0];
      if (deferTo) { await trx.updateTable("messaging_rabbit_outbox").set({ available_at: deferTo }).where("id", "=", row.id).execute(); return null; }
      if (!prefs.messageFirst) { await trx.updateTable("messaging_rabbit_outbox").set({ state: "dropped", reason: "disabled", payload_cipher: "" }).where("id", "=", row.id).execute(); return null; }
      const payload = open(row.payload_cipher, row.key_id);
      if (!payload) {
        // Sealed under a key this process does not have (a rotation dropped it) or damaged: it can never be
        // sent, so it leaves the queue here instead of rolling back to pending and being reselected forever.
        await trx.updateTable("messaging_rabbit_outbox").set({ state: "dropped", reason: "unreadable", payload_cipher: "" }).where("id", "=", row.id).execute();
        console.warn("[messaging] rabbit ping unreadable; quarantined", row.id);
        return "quarantined";
      }
      await trx.updateTable("messaging_rabbit_outbox").set({ state: "sending", attempts: sql<number>`attempts + 1` }).where("id", "=", row.id).execute();
      return { id: row.id, owner: row.owner, kind: row.kind, text: String(payload.text), ...(typeof payload.chatId === "string" ? { chatId: payload.chatId } : {}) };
    });
  }

  async function preferencesIn(trx: Kysely<RabbitOutboxDatabase>, owner: string): Promise<RabbitPreferences> {
    const row = await trx.selectFrom("messaging_rabbit_preferences").selectAll().where("owner", "=", owner).executeTakeFirst();
    return row ? { voiceReplies: row.voice_replies, messageFirst: row.message_first, askBeforeActing: row.ask_before_acting, quietStart: row.quiet_start,
      quietEnd: row.quiet_end, timezone: row.timezone, revision: row.revision } : { ...DEFAULT_RABBIT_PREFERENCES };
  }

  /** One final read covers the claimed item, the owner's preference and the exact channel link. */
  async function authorizeDelivery(item: Pick<OutboxItem, "id" | "owner">, channel: "whatsapp" | "telegram", connectionId: string): Promise<boolean> {
    const connections = channel === "whatsapp" ? "whatsapp_connections" : "telegram_connections";
    const result = await sql`SELECT 1 FROM messaging_rabbit_outbox o
      JOIN ${sql.table(connections)} c ON c.owner = o.owner
      LEFT JOIN messaging_rabbit_preferences p ON p.owner = o.owner
      WHERE o.id = ${item.id} AND o.owner = ${item.owner} AND o.state = 'sending' AND o.expires_at > ${now()}
        AND c.id = ${connectionId} AND COALESCE(p.message_first, ${DEFAULT_RABBIT_PREFERENCES.messageFirst})`.execute(db);
    return result.rows.length === 1;
  }

  async function settle(id: string, outcome: DeliveryOutcome): Promise<void> {
    const at = now();
    const set = outcome.status === "sent" ? { state: "sent" as const, channel: outcome.channel, sent_at: at }
      : outcome.status === "unknown" ? { state: "unknown" as const, channel: outcome.channel, sent_at: at }
      : { state: "dropped" as const, reason: outcome.status };
    await db.updateTable("messaging_rabbit_outbox").set({ ...set, payload_cipher: "" }).where("id", "=", id).where("state", "=", "sending").execute();
  }

  /** Rows stay 7 days for deduplication, then go. A crashed send stays unknown (never resent). */
  async function sweep(): Promise<void> {
    const at = now();
    await db.updateTable("messaging_rabbit_outbox").set({ state: "unknown", payload_cipher: "", sent_at: at }).where("state", "=", "sending")
      .where("created_at", "<", new Date(at.getTime() - NOTIFY_TTL_MS)).execute();
    await db.deleteFrom("messaging_rabbit_outbox").where("created_at", "<", new Date(at.getTime() - NOTIFY_DEDUPE_MS)).execute();
  }
  return { preferences, updatePreferences, enqueue, claim, authorizeDelivery, settle, sweep };
}
export type RabbitOutbox = ReturnType<typeof createRabbitOutbox>;
