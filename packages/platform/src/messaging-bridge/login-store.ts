import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { sql, type ColumnType, type Kysely } from "kysely";
import { z } from "zod/v4";
import { MessagingBridgeLoginStepSchema, MessagingBridgeNetworkSchema, type MessagingBridgeNetwork } from "@matrix-os/contracts/messaging-bridge";
import type { PendingNativeStep } from "./step-normalizer.js";

/**
 * Pending bridge logins and the per-owner start limit, shared by every platform instance (spec 2701).
 * A row records the starting owner (a process id alone is never trusted) and the next step, which can
 * hold a QR or pairing code, so it is AES-256-GCM encrypted and bound to its row; field values are never
 * stored. Rows are capped per owner, expire 10 minutes after their last step, and are claimed and
 * cancelled at the bridge by the first instance to see them once expired. An ended flow leaves a marker
 * (`completed` with its login, or `cancelling`/`cancelled`) for the bridge's process lifetime, so a login
 * is attributed to, or logged out for, only the exact process that produced it (spec 2701).
 */
export const LOGIN_PROCESS_TTL_MS = 10 * 60_000;
export const LOGIN_PROCESS_CAP_PER_OWNER = 16;
export const LOGIN_START_LIMIT = 5;
export const LOGIN_START_WINDOW_MS = 10 * 60_000;
/** bridgev2 ends a login process 30 minutes after it starts. */
export const LOGIN_MARKER_TTL_MS = 35 * 60_000;
const SWEEP_INTERVAL_MS = 60_000;
const SWEEP_BATCH = 100;
const MAX_PENDING_BYTES = 65_536;

export interface MessagingBridgeLoginsTable {
  network: string;
  process_id: string;
  owner_id: string;
  matrix_user_id: string;
  pending_step: string;
  expires_at: ColumnType<Date, Date | string, Date | string>;
  /** Bumped on every step write; updates and expiry deletes are conditional on the value read. */
  revision: ColumnType<number, number | undefined, number>;
  state: ColumnType<LoginState, LoginState | undefined, LoginState>;
  /** JSON array of keyed hashes of the owner's login ids on this network when the process started; `~` marks one not live. */
  prior_refs: ColumnType<string, string | undefined, string>;
  /** The login the process produced, or that was logged out for its cancel; other processes never claim it. */
  login_ref: string | null;
}

/** `cancelling`: the bridge has not yet confirmed the process stopped; the sweeper retries it. */
export type LoginState = "pending" | "cancelling" | "cancelled" | "completed";

export interface MessagingBridgeLoginStartsTable {
  id: ColumnType<number, never, never>;
  owner_id: string;
  started_at: ColumnType<Date, Date | string, never>;
}

export interface MessagingBridgeLoginDatabase {
  messaging_bridge_logins: MessagingBridgeLoginsTable;
  messaging_bridge_login_starts: MessagingBridgeLoginStartsTable;
}

export async function createMessagingBridgeLoginTables(db: Kysely<any>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS messaging_bridge_logins (
      network TEXT NOT NULL CHECK (network IN ('whatsapp', 'telegram', 'linkedin')),
      process_id TEXT NOT NULL CHECK (char_length(process_id) BETWEEN 1 AND 128),
      owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 160),
      matrix_user_id TEXT NOT NULL CHECK (char_length(matrix_user_id) BETWEEN 3 AND 255),
      pending_step TEXT NOT NULL CHECK (char_length(pending_step) <= 131072),
      expires_at TIMESTAMPTZ NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
      state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'cancelling', 'cancelled', 'completed')),
      prior_refs TEXT NOT NULL DEFAULT '[]' CHECK (char_length(prior_refs) <= 4096),
      login_ref TEXT CHECK (char_length(login_ref) <= 64),
      PRIMARY KEY (network, process_id)
    )
  `.execute(db);
  await sql`ALTER TABLE messaging_bridge_logins ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1`.execute(db);
  await sql`ALTER TABLE messaging_bridge_logins ADD COLUMN IF NOT EXISTS state TEXT NOT NULL DEFAULT 'pending'`.execute(db);
  await sql`ALTER TABLE messaging_bridge_logins ADD COLUMN IF NOT EXISTS prior_refs TEXT NOT NULL DEFAULT '[]'`.execute(db);
  await sql`ALTER TABLE messaging_bridge_logins ADD COLUMN IF NOT EXISTS login_ref TEXT`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS messaging_bridge_logins_owner_idx ON messaging_bridge_logins (owner_id, expires_at)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS messaging_bridge_logins_expiry_idx ON messaging_bridge_logins (expires_at)`.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS messaging_bridge_login_starts (
      id BIGSERIAL PRIMARY KEY,
      owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 160),
      started_at TIMESTAMPTZ NOT NULL
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS messaging_bridge_login_starts_owner_idx ON messaging_bridge_login_starts (owner_id, started_at)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS messaging_bridge_login_starts_time_idx ON messaging_bridge_login_starts (started_at)`.execute(db);
}

export interface LoginProcessRecord {
  ownerId: string;
  network: MessagingBridgeNetwork;
  /** The owner's homeserver user the bridge process acts for. */
  userId: string;
  pending: PendingNativeStep;
  /** On create: the owner's login ids on this network before the process started, and which were live. */
  priorLoginIds?: string[];
  liveLoginIds?: string[];
}

/** A process removed by expiry or the per-owner cap; cancel it at the bridge. */
export interface AbandonedLogin {
  processId: string;
  network: MessagingBridgeNetwork;
  userId: string;
  /** Expired before the logout of the login its cancel attributed was confirmed. */
  logoutUnconfirmed?: true;
}

const PendingNativeStepSchema = z.object({
  stepId: z.string().min(1).max(128),
  nativeType: z.enum(["display_and_wait", "user_input", "cookies"]),
  txnId: z.string().min(1).max(128).optional(),
  fieldIds: z.array(z.object({
    id: z.string().min(1).max(128),
    required: z.boolean(),
    options: z.array(z.string().max(280)).max(50).optional(),
  }).strict()).max(12),
  step: MessagingBridgeLoginStepSchema,
  inFlightUntil: z.number().int().optional(),
}).strict();

class PendingStepCipher {
  private readonly key: Buffer;

  constructor(secret: string) {
    // Domain-separated from the owner-id derivation that uses the same secret.
    this.key = createHmac("sha256", secret).update("messaging-bridge-login-step-v1").digest();
  }

  private static aad(network: string, processId: string, ownerId: string): Buffer {
    return Buffer.from(`${network}\0${processId}\0${ownerId}`, "utf8");
  }

  seal(pending: PendingNativeStep, network: string, processId: string, ownerId: string): string {
    const clear = Buffer.from(JSON.stringify(pending), "utf8");
    if (clear.length > MAX_PENDING_BYTES) throw new Error("Pending login step is too large");
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(PendingStepCipher.aad(network, processId, ownerId));
    const sealed = Buffer.concat([cipher.update(clear), cipher.final()]);
    return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), sealed.toString("base64url")].join(".");
  }

  /** Null when the value cannot be opened (e.g. after a key rotation); the row is then treated as gone. */
  open(value: string, network: string, processId: string, ownerId: string): PendingNativeStep | null {
    const parts = value.split(".");
    if (parts.length !== 4 || parts[0] !== "v1") return null;
    const iv = Buffer.from(parts[1]!, "base64url");
    const tag = Buffer.from(parts[2]!, "base64url");
    if (iv.length !== 12 || tag.length !== 16) return null;
    let clear: string;
    try {
      const decipher = createDecipheriv("aes-256-gcm", this.key, iv);
      decipher.setAAD(PendingStepCipher.aad(network, processId, ownerId));
      decipher.setAuthTag(tag);
      clear = Buffer.concat([decipher.update(Buffer.from(parts[3]!, "base64url")), decipher.final()]).toString("utf8");
    } catch (error: unknown) {
      // GCM authentication failure is the only expected error here.
      if (error instanceof Error) return null;
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(clear);
    } catch (error: unknown) {
      if (error instanceof SyntaxError) return null;
      throw error;
    }
    const result = PendingNativeStepSchema.safeParse(parsed);
    return result.success ? (result.data as PendingNativeStep) : null;
  }
}

function abandoned(rows: Array<{ network: string; process_id: string; matrix_user_id: string; state?: string; login_ref?: string | null }>): AbandonedLogin[] {
  const out: AbandonedLogin[] = [];
  for (const row of rows) {
    const network = MessagingBridgeNetworkSchema.safeParse(row.network);
    if (network.success) out.push({ processId: row.process_id, network: network.data, userId: row.matrix_user_id, ...(row.state === "cancelling" && row.login_ref ? { logoutUnconfirmed: true as const } : {}) });
  }
  return out;
}

/** Serializes one owner's cap and rate-limit checks across instances for the rest of the transaction. */
async function lockOwner(db: Kysely<MessagingBridgeLoginDatabase>, ownerId: string): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtext(${`messaging-bridge-login:${ownerId}`}))`.execute(db);
}

export interface StoredLoginProcess extends LoginProcessRecord {
  revision: number;
}

/** What the bridge said a process ended with: its own completion, or the owner's linked logins after it vanished. */
export type LoginEvidence = { loginId?: string; candidates?: string[] };
export type SettledLogin = { outcome: "stale" } | { outcome: "done"; loginId?: string } | { outcome: "cancelled"; logout?: string };
export interface UnconfirmedCancel extends AbandonedLogin { ownerId: string }

export interface MessagingBridgeLoginStore {
  /** Counts the attempt and returns false when the owner is over the start limit. */
  tryStart(ownerId: string, at: number): Promise<boolean>;
  /** Records a process the bridge just started; returns processes evicted by the per-owner cap. */
  create(processId: string, record: LoginProcessRecord, at: number): Promise<AbandonedLogin[]>;
  /**
   * Stores the next step only if the row is still at `revision` (optimistic
   * concurrency in the write itself). False when another request advanced,
   * finished or cancelled the login meanwhile; a deleted row is never recreated.
   */
  advance(processId: string, record: LoginProcessRecord, revision: number, at: number): Promise<boolean>;
  /** The process only if it is live and was started by this owner on this network; an expired one is claimed. */
  get(processId: string, ownerId: string, network: MessagingBridgeNetwork, at: number): Promise<{ record?: StoredLoginProcess; abandoned?: AbandonedLogin }>;
  /** Marks the owner's pending, completed or unconfirmed process cancelled; returns it when there is one to clean up. */
  cancel(processId: string, ownerId: string, network: MessagingBridgeNetwork, at: number): Promise<AbandonedLogin | undefined>;
  /**
   * Ends a process: `fence` is the lease revision of a step, or "cancel" once the bridge stopped it.
   * A vanished process is credited a login only when exactly one is new since it started, unclaimed
   * by another process, and no other process of the owner on the network is still running.
   * A cancelled process yields the login to log out, never one that predates it or another process claimed;
   * it stays `cancelling` until a later settle no longer finds that login (`{ candidates: [] }` once logged out).
   */
  settle(processId: string, ownerId: string, network: MessagingBridgeNetwork, at: number, fence: number | "cancel", evidence: LoginEvidence): Promise<SettledLogin>;
  /** Cancels the bridge, or the logout of their login, has not confirmed yet, for the sweeper to retry. */
  unconfirmedCancels(at: number): Promise<UnconfirmedCancel[]>;
  /** Claims a bounded batch of expired processes and prunes old start records. */
  sweep(at: number): Promise<AbandonedLogin[]>;
}

export function createMessagingBridgeLoginStore(db: Kysely<MessagingBridgeLoginDatabase>, secret: string): MessagingBridgeLoginStore {
  const cipher = new PendingStepCipher(secret);
  const refKey = createHmac("sha256", secret).update("messaging-bridge-login-ref-v1").digest();
  const refOf = (network: string, loginId: string) => createHmac("sha256", refKey).update(`${network}\0${loginId}`).digest("base64url");

  return {
    async tryStart(ownerId, at) {
      const windowStart = new Date(at - LOGIN_START_WINDOW_MS);
      return db.transaction().execute(async (trx) => {
        await lockOwner(trx, ownerId);
        await trx.deleteFrom("messaging_bridge_login_starts")
          .where("owner_id", "=", ownerId)
          .where("started_at", "<=", windowStart)
          .execute();
        const { count } = await trx.selectFrom("messaging_bridge_login_starts")
          .select(eb => eb.fn.countAll<string>().as("count"))
          .where("owner_id", "=", ownerId)
          .executeTakeFirstOrThrow();
        if (Number(count) >= LOGIN_START_LIMIT) return false;
        await trx.insertInto("messaging_bridge_login_starts").values({ owner_id: ownerId, started_at: new Date(at) }).execute();
        return true;
      });
    },

    async create(processId, record, at) {
      const sealed = cipher.seal(record.pending, record.network, processId, record.ownerId);
      return db.transaction().execute(async (trx) => {
        await lockOwner(trx, record.ownerId);
        // Idempotent; a row owned by someone else is never overwritten.
        await trx.insertInto("messaging_bridge_logins")
          .values({
            network: record.network,
            process_id: processId,
            owner_id: record.ownerId,
            matrix_user_id: record.userId,
            pending_step: sealed,
            expires_at: new Date(at + LOGIN_PROCESS_TTL_MS),
            prior_refs: JSON.stringify((record.priorLoginIds ?? []).slice(0, 64).map(id => `${record.liveLoginIds?.includes(id) ? "" : "~"}${refOf(record.network, id)}`)),
          })
          // A start is authoritative for its new process id; a retried start for the same id
          // replaces the step and bumps the revision so older in-flight writes lose.
          .onConflict(conflict => conflict.columns(["network", "process_id"]).doUpdateSet(eb => ({
            matrix_user_id: eb.ref("excluded.matrix_user_id"),
            pending_step: eb.ref("excluded.pending_step"),
            expires_at: eb.ref("excluded.expires_at"),
            revision: sql<number>`messaging_bridge_logins.revision + 1`,
          })).where("messaging_bridge_logins.owner_id", "=", record.ownerId))
          .execute();
        const evicted = await trx.deleteFrom("messaging_bridge_logins")
          .where("owner_id", "=", record.ownerId)
          .where(eb => eb(eb.refTuple("network", "process_id"), "in",
            eb.selectFrom("messaging_bridge_logins")
              .select(["network", "process_id"])
              .where("owner_id", "=", record.ownerId)
              .orderBy("expires_at", "desc")
              .orderBy("process_id", "desc")
              .offset(LOGIN_PROCESS_CAP_PER_OWNER)
              .limit(SWEEP_BATCH)
              .$asTuple("network", "process_id")))
          .returning(["network", "process_id", "matrix_user_id"])
          .execute();
        return abandoned(evicted);
      });
    },

    async advance(processId, record, revision, at) {
      const sealed = cipher.seal(record.pending, record.network, processId, record.ownerId);
      const row = await db.updateTable("messaging_bridge_logins")
        .set({
          pending_step: sealed,
          expires_at: new Date(at + LOGIN_PROCESS_TTL_MS),
          revision: sql<number>`revision + 1`,
        })
        .where("network", "=", record.network)
        .where("process_id", "=", processId)
        .where("owner_id", "=", record.ownerId)
        .where("revision", "=", revision)
        .returning("revision")
        .executeTakeFirst();
      return row !== undefined;
    },

    async get(processId, ownerId, network, at) {
      const row = await db.selectFrom("messaging_bridge_logins")
        .select(["matrix_user_id", "pending_step", "expires_at", "revision"])
        .where("network", "=", network)
        .where("process_id", "=", processId)
        .where("owner_id", "=", ownerId)
        .where("state", "=", "pending")
        .executeTakeFirst();
      if (!row) return {};
      const expired = new Date(row.expires_at).getTime() <= at;
      const pending = expired ? null : cipher.open(row.pending_step, network, processId, ownerId);
      if (pending) return { record: { ownerId, network, userId: row.matrix_user_id, pending, revision: Number(row.revision) } };
      // Expired or unreadable: claim it so exactly one instance cancels it at the bridge. The
      // delete only applies to the version read, so a row another request refreshed meanwhile stays.
      const claimed = await db.deleteFrom("messaging_bridge_logins")
        .where("network", "=", network)
        .where("process_id", "=", processId)
        .where("owner_id", "=", ownerId)
        .where("revision", "=", Number(row.revision))
        .returning(["network", "process_id", "matrix_user_id"])
        .execute();
      const [gone] = abandoned(claimed);
      return gone ? { abandoned: gone } : {};
    },

    async cancel(processId, ownerId, network, at) {
      return db.transaction().execute(async (trx) => {
        await lockOwner(trx, ownerId);
        const rows = await trx.updateTable("messaging_bridge_logins")
          .set({
            state: "cancelling",
            revision: sql<number>`revision + 1`,
            expires_at: sql<Date>`CASE WHEN state = 'cancelling' THEN expires_at ELSE ${new Date(at + LOGIN_MARKER_TTL_MS)} END`,
          })
          .where("network", "=", network)
          .where("process_id", "=", processId)
          .where("owner_id", "=", ownerId)
          .where("state", "!=", "cancelled")
          .returning(["network", "process_id", "matrix_user_id"])
          .execute();
        return abandoned(rows)[0];
      });
    },

    async settle(processId, ownerId, network, at, fence, evidence) {
      return db.transaction().execute(async (trx): Promise<SettledLogin> => {
        await lockOwner(trx, ownerId);
        const rows = await trx.selectFrom("messaging_bridge_logins")
          .select(["process_id", "state", "revision", "prior_refs", "login_ref"])
          .where("owner_id", "=", ownerId)
          .where("network", "=", network)
          .execute();
        const own = rows.find(row => row.process_id === processId);
        const cancelled = own?.state === "cancelling" || own?.state === "cancelled";
        if (!own || (!cancelled && (fence === "cancel" || own.state !== "pending" || Number(own.revision) !== fence))) return { outcome: "stale" };
        const others = rows.filter(row => row !== own);
        const prior = JSON.parse(own.prior_refs) as string[];
        const claimed = others.flatMap(row => row.login_ref ? [row.login_ref] : []);
        // Never logged out: any login that predates the process. Never credited: one that was already live.
        const excluded = new Set<string>([...prior.map(ref => ref.replace(/^~/, "")), ...claimed]);
        const live = new Set<string>([...prior.filter(ref => !ref.startsWith("~")), ...claimed]);
        let loginId = evidence.loginId;
        if (loginId === undefined && evidence.candidates && own.state !== "cancelled") {
          if (own.login_ref) loginId = evidence.candidates.find(id => refOf(network, id) === own.login_ref);
          else {
            const fresh = evidence.candidates.filter(id => !live.has(refOf(network, id)));
            // A cancelling process holding a login already ended; only its logout is pending.
            const running = others.some(row => row.state === "pending" || (row.state === "cancelling" && !row.login_ref));
            if (fresh.length === 1 && !running) loginId = fresh[0];
          }
        }
        const ref = loginId === undefined ? null : refOf(network, loginId);
        // The newest process to produce or log out a login owns it; older claims on it lapse.
        const claim = async (loginRef: string) => trx.updateTable("messaging_bridge_logins").set({ login_ref: null })
          .where("owner_id", "=", ownerId).where("network", "=", network).where("login_ref", "=", loginRef).where("process_id", "!=", processId).execute();
        const update = trx.updateTable("messaging_bridge_logins")
          .where("network", "=", network)
          .where("process_id", "=", processId)
          .where("revision", "=", Number(own.revision));
        if (!cancelled && ref === null) {
          await trx.deleteFrom("messaging_bridge_logins").where("network", "=", network).where("process_id", "=", processId).where("revision", "=", Number(own.revision)).execute();
          return { outcome: "done" };
        }
        if (!cancelled) {
          await claim(ref!);
          await update.set({ state: "completed", login_ref: ref, revision: sql<number>`revision + 1`, expires_at: new Date(at + LOGIN_MARKER_TTL_MS) }).execute();
          return { outcome: "done", loginId: loginId! };
        }
        const logout = ref !== null && !excluded.has(ref) && !(own.state === "cancelled" && own.login_ref === ref) ? loginId : undefined;
        if (logout === undefined) {
          await update.set({ state: "cancelled", revision: sql<number>`revision + 1` }).execute();
          return { outcome: "cancelled" };
        }
        // Stays `cancelling` with the login attributed until the logout is confirmed; a newly attributed one gets a full retry window.
        await claim(ref!);
        await update.set({
          state: "cancelling", login_ref: ref, revision: sql<number>`revision + 1`,
          ...(own.login_ref === ref ? {} : { expires_at: new Date(at + LOGIN_MARKER_TTL_MS) }),
        }).execute();
        return { outcome: "cancelled", logout };
      });
    },

    async unconfirmedCancels(at) {
      const rows = await db.selectFrom("messaging_bridge_logins")
        .select(["network", "process_id", "matrix_user_id", "owner_id"])
        .where("state", "=", "cancelling")
        .where("expires_at", ">", new Date(at))
        .limit(SWEEP_BATCH)
        .execute();
      return rows.flatMap(row => abandoned([row]).map(login => ({ ...login, ownerId: row.owner_id })));
    },

    async sweep(at) {
      const now = new Date(at);
      // The expiry check is repeated on the deleted row itself, so a row a step refreshed
      // after the subquery read it is rechecked under its row lock and kept.
      const claimed = await db.deleteFrom("messaging_bridge_logins")
        .where("expires_at", "<=", now)
        .where(eb => eb(eb.refTuple("network", "process_id"), "in",
          eb.selectFrom("messaging_bridge_logins")
            .select(["network", "process_id"])
            .where("expires_at", "<=", now)
            .limit(SWEEP_BATCH)
            .$asTuple("network", "process_id")))
        .returning(["network", "process_id", "matrix_user_id", "state", "login_ref"])
        .execute();
      await db.deleteFrom("messaging_bridge_login_starts")
        .where("started_at", "<=", new Date(at - LOGIN_START_WINDOW_MS))
        .execute();
      // Only a process that may still run is cancelled; an expired marker just ends.
      return abandoned(claimed.filter(row => row.state === "pending" || row.state === "cancelling"));
    },
  };
}

/** One unref'd timer for the shared sweep; returns the stop function used on shutdown. */
export function startLoginSweeper(run: () => Promise<void>): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void run().finally(() => {
      running = false;
    });
  }, SWEEP_INTERVAL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}
