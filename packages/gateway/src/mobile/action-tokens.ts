import { randomBytes } from "node:crypto";
import { sql, type Kysely } from "kysely";

import type { MobileActionDecision, MobileActionResult, MobileCapability } from "@matrix-os/contracts/mobile";

import type { MobileDatabase } from "./schema.js";
import { sha256Hex } from "./device-proof.js";

/** Outstanding action tokens per owner (spec 2794 §9). */
export const MAX_OUTSTANDING_ACTION_TOKENS = 256;
/** Rows are deleted this long after use or expiry. */
export const ACTION_TOKEN_RETENTION_MS = 24 * 60 * 60 * 1000;

export interface ApprovalBinding {
  approvalId: string;
  revision: number;
  actionDigest: string;
  sessionGeneration: string;
}

export interface MintInput {
  ownerId: string;
  deviceTokenHash: string;
  approval: ApprovalBinding;
  allowed: readonly MobileActionDecision[];
  expiresAt: number;
}

export interface ActionTokenRow {
  tokenHash: string;
  ownerId: string;
  deviceTokenHash: string;
  approval: ApprovalBinding;
  allowed: MobileActionDecision[];
  expiresAt: number;
  claimedDecision: MobileActionDecision | null;
  consumed: boolean;
}

export type ClaimResult =
  | { kind: "claimed"; row: ActionTokenRow }
  /** The token was used: what its decision actually did, as seen by this request. */
  | { kind: "settled"; result: MobileActionResult }
  /** The other decision holds the claim and has not applied yet: try again. */
  | { kind: "in_flight" }
  | { kind: "expired" }
  | { kind: "not_found" }
  | { kind: "not_allowed" };

export interface DeviceRecord {
  ownerId: string;
  capabilities: MobileCapability[];
  deviceSecret: Buffer;
}

type Row = MobileDatabase["mobile_action_tokens"];

/**
 * True while the owner has this push token registered for delivery. The
 * notification table keeps the raw token and the mobile tables its SHA-256,
 * so the comparison hashes in the statement that reads the registration.
 */
function deliveryRegistered(ownerId: string, deviceTokenHash: string) {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM notification_push_tokens AS delivery
    WHERE delivery.owner_id = ${ownerId}
      AND encode(sha256(convert_to(delivery.token, 'UTF8')), 'hex') = ${deviceTokenHash}
  )`;
}

/**
 * What a used token reports. "applied" belongs to the decision that claimed it;
 * the other decision reads that it was already decided that way.
 */
function settledResult(row: Row, decision: MobileActionDecision): MobileActionResult {
  const claimed = row.claimed_decision as MobileActionDecision | null;
  if (row.outcome === "applied" && claimed) return decision === claimed ? { result: "applied" } : { result: "already_decided", decision: claimed };
  if (row.outcome === "expired") return { result: "expired" };
  const won = row.outcome_decision as MobileActionDecision | null;
  return won ? { result: "already_decided", decision: won } : { result: "already_decided" };
}

function toRow(row: Row): ActionTokenRow {
  return {
    tokenHash: row.token_hash,
    ownerId: row.owner_id,
    deviceTokenHash: row.device_token_hash,
    approval: {
      approvalId: row.approval_id,
      revision: row.approval_revision,
      actionDigest: row.action_digest,
      sessionGeneration: row.session_generation,
    },
    allowed: row.allowed as MobileActionDecision[],
    expiresAt: new Date(row.expires_at).getTime(),
    claimedDecision: (row.claimed_decision as MobileActionDecision | null) ?? null,
    consumed: row.consumed_at !== null,
  };
}

export interface ActionTokenStoreOptions {
  db: Kysely<MobileDatabase>;
  now?: () => number;
  random?: (size: number) => Buffer;
}

/**
 * Single-use action tokens (spec 2794 §6). The raw token leaves only inside
 * the push; the table keeps its SHA-256. Applying a decision is claim →
 * decide (outside any transaction) → consume, so Approve and Deny racing on
 * one token cannot both win, and a crash between claim and consume can be
 * retried with the same decision only. Verified against
 * specs/2794-mobile/models/MobileActionTokens.tla.
 */
export function createActionTokenStore(options: ActionTokenStoreOptions) {
  const { db } = options;
  const now = options.now ?? Date.now;
  const random = options.random ?? randomBytes;
  // Mints run one at a time in this process (pushes fan out with Promise.all);
  // the advisory lock below covers other processes on the same database.
  let mintQueue: Promise<unknown> = Promise.resolve();

  async function mintNow(input: MintInput): Promise<{ token: string; tokenHash: string; expiresAt: number } | null> {
    const token = random(32).toString("base64url");
    const tokenHash = sha256Hex(token);
    const at = new Date(now());
    const minted = await db.transaction().execute(async (trx) => {
      // One mint per owner at a time, so concurrent pushes cannot both pass the cap.
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`matrix-mobile-mint:${input.ownerId}`}, 0))`.execute(trx);
      // Make room: expired tokens go first, then the oldest unclaimed ones.
      const outstanding = await trx.selectFrom("mobile_action_tokens")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("owner_id", "=", input.ownerId)
        .where("consumed_at", "is", null)
        .executeTakeFirstOrThrow();
      let excess = Number(outstanding.n) - MAX_OUTSTANDING_ACTION_TOKENS + 1;
      if (excess > 0) {
        const expired = await trx.deleteFrom("mobile_action_tokens")
          .where("owner_id", "=", input.ownerId).where("consumed_at", "is", null).where("expires_at", "<=", at)
          .returning("token_hash")
          .execute();
        excess -= expired.length;
      }
      if (excess > 0) {
        const oldest = await trx.selectFrom("mobile_action_tokens").select("token_hash")
          .where("owner_id", "=", input.ownerId).where("consumed_at", "is", null).where("claimed_decision", "is", null)
          .orderBy("created_at", "asc").orderBy("token_hash", "asc").limit(excess).execute();
        if (oldest.length > 0) {
          // A claim can land between the select and this delete (claim() does not take the mint lock):
          // the delete repeats the unclaimed check and only rows it removed count.
          const evicted = await trx.deleteFrom("mobile_action_tokens")
            .where("token_hash", "in", oldest.map((row) => row.token_hash))
            .where("claimed_decision", "is", null)
            .where("consumed_at", "is", null)
            .returning("token_hash")
            .execute();
          excess -= evicted.length;
        }
      }
      if (excess > 0) return false;
      await trx.insertInto("mobile_action_tokens").values({
        token_hash: tokenHash,
        owner_id: input.ownerId,
        device_token_hash: input.deviceTokenHash,
        approval_id: input.approval.approvalId,
        approval_revision: input.approval.revision,
        action_digest: input.approval.actionDigest,
        session_generation: input.approval.sessionGeneration,
        allowed: [...input.allowed],
        expires_at: new Date(input.expiresAt),
        created_at: at,
      }).execute();
      return true;
    });
    return minted ? { token, tokenHash, expiresAt: input.expiresAt } : null;
  }

  return {
    /** Returns null when the owner has no room: every outstanding token is claimed and live. */
    mint(input: MintInput): Promise<{ token: string; tokenHash: string; expiresAt: number } | null> {
      const run = mintQueue.then(() => mintNow(input));
      mintQueue = run.catch((error: unknown) => {
        console.warn("[mobile] action token mint failed", error instanceof Error ? error.name : typeof error);
      });
      return run;
    },

    async lookup(tokenHash: string): Promise<ActionTokenRow | null> {
      const row = await db.selectFrom("mobile_action_tokens").selectAll().where("token_hash", "=", tokenHash).executeTakeFirst();
      return row ? toRow(row) : null;
    },

    /** Step 1: one decision wins per token; the same decision may claim again until consumed. */
    async claim(tokenHash: string, decision: MobileActionDecision): Promise<ClaimResult> {
      const at = new Date(now());
      const claimed = await db.updateTable("mobile_action_tokens")
        .set({ claimed_decision: decision, claimed_at: at })
        .where("token_hash", "=", tokenHash)
        .where("consumed_at", "is", null)
        .where("expires_at", ">", at)
        .where((eb) => eb.or([eb("claimed_decision", "is", null), eb("claimed_decision", "=", decision)]))
        .where(sql<boolean>`${decision} = ANY(allowed)`)
        .returningAll()
        .executeTakeFirst();
      if (claimed) return { kind: "claimed", row: toRow(claimed) };
      const row = await db.selectFrom("mobile_action_tokens").selectAll().where("token_hash", "=", tokenHash).executeTakeFirst();
      if (!row) return { kind: "not_found" };
      if (row.consumed_at !== null) return { kind: "settled", result: settledResult(row, decision) };
      const current = toRow(row);
      if (!current.allowed.includes(decision)) return { kind: "not_allowed" };
      if (current.claimedDecision && current.expiresAt > at.getTime()) return { kind: "in_flight" };
      return { kind: "expired" };
    },

    /** Step 3: marks the token used with what the decision actually did; later requests read it. */
    async consume(tokenHash: string, outcome: MobileActionResult): Promise<boolean> {
      const updated = await db.updateTable("mobile_action_tokens")
        .set({
          consumed_at: new Date(now()),
          outcome: outcome.result,
          outcome_decision: outcome.result === "already_decided" ? outcome.decision ?? null : null,
        })
        .where("token_hash", "=", tokenHash)
        .where("consumed_at", "is", null)
        .returning("token_hash")
        .execute();
      return updated.length === 1;
    },

    /**
     * Deletes the unused tokens of a device whose push token the owner no longer
     * has registered, so registering it again cannot bring them back. One
     * statement: a device that is registered loses nothing.
     */
    async revokeUnregisteredDevice(input: { ownerId: string; deviceTokenHash: string }): Promise<number> {
      const deleted = await db.deleteFrom("mobile_action_tokens")
        .where("owner_id", "=", input.ownerId)
        .where("device_token_hash", "=", input.deviceTokenHash)
        .where("consumed_at", "is", null)
        .where(sql<boolean>`NOT ${deliveryRegistered(input.ownerId, input.deviceTokenHash)}`)
        .returning("token_hash")
        .execute();
      return deleted.length;
    },

    /** Deletes rows 24 h after use or expiry. */
    async sweep(): Promise<number> {
      const cutoff = new Date(now() - ACTION_TOKEN_RETENTION_MS);
      const deleted = await db.deleteFrom("mobile_action_tokens")
        .where((eb) => eb.or([eb("expires_at", "<=", cutoff), eb("consumed_at", "<=", cutoff)]))
        .returning("token_hash")
        .execute();
      return deleted.length;
    },
  };
}

export type ActionTokenStore = ReturnType<typeof createActionTokenStore>;

/** Device capabilities and the device secret, keyed by push-token hash. */
export function createDeviceStore(options: { db: Kysely<MobileDatabase>; now?: () => number }) {
  const { db } = options;
  const now = options.now ?? Date.now;
  return {
    /** Records capabilities only for a push token the owner registered (spec 652 table). */
    async upsert(input: { ownerId: string; tokenHash: string; capabilities: readonly MobileCapability[]; deviceSecret: Buffer; appBuild: string }): Promise<"saved" | "unknown_token"> {
      const tokens = await db.selectFrom("notification_push_tokens").select("token").where("owner_id", "=", input.ownerId).limit(64).execute();
      if (!tokens.some((row) => sha256Hex(row.token) === input.tokenHash)) return "unknown_token";
      await db.insertInto("mobile_device_capabilities").values({
        token_hash: input.tokenHash,
        owner_id: input.ownerId,
        capabilities: [...new Set(input.capabilities)],
        device_secret: input.deviceSecret,
        app_build: input.appBuild,
        updated_at: new Date(now()),
      }).onConflict((oc) => oc.column("token_hash").doUpdateSet({
        owner_id: input.ownerId,
        capabilities: [...new Set(input.capabilities)],
        device_secret: input.deviceSecret,
        app_build: input.appBuild,
        updated_at: new Date(now()),
      })).execute();
      return "saved";
    },

    async get(tokenHash: string): Promise<DeviceRecord | null> {
      const row = await db.selectFrom("mobile_device_capabilities").selectAll().where("token_hash", "=", tokenHash).executeTakeFirst();
      if (!row) return null;
      return { ownerId: row.owner_id, capabilities: row.capabilities as MobileCapability[], deviceSecret: Buffer.from(row.device_secret) };
    },

    /** The capability row outlives its registration until the hourly sweep; this reads the registration itself. */
    async isRegistered(input: { ownerId: string; tokenHash: string }): Promise<boolean> {
      const result = await sql<{ live: boolean }>`SELECT ${deliveryRegistered(input.ownerId, input.tokenHash)} AS live`.execute(db);
      return result.rows[0]?.live === true;
    },

    /** Removes rows whose push token is no longer registered. */
    async sweepOrphans(): Promise<number> {
      const live = new Set((await db.selectFrom("notification_push_tokens").select("token").limit(10_000).execute()).map((row) => sha256Hex(row.token)));
      const rows = await db.selectFrom("mobile_device_capabilities").select("token_hash").limit(10_000).execute();
      const orphans = rows.map((row) => row.token_hash).filter((hash) => !live.has(hash));
      if (orphans.length === 0) return 0;
      const deleted = await db.deleteFrom("mobile_device_capabilities").where("token_hash", "in", orphans).returning("token_hash").execute();
      return deleted.length;
    },
  };
}

export type DeviceStore = ReturnType<typeof createDeviceStore>;
