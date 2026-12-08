import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { sql, type Kysely } from "kysely";
import type { SlackInboundEvent } from "./types.js";
import type { SlackMessagingV2Database } from "./route-settings.js";

/**
 * R-S2: a message from an unlinked Slack user is held encrypted for up to 24 h
 * (at most 3 per user, 1,000 per workspace) and replayed exactly once after the
 * link completes. It is deleted on replay, expiry or uninstall.
 */
export const SLACK_REPLAY_TTL_MS = 24 * 3_600_000;
export const SLACK_REPLAY_PER_USER = 3;
export const SLACK_REPLAY_PER_WORKSPACE = 1_000;

export interface MessagingPayloadKey { id: string; key: Buffer }

/** `MESSAGING_PAYLOAD_KEY` (base64, 32 bytes) when set; otherwise a key derived from the Slack token key. */
export function loadMessagingPayloadKeys(env: Readonly<Record<string, string | undefined>>, slackTokenKey: string): MessagingPayloadKey[] {
  const keys: MessagingPayloadKey[] = [];
  const explicit = env.MESSAGING_PAYLOAD_KEY ? Buffer.from(env.MESSAGING_PAYLOAD_KEY, "base64") : null;
  if (explicit?.length === 32) keys.push({ id: env.MESSAGING_PAYLOAD_KEY_ID?.match(/^[a-z0-9-]{1,32}$/)?.[0] ?? "p1", key: explicit });
  const base = Buffer.from(slackTokenKey, "base64");
  if (base.length === 32) keys.push({ id: "slack-hkdf-v1", key: Buffer.from(hkdfSync("sha256", base, Buffer.alloc(0), "matrix-messaging-payload-v1", 32)) });
  if (!keys.length) throw new Error("Messaging payload key unavailable");
  return keys;
}

function seal(key: MessagingPayloadKey, text: string, aad: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key.key, iv);
  cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}
function open(key: MessagingPayloadKey, sealed: string, aad: string): string {
  const raw = Buffer.from(sealed, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key.key, raw.subarray(0, 12));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}

export type HoldOutcome = "held" | "duplicate" | "full" | "expired";

export class SlackReplayStore {
  private readonly now: () => Date;
  constructor(private readonly db: Kysely<SlackMessagingV2Database>, private readonly keys: MessagingPayloadKey[], options: { now?: () => Date } = {}) {
    if (!keys.length) throw new Error("Messaging payload key unavailable");
    this.now = options.now ?? (() => new Date());
  }

  async hold(event: SlackInboundEvent, reason: "unlinked" | "at_cap" = "unlinked"): Promise<HoldOutcome> {
    const now = this.now();
    // A message put back after a failed replay keeps its original 24 h expiry; past it, it is dropped.
    const until = this.heldUntil.get(event);
    if (until && until <= now) return "expired";
    const key = this.keys[0]!;
    return this.db.transaction().execute(async (trx) => {
      // Caps are enforced in the insert's transaction, serialized per workspace (the workspace cap spans users).
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`slack-replay:${event.appId}:${event.teamId}`}))`.execute(trx);
      const counts = await trx.selectFrom("slack_pending_replays").select([
        sql<string>`count(*) FILTER (WHERE slack_user_id = ${event.userId})::text`.as("user"),
        sql<string>`count(*)::text`.as("workspace"),
      ]).where("app_id", "=", event.appId).where("team_id", "=", event.teamId).where("expires_at", ">", now).executeTakeFirstOrThrow();
      if (Number(counts.user) >= SLACK_REPLAY_PER_USER || Number(counts.workspace) >= SLACK_REPLAY_PER_WORKSPACE) return "full";
      const inserted = await trx.insertInto("slack_pending_replays").values({ event_id: event.eventId, app_id: event.appId, team_id: event.teamId,
        slack_user_id: event.userId, channel_id: event.channelId, ts: event.ts, thread_ts: event.threadTs ?? null, kind: event.kind,
        text_cipher: seal(key, event.text, `${event.appId}:${event.teamId}:${event.eventId}`), key_id: key.id, reason,
        expires_at: until ?? new Date(now.getTime() + SLACK_REPLAY_TTL_MS), created_at: now })
        .onConflict((oc) => oc.column("event_id").doNothing()).returning("event_id").executeTakeFirst();
      return inserted ? "held" : "duplicate";
    });
  }

  /** Remove and return this user's live held messages, oldest first. Each is returned to exactly one caller. */
  /** Expiry of each message handed out by take(); weakly held, so it never outlives the message object. */
  private readonly heldUntil = new WeakMap<SlackInboundEvent, Date>();

  async take(appId: string, teamId: string, slackUserId: string): Promise<SlackInboundEvent[]> {
    const rows = await this.db.deleteFrom("slack_pending_replays").where("app_id", "=", appId).where("team_id", "=", teamId)
      .where("slack_user_id", "=", slackUserId).where("expires_at", ">", this.now()).returningAll().execute();
    const events: SlackInboundEvent[] = [];
    for (const row of rows.sort((a, b) => Number(a.ts) - Number(b.ts))) {
      const key = this.keys.find((candidate) => candidate.id === row.key_id);
      if (!key) { console.warn("[slack] held message key unavailable"); continue; }
      try {
        const event: SlackInboundEvent = { eventId: row.event_id, appId: row.app_id, teamId: row.team_id, userId: row.slack_user_id, channelId: row.channel_id, ts: row.ts,
          ...(row.thread_ts ? { threadTs: row.thread_ts } : {}), kind: row.kind, text: open(key, row.text_cipher, `${row.app_id}:${row.team_id}:${row.event_id}`) };
        this.heldUntil.set(event, new Date(row.expires_at));
        events.push(event);
      } catch (error: unknown) {
        console.warn("[slack] held message unreadable", error instanceof Error ? error.name : "UnknownError");
      }
    }
    return events;
  }

  /** People with live held messages, so a periodic pass can retry replays that failed or raced a link. */
  async pendingUsers(limit = 20): Promise<Array<{ appId: string; teamId: string; slackUserId: string }>> {
    const rows = await this.db.selectFrom("slack_pending_replays").select(["app_id", "team_id", "slack_user_id"]).distinct()
      .where("expires_at", ">", this.now()).orderBy("app_id").orderBy("team_id").orderBy("slack_user_id").limit(limit).execute();
    return rows.map((row) => ({ appId: row.app_id, teamId: row.team_id, slackUserId: row.slack_user_id }));
  }

  async sweep(): Promise<number> {
    const removed = await this.db.deleteFrom("slack_pending_replays").where("expires_at", "<=", this.now()).returning("event_id").execute();
    return removed.length;
  }
}

/** Replays use their own receipt key so the original (already settled) delivery stays deduplicated. */
export function slackReplayEventId(eventId: string): string {
  return `EvR${eventId.slice(2)}`.slice(0, 128);
}
