import { hasRejectedApprovalNotice } from "../messaging-rabbit/approval-delivery.js";
import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { sql, type ColumnType, type Kysely, type Transaction } from "kysely";
import type { PlatformDB } from "../db.js";
import { encryptWhatsAppPayload } from "../whatsapp/crypto.js";
import { createMessagingPayloadKeyRing, type MessagingPayloadKeys } from "../messaging-rabbit/payload-keys.js";

/** Spec 2795 C2 tables (migrations/messaging-v2.ts). Times are epoch milliseconds, like whatsapp_*. */
export interface TelegramDatabase {
  telegram_connections: { id: string; owner: string; telegram_user_id: string; username: string | null; chat_id: string | null; machine_id: string | null; created_at: number };
  telegram_link_challenges: { link_id: string; owner: string; code_hash: string; telegram_user_id: string | null; username: string | null;
    state: "open" | "bound" | "consumed" | "blocked"; expires_at: number; created_at: number };
  telegram_jobs: { id: string; sequence: ColumnType<number | string, never, never>; sender: string; payload: string | null; key_id: string | null;
    approval_poll: ColumnType<boolean, boolean | undefined, boolean>;
    state: "ready" | "leased" | "sending" | "complete" | "failed" | "unknown" | "expired" | "revoked"; attempts: number; fence: string | null;
    lease_expires_at: number | null; available_at: number; expires_at: number; created_at: number; finished_at: number | null };
}
type DB = Transaction<TelegramDatabase>;
export interface TelegramConnection { id: string; owner: string; telegramUserId: string; username: string | null; chatId: string | null; machineId: string | null;
  /** When the link was confirmed (ms). */
  createdAt: number }
export interface TelegramJob { id: string; sender: string; fence: string; attempts: number; expiresAt: number; approvalPoll: boolean; payload: Record<string, unknown> }

export const TELEGRAM_LINK_TTL_MS = 10 * 60_000;
export const TELEGRAM_PER_MINUTE = 30;
const ACTIVE = ["ready", "leased", "sending"] as const;
const LEASE_MS = 60_000;
const MAX_QUARANTINES_PER_LEASE = 50;
const MAX_EXPIRED_SENDS_PER_LEASE = 50;
const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";
const hash = (code: string) => createHash("sha256").update(`telegram-link-v1\0${code}`).digest("hex");

export class TelegramRepositoryError extends Error {
  constructor(readonly code: "already_linked" | "invalid_link" | "capacity" | "invalid_input") {
    super("Unable to complete Telegram request");
    this.name = "TelegramRepositoryError";
  }
}

function connection(row: TelegramDatabase["telegram_connections"]): TelegramConnection {
  return { id: row.id, owner: row.owner, telegramUserId: row.telegram_user_id, username: row.username, chatId: row.chat_id, machineId: row.machine_id, createdAt: Number(row.created_at) };
}

/** Uses the injected pool without owning it. One advisory lock fences links, connections and the queue. */
export function createTelegramRepository(platform: PlatformDB, keys: MessagingPayloadKeys, now: () => number = Date.now) {
  const db = platform.kysely as unknown as Kysely<TelegramDatabase>;
  const { current: key, keyId, open } = createMessagingPayloadKeyRing(keys);
  async function transaction<T>(work: (trx: DB) => Promise<T>): Promise<T> {
    await platform.ready;
    return platform.transaction(async (scoped) => {
      const trx = scoped.executor as unknown as DB;
      await sql`SELECT pg_advisory_xact_lock(5460002)`.execute(trx);
      return work(trx);
    });
  }

  /** R-T2: Settings shows `t.me/<bot>?start=<code>`; one live code per owner. */
  async function startLink(owner: string): Promise<{ linkId: string; code: string; expiresAt: number }> {
    if (!/^[\w-]{1,128}$/.test(owner)) throw new TelegramRepositoryError("invalid_input");
    return transaction(async (trx) => {
      const time = now();
      if (await trx.selectFrom("telegram_connections").select("owner").where("owner", "=", owner).executeTakeFirst()) throw new TelegramRepositoryError("already_linked");
      const live = await trx.selectFrom("telegram_link_challenges").select((eb) => eb.fn.countAll<number>().as("count")).where("expires_at", ">", time).executeTakeFirstOrThrow();
      if (Number(live.count) >= 10_000) throw new TelegramRepositoryError("capacity");
      const recent = await trx.selectFrom("telegram_link_challenges").select((eb) => eb.fn.countAll<number>().as("count")).where("owner", "=", owner)
        .where("created_at", ">", time - TELEGRAM_LINK_TTL_MS).executeTakeFirstOrThrow();
      if (Number(recent.count) >= 5) throw new TelegramRepositoryError("capacity");
      // A replaced link stops counting as live capacity.
      await trx.updateTable("telegram_link_challenges").set({ state: "blocked", expires_at: time }).where("owner", "=", owner).where("state", "in", ["open", "bound"]).execute();
      const code = Array.from({ length: 12 }, () => ALPHABET[randomInt(0, ALPHABET.length)]).join("");
      const linkId = randomUUID();
      const expiresAt = time + TELEGRAM_LINK_TTL_MS;
      await trx.insertInto("telegram_link_challenges").values({ link_id: linkId, owner, code_hash: hash(code), telegram_user_id: null, username: null,
        state: "open", expires_at: expiresAt, created_at: time }).execute();
      return { linkId, code, expiresAt };
    });
  }

  /** `/start <code>` binds the sender, but nothing links until the owner confirms (a leaked code cannot link a stranger). */
  async function bindStart(code: string, telegramUserId: string, username: string | null): Promise<"bound" | "rejected"> {
    if (!/^[a-z2-9]{12}$/.test(code)) return "rejected";
    return transaction(async (trx) => {
      const time = now();
      const challenge = await trx.selectFrom("telegram_link_challenges").selectAll().where("code_hash", "=", hash(code)).forUpdate().executeTakeFirst();
      if (!challenge || challenge.state !== "open" || challenge.expires_at <= time) return "rejected";
      if (await trx.selectFrom("telegram_connections").select("owner").where("telegram_user_id", "=", telegramUserId).executeTakeFirst()) return "rejected";
      await trx.updateTable("telegram_link_challenges").set({ state: "bound", telegram_user_id: telegramUserId, username: username?.slice(0, 64) ?? null })
        .where("link_id", "=", challenge.link_id).where("state", "=", "open").execute();
      return "bound";
    });
  }

  async function pending(owner: string): Promise<{ linkId: string; state: "open" | "bound"; username: string | null; expiresAt: number } | null> {
    const row = await db.selectFrom("telegram_link_challenges").select(["link_id", "state", "username", "expires_at"]).where("owner", "=", owner)
      .where("state", "in", ["open", "bound"]).where("expires_at", ">", now()).orderBy("created_at", "desc").executeTakeFirst();
    return row ? { linkId: row.link_id, state: row.state as "open" | "bound", username: row.username, expiresAt: row.expires_at } : null;
  }

  async function confirm(owner: string, linkId: string): Promise<TelegramConnection> {
    return transaction(async (trx) => {
      const time = now();
      const challenge = await trx.selectFrom("telegram_link_challenges").selectAll().where("link_id", "=", linkId).forUpdate().executeTakeFirst();
      if (!challenge || challenge.owner !== owner || challenge.state !== "bound" || challenge.expires_at <= time || !challenge.telegram_user_id) {
        throw new TelegramRepositoryError("invalid_link");
      }
      const clash = await trx.selectFrom("telegram_connections").select("owner")
        .where((eb) => eb.or([eb("owner", "=", owner), eb("telegram_user_id", "=", challenge.telegram_user_id!)])).executeTakeFirst();
      if (clash) throw new TelegramRepositoryError("already_linked");
      const row = { id: randomUUID(), owner, telegram_user_id: challenge.telegram_user_id, username: challenge.username, chat_id: null, machine_id: null, created_at: time };
      await trx.insertInto("telegram_connections").values(row).execute();
      await trx.updateTable("telegram_link_challenges").set({ state: "consumed" }).where("link_id", "=", linkId).execute();
      return connection(row);
    });
  }

  async function hasUndeliveredApproval(owner: string, connectionId: string): Promise<boolean | null> {
    await platform.ready;
    // The active queue admits at most 100 jobs per sender. Join to the live owner before reading any ciphertext.
    const jobs = await db.selectFrom("telegram_jobs as j")
      .innerJoin("telegram_connections as c", "c.telegram_user_id", "j.sender")
      .select(["j.payload", "j.key_id"]).where("c.owner", "=", owner).where("c.id", "=", connectionId)
      .where("j.state", "in", ACTIVE).where("j.expires_at", ">", now()).where("j.payload", "is not", null)
      .limit(100).execute();
    let readable = true;
    for (const job of jobs) {
      if (!job.payload) continue;
      const payload = open(job.payload, job.key_id);
      if (!payload) readable = false;
      else if (hasRejectedApprovalNotice(payload, owner, connectionId)) return true;
    }
    return readable ? false : null;
  }

  async function getConnection(owner: string): Promise<TelegramConnection | null> {
    const row = await db.selectFrom("telegram_connections").selectAll().where("owner", "=", owner).executeTakeFirst();
    return row ? connection(row) : null;
  }
  async function getConnectionBySender(telegramUserId: string): Promise<TelegramConnection | null> {
    const row = await db.selectFrom("telegram_connections").selectAll().where("telegram_user_id", "=", telegramUserId).executeTakeFirst();
    return row ? connection(row) : null;
  }
  async function bindChat(owner: string, connectionId: string, machineId: string, chatId: string): Promise<void> {
    await db.updateTable("telegram_connections").set({ machine_id: machineId, chat_id: chatId }).where("owner", "=", owner).where("id", "=", connectionId).execute();
  }

  /** R-W4: unlink and revoke the sender's queued work in one transaction. */
  async function disconnect(where: { owner: string; connectionId?: string } | { telegramUserId: string }): Promise<boolean> {
    return transaction(async (trx) => {
      const time = now();
      let removal = "owner" in where
        ? trx.deleteFrom("telegram_connections").where("owner", "=", where.owner)
        : trx.deleteFrom("telegram_connections").where("telegram_user_id", "=", where.telegramUserId);
      if ("connectionId" in where && where.connectionId) removal = removal.where("id", "=", where.connectionId);
      const removed = await removal.returning("telegram_user_id").executeTakeFirst();
      if (!removed) return false;
      // In-flight work is revoked too: its fence stops matching, so a pending poll can never deliver to an unlinked account.
      await trx.updateTable("telegram_jobs").set({ state: "revoked", payload: null, fence: null, lease_expires_at: null, finished_at: time })
        .where("sender", "=", removed.telegram_user_id).where("state", "in", ["ready", "leased"]).execute();
      return true;
    });
  }

  /**
   * R-W4 STOP from the chat. One transaction removes the link, revokes the sender's work and stores the
   * STOP's receipt (its update id) with the confirmation to send, so a retried webhook either finds
   * nothing done or finds the receipt, and never reports a different outcome.
   * `confirmation: null` records the receipt alone (kill switch off: nothing is sent).
   */
  async function stop(input: { id: string; telegramUserId: string; sentAtSeconds: number; expiresAt: number;
    confirmation: ((removed: boolean) => Record<string, unknown>) | null }): Promise<"stopped" | "not_linked" | "duplicate"> {
    return transaction(async (trx) => {
      const time = now();
      if (await trx.selectFrom("telegram_jobs").select("id").where("id", "=", input.id).executeTakeFirst()) return "duplicate";
      const current = await trx.selectFrom("telegram_connections").select(["id", "created_at"]).where("telegram_user_id", "=", input.telegramUserId).executeTakeFirst();
      // Telegram dates have second precision. A STOP from the link's own second counts as sent after it;
      // only a STOP from an earlier second is a stale retry that must not remove a newer link.
      const removed = current !== undefined && Math.floor(Number(current.created_at) / 1000) <= input.sentAtSeconds;
      if (removed) {
        await trx.deleteFrom("telegram_connections").where("id", "=", current.id).execute();
        // In-flight work is revoked too: its fence stops matching, so a pending poll can never deliver to an unlinked account.
        await trx.updateTable("telegram_jobs").set({ state: "revoked", payload: null, fence: null, lease_expires_at: null, finished_at: time })
          .where("sender", "=", input.telegramUserId).where("state", "in", ["ready", "leased"]).execute();
      }
      const counts = await trx.selectFrom("telegram_jobs").select([
        sql<string>`count(*) FILTER (WHERE state IN ('ready','leased','sending'))::text`.as("active"),
        sql<string>`count(*) FILTER (WHERE sender = ${input.telegramUserId} AND state IN ('ready','leased','sending'))::text`.as("sender_active"),
      ]).executeTakeFirstOrThrow();
      // A full queue never refuses the unlink: the receipt is kept and only the confirmation is skipped.
      const payload = Number(counts.active) < 10_000 && Number(counts.sender_active) < 100 ? input.confirmation?.(removed) : undefined;
      await trx.insertInto("telegram_jobs").values({ id: input.id, sender: input.telegramUserId, payload: payload ? encryptWhatsAppPayload(payload, key) : null,
        key_id: payload ? keyId : null,
        state: payload ? "ready" : "failed", attempts: 0, fence: null, lease_expires_at: null, available_at: time, expires_at: input.expiresAt, created_at: time,
        finished_at: payload ? null : time }).execute();
      return removed ? "stopped" : "not_linked";
    });
  }

  /** Telegram `update_id` is the job id, so a redelivered update is a no-op. */
  async function enqueue(input: { id: string; sender: string; payload: Record<string, unknown>; expiresAt: number;
    notice?: boolean; expectedConnectionId?: string | null }): Promise<"queued" | "duplicate" | "rate_limited" | "full" | "connection_changed"> {
    return transaction(async (trx) => {
      const time = now();
      if (await trx.selectFrom("telegram_jobs").select("id").where("id", "=", input.id).executeTakeFirst()) return "duplicate";
      if (input.expectedConnectionId !== undefined) {
        // Erasure and unlink share this lock. An ingress snapshot cannot recreate a deleted sender's queue.
        const current = await trx.selectFrom("telegram_connections").select("id").where("telegram_user_id", "=", input.sender).executeTakeFirst();
        if ((current?.id ?? null) !== input.expectedConnectionId) return "connection_changed";
      }
      const counts = await trx.selectFrom("telegram_jobs").select([
        sql<string>`count(*) FILTER (WHERE state IN ('ready','leased','sending'))::text`.as("active"),
        sql<string>`count(*) FILTER (WHERE sender = ${input.sender} AND state IN ('ready','leased','sending'))::text`.as("sender_active"),
        sql<string>`count(*) FILTER (WHERE sender = ${input.sender} AND created_at > ${time - 60_000})::text`.as("sender_minute"),
      ]).executeTakeFirstOrThrow();
      if (!input.notice && Number(counts.sender_minute) >= TELEGRAM_PER_MINUTE) return "rate_limited";
      if (Number(counts.active) >= 10_000 || Number(counts.sender_active) >= 100) return "full";
      const row = await trx.insertInto("telegram_jobs").values({ id: input.id, sender: input.sender, payload: encryptWhatsAppPayload(input.payload, key),
        key_id: keyId,
        state: "ready", attempts: 0, fence: null, lease_expires_at: null, available_at: time, expires_at: input.expiresAt, created_at: time, finished_at: null })
        .onConflict((oc) => oc.column("id").doNothing()).returning("id").executeTakeFirst();
      return row ? "queued" : "duplicate";
    });
  }

  /** One in-flight job per sender. Deferred inbound work preserves FIFO while approval polls wait independently. */
  async function lease(): Promise<TelegramJob | null> {
    // Commit each quarantine before looking again so a later failure cannot undo it.
    for (let quarantined = 0; quarantined < MAX_QUARANTINES_PER_LEASE; quarantined++) {
      const next = await leaseNext();
      if (next !== "quarantined") return next;
    }
    return null;
  }

  async function leaseNext(): Promise<TelegramJob | "quarantined" | null> {
    return transaction(async (trx) => {
      const time = now();
      await trx.updateTable("telegram_jobs").set({ state: "expired", payload: null, fence: null, finished_at: time }).where("state", "in", [...ACTIVE]).where("expires_at", "<=", time).execute();
      const expiredSends = await trx.selectFrom("telegram_jobs").select(["id", "payload", "key_id"])
        .where("state", "=", "sending").where("lease_expires_at", "<=", time).orderBy("lease_expires_at").limit(MAX_EXPIRED_SENDS_PER_LEASE).execute();
      const continuations: string[] = [];
      const unknownSends: string[] = [];
      for (const job of expiredSends) {
        const payload = job.payload && open(job.payload, job.key_id);
        // An approval notice may have gone out. The checkpoint resumes the run without sending the notice again.
        if (payload && payload.kind === "run") continuations.push(job.id);
        else unknownSends.push(job.id);
      }
      if (continuations.length) await trx.updateTable("telegram_jobs")
        .set({ state: "ready", fence: null, lease_expires_at: null, available_at: time, approval_poll: true })
        .where("id", "in", continuations).where("state", "=", "sending").where("lease_expires_at", "<=", time).execute();
      if (unknownSends.length) await trx.updateTable("telegram_jobs")
        .set({ state: "unknown", payload: null, fence: null, lease_expires_at: null, finished_at: time })
        .where("id", "in", unknownSends).where("state", "=", "sending").where("lease_expires_at", "<=", time).execute();
      await trx.updateTable("telegram_jobs").set({ state: "ready", fence: null, lease_expires_at: null }).where("state", "=", "leased").where("lease_expires_at", "<=", time).execute();
      const job = await trx.selectFrom("telegram_jobs as j").selectAll("j").where("j.state", "=", "ready").where("j.available_at", "<=", time)
        .where(({ not, exists, selectFrom }) => not(exists(selectFrom("telegram_jobs as busy").select("busy.id")
          .whereRef("busy.sender", "=", "j.sender").where("busy.state", "in", ["leased", "sending"]))))
        .where(({ not, exists, selectFrom }) => not(exists(selectFrom("telegram_jobs as earlier").select("earlier.id")
          .whereRef("earlier.sender", "=", "j.sender").where("earlier.state", "=", "ready")
          .where("earlier.approval_poll", "=", false).whereRef("earlier.sequence", "<", "j.sequence"))))
        .orderBy("j.available_at").orderBy("j.sequence").limit(1).executeTakeFirst();
      if (!job) return null;
      const payload = job.payload && open(job.payload, job.key_id);
      if (!payload) {
        await trx.updateTable("telegram_jobs").set({ state: "failed", payload: null, fence: null, lease_expires_at: null, finished_at: time })
          .where("id", "=", job.id).where("state", "=", "ready").execute();
        console.warn("[telegram] Unreadable job quarantined", job.id);
        return "quarantined";
      }
      const fence = randomBytes(16).toString("hex");
      await trx.updateTable("telegram_jobs").set({ state: "leased", fence, lease_expires_at: time + LEASE_MS, attempts: sql<number>`attempts + 1` }).where("id", "=", job.id).execute();
      return { id: job.id, sender: job.sender, fence, attempts: job.attempts + 1, expiresAt: job.expires_at, approvalPoll: job.approval_poll, payload };
    });
  }

  async function checkpoint(id: string, fence: string, payload: Record<string, unknown>): Promise<boolean> {
    const row = await db.updateTable("telegram_jobs").set({ payload: encryptWhatsAppPayload(payload, key), key_id: keyId }).where("id", "=", id).where("fence", "=", fence)
      .where("state", "=", "leased").returning("id").executeTakeFirst();
    return Boolean(row);
  }
  async function markSending(id: string, fence: string, continuation?: { kind: "run" } & Record<string, unknown>): Promise<boolean> {
    const row = await db.updateTable("telegram_jobs").set({ state: "sending", lease_expires_at: now() + LEASE_MS,
      ...(continuation ? { payload: encryptWhatsAppPayload(continuation, key), key_id: keyId, approval_poll: true } : {}) }).where("id", "=", id).where("fence", "=", fence)
      .where("state", "=", "leased").returning("id").executeTakeFirst();
    return Boolean(row);
  }
  async function finish(id: string, fence: string, state: "complete" | "failed" | "unknown"): Promise<boolean> {
    const row = await db.updateTable("telegram_jobs").set({ state, payload: null, fence: null, lease_expires_at: null, finished_at: now() })
      .where("id", "=", id).where("fence", "=", fence).where("state", "in", ["leased", "sending"]).returning("id").executeTakeFirst();
    return Boolean(row);
  }
  async function retry(id: string, fence: string, delayMs: number,
    options: { state?: "leased" | "sending"; approvalPoll?: boolean; payload?: Record<string, unknown> } = {}): Promise<boolean> {
    const row = await db.updateTable("telegram_jobs").set({ state: "ready", fence: null, lease_expires_at: null, available_at: now() + delayMs,
      ...(options.approvalPoll ? { approval_poll: true } : {}),
      ...(options.payload ? { payload: encryptWhatsAppPayload(options.payload, key), key_id: keyId } : {}) })
      .where("id", "=", id).where("fence", "=", fence).where("state", "=", options.state ?? "leased").returning("id").executeTakeFirst();
    return Boolean(row);
  }
  async function cleanup(): Promise<void> {
    const time = now();
    await db.deleteFrom("telegram_jobs").where("finished_at", "<", time - 7 * 86_400_000).execute();
    await db.deleteFrom("telegram_link_challenges").where("expires_at", "<", time - 86_400_000).execute();
  }
  /** Account deletion: every Telegram row for this owner. */
  async function eraseOwner(owner: string): Promise<void> {
    await transaction(async (trx) => {
      const removed = await trx.deleteFrom("telegram_connections").where("owner", "=", owner).returning("telegram_user_id").execute();
      for (const row of removed) await trx.deleteFrom("telegram_jobs").where("sender", "=", row.telegram_user_id).execute();
      await trx.deleteFrom("telegram_link_challenges").where("owner", "=", owner).execute();
    });
  }
  return { hasUndeliveredApproval, startLink, bindStart, pending, confirm, getConnection, getConnectionBySender, bindChat, disconnect, stop, enqueue, lease, checkpoint, markSending, finish, retry, cleanup, eraseOwner };
}
export type TelegramRepository = ReturnType<typeof createTelegramRepository>;
