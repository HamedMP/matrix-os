import { setTimeout as delay } from "node:timers/promises";
import { sql, type Kysely } from "kysely";
import {
  MESSAGING_BRIDGE_CHANGED_EVENT,
  MatrixRoomIdSchema,
  type MessagingBridgeChangedEvent,
  type MessagingBridgeNetwork,
  type MessagingBridgeSession,
} from "@matrix-os/contracts/messaging-bridge";
import { errorName } from "./bridge-http.js";
import { MatrixRequestError, MATRIX_SYNC_LONG_POLL_MS, type BridgeMatrixClient, type MatrixSyncResponse } from "./bridge-matrix-client.js";
import {
  classifyTimelineEvent,
  detectBridgeNetwork,
  isBridgeNamespaceUser,
  memberDisplayNames,
  roomDisplayName,
  serverNameOf,
  type MatrixClientEvent,
} from "./bridge-room-state.js";
import type { BridgeSessionProvider } from "./bridge-session.js";
import {
  BridgeSyncPositionConflictError,
  type BridgeAccountRow,
  type BridgeConversationUpsert,
  type BridgeMessageInsert,
  type KnownBridgeRoom,
  type MessagingBridgeDatabase,
  type MessagingBridgeStore,
} from "./bridge-store.js";

export const SYNC_BACKOFF_MIN_MS = 1_000;
export const SYNC_BACKOFF_MAX_MS = 60_000;
export const SYNC_LOCK_RETRY_MS = 30_000;
export const SYNC_LOCK_HEARTBEAT_MS = 15_000;
const IGNORED_ROOM_CAP = 256;
/**
 * A portal can arrive before the link handler records its account (the bridge
 * creates portals as soon as the login completes). Sync keeps its position and
 * refetches the batch for at most this long per position, however many portals
 * it holds, then skips those rooms and does not hold for them again.
 */
export const SYNC_UNMATCHED_PORTAL_HOLD_MS = 120_000;
export const SYNC_HOLD_RETRY_MS = 2_000;
/**
 * A limited timeline left events out between the stored position (or, on the
 * first sync, the start of the history) and this batch. Sync fills that gap
 * from `prev_batch` before advancing, at most this many pages of this many
 * events per room (1,000 events); anything older is logged and skipped.
 */
export const BACKFILL_PAGE_LIMIT = 100;
export const BACKFILL_MAX_PAGES = 10;

/* ------------------------------------------------------------------ */
/* Single-sync guarantee                                               */
/* ------------------------------------------------------------------ */

export interface BridgeSyncLockHandle {
  /** Aborted when the lock holder's connection is lost. */
  readonly lost: AbortSignal;
  release(): Promise<void>;
}

export interface BridgeSyncLock {
  tryAcquire(ownerId: string): Promise<BridgeSyncLockHandle | null>;
}

/**
 * Session-level Postgres advisory lock held on one pinned connection for the
 * lifetime of the sync loop, so two gateway processes never both sync.
 */
export function createPostgresAdvisoryLock(
  kysely: Kysely<MessagingBridgeDatabase>,
  options: { heartbeatMs?: number } = {},
): BridgeSyncLock {
  const heartbeatMs = options.heartbeatMs ?? SYNC_LOCK_HEARTBEAT_MS;
  return {
    async tryAcquire(ownerId) {
      const key = `matrix-os:messaging-bridge-sync:${ownerId}`;
      const lost = new AbortController();
      let releaseHold!: () => void;
      const hold = new Promise<void>((resolve) => { releaseHold = resolve; });
      let reportAcquired!: (locked: boolean) => void;
      const acquired = new Promise<boolean>((resolve) => { reportAcquired = resolve; });
      const holder = kysely.connection().execute(async (connection) => {
        const result = await sql<{ locked: boolean }>`SELECT pg_try_advisory_lock(hashtextextended(${key}, 0)) AS locked`.execute(connection);
        const locked = result.rows[0]?.locked === true;
        reportAcquired(locked);
        if (!locked) return;
        const released = new AbortController();
        void hold.then(() => released.abort());
        try {
          // Postgres frees the lock when this connection drops, while nothing waits on it here;
          // a periodic query on the same connection notices the drop and reports the lock lost.
          while (!released.signal.aborted) {
            await abortableSleep(heartbeatMs, released.signal);
            if (!released.signal.aborted) await sql`SELECT 1`.execute(connection);
          }
        } finally {
          await sql`SELECT pg_advisory_unlock(hashtextextended(${key}, 0))`.execute(connection);
        }
      }).catch((err: unknown) => {
        console.warn("[messages/bridge-sync] advisory lock connection failed", errorName(err));
        reportAcquired(false);
        lost.abort();
      });
      if (!await acquired) {
        await holder;
        return null;
      }
      return {
        lost: lost.signal,
        async release() {
          releaseHold();
          await holder;
        },
      };
    },
  };
}

/** The batch holds a portal whose account is not recorded yet; it is fetched again shortly. */
export class BridgeSyncHoldError extends Error {
  constructor() {
    super("Messaging bridge sync is waiting for a linked account");
    this.name = "BridgeSyncHoldError";
  }
}

/* ------------------------------------------------------------------ */
/* Sync service                                                        */
/* ------------------------------------------------------------------ */

export type BridgeSyncHealth = "idle" | "ok" | "unavailable";

export interface BridgeSyncService {
  /** Starts the loop if it is not running. Idempotent. */
  ensureRunning(): void;
  /** Aborts the in-flight request and waits for the loop to exit. */
  stop(): Promise<void>;
  /** One fetch-and-apply cycle; the loop's unit of work. */
  syncOnce(signal?: AbortSignal): Promise<void>;
  running(): boolean;
  health(): BridgeSyncHealth;
}

export interface BridgeSyncServiceOptions {
  ownerId: string;
  store: MessagingBridgeStore;
  sessions: BridgeSessionProvider;
  matrix: BridgeMatrixClient;
  lock: BridgeSyncLock;
  onChanged(event: MessagingBridgeChangedEvent): void;
  random?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  longPollMs?: number;
  lockRetryMs?: number;
  now?: () => number;
}

export function syncBackoffMs(failures: number, random: () => number): number {
  const base = Math.min(SYNC_BACKOFF_MAX_MS, SYNC_BACKOFF_MIN_MS * 2 ** Math.max(0, failures - 1));
  return Math.min(SYNC_BACKOFF_MAX_MS, Math.round(base * (1 + random())));
}

async function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  try {
    await delay(ms, undefined, { signal });
  } catch (err: unknown) {
    if (!(err instanceof Error && err.name === "AbortError")) throw err;
  }
}

/**
 * The account a portal room belongs to. Incremental syncs usually omit
 * unchanged bridge state, so without a receiver a known room keeps its
 * account. A receiver must match a linked login; only a new room without one
 * falls back to the network's account.
 */
function pickAccount(
  accounts: BridgeAccountRow[],
  network: MessagingBridgeNetwork,
  receiver: string | undefined,
  existing: KnownBridgeRoom | undefined,
): string | null {
  const forNetwork = accounts.filter((account) => account.network === network);
  if (receiver) {
    return forNetwork.find((account) => account.loginId === receiver)?.id
      ?? (existing?.network === network ? existing.accountId : null);
  }
  if (existing?.network === network) return existing.accountId;
  return forNetwork[0]?.id ?? null;
}

function inviterOf(events: MatrixClientEvent[], ownUserId: string): string | null {
  const invite = events.find((event) => event.type === "m.room.member" && event.state_key === ownUserId
    && event.content?.membership === "invite");
  return typeof invite?.sender === "string" ? invite.sender : null;
}

export function createBridgeSyncService(options: BridgeSyncServiceOptions): BridgeSyncService {
  const random = options.random ?? Math.random;
  const sleep = options.sleep ?? abortableSleep;
  const longPollMs = options.longPollMs ?? MATRIX_SYNC_LONG_POLL_MS;
  const lockRetryMs = options.lockRetryMs ?? SYNC_LOCK_RETRY_MS;
  // Rooms confirmed not to be portals (bridge bot management rooms); capped, oldest evicted.
  const ignoredRooms = new Set<string>();
  // Portals whose hold ran out without an account: skipped at once from then on. Capped, oldest evicted.
  const expiredPortals = new Set<string>();
  // When sync first held at this position: one deadline for the whole batch.
  let held: { since: string | null; at: number } | null = null;
  const now = options.now ?? Date.now;
  let controller: AbortController | null = null;
  let loop: Promise<void> | null = null;
  let health: BridgeSyncHealth = "idle";

  function remember(rooms: Set<string>, roomId: string): void {
    rooms.delete(roomId);
    rooms.add(roomId);
    while (rooms.size > IGNORED_ROOM_CAP) {
      const oldest = rooms.values().next().value;
      if (oldest === undefined) break;
      rooms.delete(oldest);
    }
  }

  async function acceptInvites(session: MessagingBridgeSession, response: MatrixSyncResponse, signal?: AbortSignal): Promise<void> {
    const serverName = serverNameOf(session.userId);
    if (!serverName) return;
    for (const [roomId, invite] of Object.entries(response.rooms?.invite ?? {})) {
      if (!MatrixRoomIdSchema.safeParse(roomId).success) continue;
      const inviter = inviterOf(invite.invite_state?.events ?? [], session.userId);
      if (!inviter || !isBridgeNamespaceUser(inviter, serverName)) continue;
      try {
        await options.sessions.withSession((current) => options.matrix.joinRoom(current, roomId, signal));
      } catch (err: unknown) {
        // A permanently refused invite must not wedge the loop; transient failures retry the batch.
        if (err instanceof MatrixRequestError && !err.retryable) {
          console.warn("[messages/bridge-sync] invite refused by homeserver", err.status);
          continue;
        }
        throw err;
      }
    }
  }

  /** Events between `from` and `to` (or the start of the history), oldest first, plus member state naming their senders. */
  async function backfill(roomId: string, from: string, to: string | null, signal?: AbortSignal): Promise<{ events: MatrixClientEvent[]; state: MatrixClientEvent[] }> {
    const events: MatrixClientEvent[] = [];
    const state: MatrixClientEvent[] = [];
    let token: string | undefined = from;
    for (let page = 0; token && page < BACKFILL_MAX_PAGES; page += 1) {
      const pageFrom: string = token;
      let result;
      try {
        result = await options.sessions.withSession((current) => options.matrix.getMessages(current, {
          roomId,
          from: pageFrom,
          ...(to ? { to } : {}),
          limit: BACKFILL_PAGE_LIMIT,
          ...(signal ? { signal } : {}),
        }));
      } catch (err: unknown) {
        // A room the homeserver refuses to page must not wedge the loop; transient failures retry the batch.
        if (err instanceof MatrixRequestError && !err.retryable) {
          console.warn("[messages/bridge-sync] history gap could not be filled", err.status);
          return { events: events.reverse(), state };
        }
        throw err;
      }
      events.push(...result.chunk);
      state.push(...result.state);
      // `end` is omitted at the start of the visible history; a filtered page can be empty and still continue.
      token = result.end && result.end !== pageFrom ? result.end : undefined;
    }
    if (token) console.warn("[messages/bridge-sync] history gap larger than the backfill cap; older events skipped", BACKFILL_MAX_PAGES * BACKFILL_PAGE_LIMIT);
    // Pages run newest first.
    return { events: events.reverse(), state };
  }

  async function syncOnce(signal?: AbortSignal): Promise<void> {
    const since = await options.store.getSyncPosition(options.ownerId);
    const response = await options.sessions.withSession((session) => options.matrix.sync(session, {
      ...(since ? { since } : {}),
      timeoutMs: since ? longPollMs : 0,
      ...(signal ? { signal } : {}),
    }));
    const session = await options.sessions.current();
    await acceptInvites(session, response, signal);

    const joined = Object.entries(response.rooms?.join ?? {})
      .filter(([roomId]) => MatrixRoomIdSchema.safeParse(roomId).success);
    const known = await options.store.getKnownRooms(options.ownerId, joined.map(([roomId]) => roomId));
    const accounts = await options.store.listBridgeAccounts(options.ownerId);
    const conversations: BridgeConversationUpsert[] = [];
    const messages: BridgeMessageInsert[] = [];
    const waiting: string[] = [];

    for (const [roomId, room] of joined) {
      const timeline = room.timeline?.events ?? [];
      let stateEvents: MatrixClientEvent[] = [...(room.state?.events ?? []), ...timeline.filter((event) => typeof event.state_key === "string")];
      const classified = timeline.flatMap((event) => {
        const result = classifyTimelineEvent(event, session.userId);
        return result ? [result] : [];
      });
      const existing: KnownBridgeRoom | undefined = known.get(roomId);
      let detected = detectBridgeNetwork(stateEvents);
      if (!detected && !existing) {
        if (ignoredRooms.has(roomId) || classified.length === 0) continue;
        try {
          stateEvents = await options.sessions.withSession((current) => options.matrix.getRoomState(current, roomId, signal));
        } catch (err: unknown) {
          // One room whose full state is too large to read must not stop every other room's sync.
          if (!(err instanceof MatrixRequestError) || !err.tooLarge) throw err;
          console.warn("[messages/bridge-sync] room state too large to identify; skipping its events in this batch");
          continue;
        }
        detected = detectBridgeNetwork(stateEvents);
        if (!detected) {
          remember(ignoredRooms, roomId);
          continue;
        }
      }
      const network = detected?.network ?? existing!.network;
      const accountId = pickAccount(accounts, network, detected?.receiver, existing);
      if (!accountId) {
        if (!expiredPortals.has(roomId)) waiting.push(roomId);
        continue;
      }
      expiredPortals.delete(roomId);
      const gap = room.timeline?.limited && room.timeline.prev_batch
        ? await backfill(roomId, room.timeline.prev_batch, since, signal)
        : { events: [], state: [] };
      const backfilled = gap.events.flatMap((event) => {
        const result = classifyTimelineEvent(event, session.userId);
        return result ? [result] : [];
      });
      const renamed = stateEvents.some((event) => event.type === "m.room.name");
      const displayName = !existing || renamed ? roomDisplayName(stateEvents, session.userId) : existing.displayName;
      if (!existing || existing.network !== network || existing.accountId !== accountId || existing.displayName !== displayName) {
        conversations.push({ roomId, network, accountId, displayName });
      }
      const names = memberDisplayNames([...gap.state, ...stateEvents]);
      for (const event of [...backfilled, ...classified]) {
        messages.push({
          roomId,
          eventId: event.eventId,
          direction: event.direction,
          senderName: event.direction === "outgoing" ? "You" : names.get(event.sender) ?? displayName,
          kind: event.kind,
          body: event.body,
          occurredAt: event.occurredAt,
          ...(event.transactionId ? { transactionId: event.transactionId } : {}),
        });
      }
    }

    if (waiting.length > 0) {
      if (held?.since !== since) held = { since, at: now() };
      if (now() - held.at <= SYNC_UNMATCHED_PORTAL_HOLD_MS) throw new BridgeSyncHoldError();
      for (const roomId of waiting) remember(expiredPortals, roomId);
    }
    held = null;
    const result = await options.store.applySyncBatch({
      ownerId: options.ownerId,
      previousBatch: since,
      nextBatch: response.next_batch,
      conversations,
      messages,
    });
    const updatedAt = new Date().toISOString();
    if (result.conversationsChanged) {
      options.onChanged({ type: MESSAGING_BRIDGE_CHANGED_EVENT, scope: "conversations", updatedAt });
    }
    for (const roomId of result.changedRoomIds) {
      options.onChanged({ type: MESSAGING_BRIDGE_CHANGED_EVENT, scope: "messages", roomId, updatedAt });
    }
  }

  async function runWithLock(signal: AbortSignal, lostSignal: AbortSignal): Promise<void> {
    const cycle = AbortSignal.any([signal, lostSignal]);
    let failures = 0;
    while (!cycle.aborted) {
      try {
        await syncOnce(cycle);
        failures = 0;
        health = "ok";
      } catch (err: unknown) {
        if (cycle.aborted) return;
        if (err instanceof BridgeSyncPositionConflictError) continue;
        if (err instanceof BridgeSyncHoldError) {
          await sleep(SYNC_HOLD_RETRY_MS, cycle);
          continue;
        }
        failures += 1;
        health = "unavailable";
        const wait = syncBackoffMs(failures, random);
        console.warn("[messages/bridge-sync] sync failed; backing off", errorName(err), wait);
        await sleep(wait, cycle);
      }
    }
  }

  async function run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      let handle: BridgeSyncLockHandle | null = null;
      try {
        handle = await options.lock.tryAcquire(options.ownerId);
      } catch (err: unknown) {
        console.warn("[messages/bridge-sync] sync lock unavailable", errorName(err));
      }
      if (!handle) {
        await sleep(lockRetryMs, signal);
        continue;
      }
      try {
        await runWithLock(signal, handle.lost);
      } finally {
        await handle.release();
      }
    }
  }

  return {
    syncOnce,
    running: () => loop !== null,
    health: () => health,
    ensureRunning() {
      if (loop) return;
      const current = new AbortController();
      controller = current;
      loop = run(current.signal)
        .catch((err: unknown) => {
          console.error("[messages/bridge-sync] sync loop stopped", errorName(err));
        })
        .finally(() => {
          if (controller === current) {
            controller = null;
            loop = null;
          }
        });
    },
    async stop() {
      const active = loop;
      controller?.abort();
      await active;
      health = "idle";
    },
  };
}
