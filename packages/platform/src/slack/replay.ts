import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { sql, type ColumnType, type Kysely } from "kysely";
import type { SlackInboundEvent } from "./types.js";
import { lockSlackInstallationGeneration, type SlackMessagingV2Database } from "./route-settings.js";

/**
 * R-S2: a message from an unlinked Slack user is held encrypted for up to 24 h
 * (at most 3 per user, 1,000 per workspace) and replayed exactly once after the
 * link completes. It is deleted on replay, expiry or uninstall.
 *
 * A replay leases the encrypted row in place and deletes it only after its receipt
 * completes, so a crash, a failed admission or a missing key never loses the message.
 */
export const SLACK_REPLAY_TTL_MS = 24 * 3_600_000;
export const SLACK_REPLAY_PER_USER = 3;
export const SLACK_REPLAY_PER_WORKSPACE = 1_000;
/** A worker that dies mid-replay gives its messages back after this long. */
export const SLACK_REPLAY_LEASE_MS = 60_000;
/** A message that cannot be decrypted now (key not loaded) is tried again this much later, until its expiry. */
export const SLACK_REPLAY_UNREADABLE_RETRY_MS = 3_600_000;

type Nullable<T> = ColumnType<T | null, T | null | undefined, T | null>;
type ReplayDatabase = Omit<SlackMessagingV2Database, "slack_pending_replays"> & {
  slack_pending_replays: SlackMessagingV2Database["slack_pending_replays"] & { lease_token: Nullable<string>; lease_until: Nullable<Date | string> };
};
/** A held message leased to one replay worker. */
export interface HeldSlackMessage { event: SlackInboundEvent; leaseToken: string; generation: number }

export interface MessagingPayloadKey { id: string; key: Buffer }

const MAX_PREVIOUS_KEYS = 4;
// A colon keeps generated IDs distinct from every valid legacy operator-assigned ID.
const KEY_ID_PREFIX = "slack-k:";
const replayKeyId = (key: Buffer) => KEY_ID_PREFIX + createHash("sha256").update("matrix-slack-replay-key-id\0").update(key).digest("hex").slice(0, 20);

function decodeKey(value: string | undefined): Buffer | null {
  const key = Buffer.from(value?.trim() ?? "", "base64");
  return key.length === 32 ? key : null;
}

/** Write with the current key. Keep previous keys and the old derived key available for reads. */
export function loadMessagingPayloadKeys(env: Readonly<Record<string, string | undefined>>, slackTokenKey: string): MessagingPayloadKey[] {
  const base = decodeKey(slackTokenKey);
  const derived = base ? Buffer.from(hkdfSync("sha256", base, Buffer.alloc(0), "matrix-messaging-payload-v1", 32)) : null;
  const current = decodeKey(env.MESSAGING_PAYLOAD_KEY) ?? derived;
  if (!current) throw new Error("Messaging payload key unavailable");
  const previous = (env.MESSAGING_PAYLOAD_KEY_PREVIOUS ?? "").split(",", MAX_PREVIOUS_KEYS).flatMap((value) => decodeKey(value) ?? []);
  return [current, ...previous, ...(derived ? [derived] : [])]
    .filter((key, index, list) => list.findIndex((other) => other.equals(key)) === index)
    .map((key) => ({ id: replayKeyId(key), key }));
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

export type HoldOutcome = "held" | "duplicate" | "full" | "forbidden";

export class SlackReplayStore {
  private readonly now: () => Date;
  private readonly db: Kysely<ReplayDatabase>;
  private pendingCursor?: { app_id: string; team_id: string; slack_user_id: string };
  constructor(db: Kysely<SlackMessagingV2Database>, private readonly keys: MessagingPayloadKey[], options: { now?: () => Date } = {}) {
    if (!keys.length) throw new Error("Messaging payload key unavailable");
    this.db = db as unknown as Kysely<ReplayDatabase>;
    this.now = options.now ?? (() => new Date());
  }

  async hold(event: SlackInboundEvent, generation: number, reason: "unlinked" | "at_cap" = "unlinked"): Promise<HoldOutcome> {
    const now = this.now();
    const key = this.keys[0]!;
    return this.db.transaction().execute(async (trx) => {
      if (!await lockSlackInstallationGeneration(trx, event.appId, event.teamId, generation)) return "forbidden";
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
        expires_at: new Date(now.getTime() + SLACK_REPLAY_TTL_MS), created_at: now })
        .onConflict((oc) => oc.column("event_id").doNothing()).returning("event_id").executeTakeFirst();
      return inserted ? "held" : "duplicate";
    });
  }

  /**
   * Lease this user's live held messages in place, oldest first. Each row goes to exactly one caller until that
   * caller completes or releases it, or the lease lapses. Nothing is deleted here and the 24 h expiry never moves.
   */
  async claim(appId: string, teamId: string, slackUserId: string, generation: number): Promise<HeldSlackMessage[]> {
    const now = this.now();
    const leaseToken = randomUUID();
    // One statement: the row locks and the lease write are atomic, and racing claims skip each other's rows.
    const rows = await this.db.transaction().execute(async (trx) => {
      if (!await lockSlackInstallationGeneration(trx, appId, teamId, generation)) return [];
      return trx.updateTable("slack_pending_replays")
        .set({ lease_token: leaseToken, lease_until: new Date(now.getTime() + SLACK_REPLAY_LEASE_MS) })
        .where("event_id", "in", (eb) => eb.selectFrom("slack_pending_replays").select("event_id")
          .where("app_id", "=", appId).where("team_id", "=", teamId).where("slack_user_id", "=", slackUserId).where("expires_at", ">", now)
          .where((leased) => leased.or([leased("lease_until", "is", null), leased("lease_until", "<=", now)]))
          .orderBy("created_at").orderBy("event_id").limit(SLACK_REPLAY_PER_USER).forUpdate().skipLocked())
        .returningAll().execute();
    });
    const held: HeldSlackMessage[] = [];
    const unreadable: string[] = [];
    for (const row of rows.sort((a, b) => Number(a.ts) - Number(b.ts))) {
      const match = this.keys.find((candidate) => candidate.id === row.key_id);
      // Older rows used an operator-assigned ID (often reused across rotations). Their GCM tag
      // authenticates both the payload and its receipt identity when tried against the bounded ring.
      const candidates = match ? [match] : row.key_id.startsWith(KEY_ID_PREFIX) ? [] : this.keys;
      let text: string | undefined;
      let failure = "UnknownError";
      for (const key of candidates) {
        try {
          text = open(key, row.text_cipher, `${row.app_id}:${row.team_id}:${row.event_id}`);
          break;
        } catch (error: unknown) {
          failure = error instanceof Error ? error.name : "UnknownError";
        }
      }
      if (text === undefined) {
        if (candidates.length) console.warn("[slack] held message unreadable", failure);
        else console.warn("[slack] held message key unavailable");
        unreadable.push(row.event_id);
        continue;
      }
      held.push({ leaseToken, generation, event: { eventId: row.event_id, appId: row.app_id, teamId: row.team_id, userId: row.slack_user_id, channelId: row.channel_id, ts: row.ts,
        ...(row.thread_ts ? { threadTs: row.thread_ts } : {}), kind: row.kind, text } });
    }
    // An unreadable row is kept (its key may be loaded again) and backed off so it cannot occupy every pass.
    if (unreadable.length) {
      await this.db.updateTable("slack_pending_replays").set({ lease_until: new Date(now.getTime() + SLACK_REPLAY_UNREADABLE_RETRY_MS) })
        .where("event_id", "in", unreadable).where("lease_token", "=", leaseToken).execute();
    }
    return held;
  }

  /** Delete a replayed message. Call only after its receipt completed. False when this lease no longer holds the row. */
  async complete(held: HeldSlackMessage): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      if (!await lockSlackInstallationGeneration(trx, held.event.appId, held.event.teamId, held.generation)) return false;
      const removed = await trx.deleteFrom("slack_pending_replays").where("event_id", "=", held.event.eventId)
        .where("lease_token", "=", held.leaseToken).returning("event_id").executeTakeFirst();
      return Boolean(removed);
    });
  }

  /** Give a message back for the next pass, expiry unchanged. A lease that lapsed and was taken over is left alone. */
  async release(held: HeldSlackMessage): Promise<void> {
    await this.db.updateTable("slack_pending_replays").set({ lease_token: null, lease_until: null })
      .where("event_id", "=", held.event.eventId).where("lease_token", "=", held.leaseToken).execute();
  }

  /** People with live, unleased held messages, so a periodic pass can retry replays that failed or raced a link. */
  async pendingUsers(limit = 20): Promise<Array<{ appId: string; teamId: string; slackUserId: string }>> {
    const now = this.now();
    const page = this.db.selectFrom("slack_pending_replays").select(["app_id", "team_id", "slack_user_id"]).distinct()
      .where("expires_at", ">", now).where((leased) => leased.or([leased("lease_until", "is", null), leased("lease_until", "<=", now)]))
      // Only people who are linked now: unlinked holders (the usual case) must not crowd linked ones out of the page.
      .where(sql<boolean>`EXISTS (SELECT 1 FROM slack_employee_links links WHERE links.app_id = slack_pending_replays.app_id
        AND links.team_id = slack_pending_replays.team_id AND links.slack_user_id = slack_pending_replays.slack_user_id)`)
      .orderBy("app_id").orderBy("team_id").orderBy("slack_user_id").limit(limit);
    // Advance past everyone scanned, including paused workspaces and failed replays.
    // Wrap at the end so earlier users still retry and new arrivals are picked up.
    const cursor = this.pendingCursor;
    const after = cursor ? await page.where(sql<boolean>`(app_id, team_id, slack_user_id) >
      (${cursor.app_id}, ${cursor.team_id}, ${cursor.slack_user_id})`).execute() : [];
    const rows = after.length ? after : await page.execute();
    this.pendingCursor = rows.at(-1);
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
