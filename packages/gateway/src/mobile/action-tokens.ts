import { randomBytes, timingSafeEqual } from "node:crypto";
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
  /** The registration this token was minted for is still the device's. */
  deviceRegistered: boolean;
}

export type ClaimResult =
  | { kind: "claimed"; row: ActionTokenRow }
  /** The registration the token was minted for is gone (or it never had one). */
  | { kind: "unregistered" }
  | { kind: "unauthorized" }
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

/** The notification table keeps the raw push token; the mobile tables keep its SHA-256. */
const deliveryTokenHash = sql<string>`encode(sha256(convert_to(delivery.token, 'UTF8')), 'hex')`;

/**
 * Only an iOS registration gets or uses action tokens: iOS holds a notification
 * action behind the device unlock, and Expo's Android action builder does not
 * enforce that option. A grant an older Android build left behind changes nothing.
 */
const deliveryTakesActions = sql<boolean>`delivery.platform = 'ios'`;

/** `delivery` is the owner's registration of this device, and one that takes actions. */
function deliveryOf(ownerId: string, deviceTokenHash: string) {
  return sql<boolean>`delivery.owner_id = ${ownerId} AND ${deliveryTokenHash} = ${deviceTokenHash} AND ${deliveryTakesActions}`;
}

const currentActionGrant = sql<boolean>`EXISTS (
  SELECT 1 FROM mobile_device_capabilities AS device_grant
  WHERE device_grant.token_hash = ${deliveryTokenHash}
    AND device_grant.owner_id = delivery.owner_id
    AND device_grant.registration_generation = delivery.registration_generation
    AND 'actions_v1' = ANY(device_grant.capabilities)
)`;

const actionDeliveryBinding = sql<boolean>`delivery.owner_id = mobile_action_tokens.owner_id
    AND ${deliveryTokenHash} = mobile_action_tokens.device_token_hash
    AND delivery.registration_generation = mobile_action_tokens.registration_generation
    AND ${deliveryTakesActions}`;

/** An unbound action or one issued to an earlier delivery generation cannot claim. */
const registrationLive = sql<boolean>`EXISTS (
  SELECT 1 FROM notification_push_tokens AS delivery
  WHERE ${actionDeliveryBinding}
)`;

const grantRegistrationLive = sql<boolean>`EXISTS (
  SELECT 1 FROM notification_push_tokens AS delivery
  WHERE delivery.owner_id = mobile_device_capabilities.owner_id
    AND ${deliveryTokenHash} = mobile_device_capabilities.token_hash
    AND delivery.registration_generation = mobile_device_capabilities.registration_generation
)`;

/**
 * What a used token reports. "applied" belongs to the decision that claimed it;
 * the other decision reads that it was already decided that way.
 */
function settledResult(row: Row, decision: MobileActionDecision): MobileActionResult {
  const claimed = row.claimed_decision as MobileActionDecision | null;
  if (row.outcome === "applied" && claimed) return decision === claimed ? { result: "applied" } : { result: "already_decided", decision: claimed };
  if (row.outcome === "expired") return { result: "expired" };
  if (row.outcome === "changed") return { result: "changed" };
  const won = row.outcome_decision as MobileActionDecision | null;
  return won ? { result: "already_decided", decision: won } : { result: "already_decided" };
}

function toRow(row: Row, deviceRegistered: boolean): ActionTokenRow {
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
    deviceRegistered,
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
      // Nothing is evicted for a device that cannot get a token.
      const registered = await trx.selectFrom("notification_push_tokens as delivery").select("delivery.token")
        .where(deliveryOf(input.ownerId, input.deviceTokenHash)).where(currentActionGrant).executeTakeFirst();
      if (!registered) return false;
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
      // The row is written from the device's registration, in one statement: no registration, no token.
      const inserted = await trx.insertInto("mobile_action_tokens")
        .columns([
          "token_hash", "owner_id", "device_token_hash", "approval_id", "approval_revision", "action_digest",
          "session_generation", "allowed", "expires_at", "created_at", "registration_generation",
        ])
        .expression((eb) => eb.selectFrom("notification_push_tokens as delivery")
          .select([
            eb.val(tokenHash).as("token_hash"),
            eb.val(input.ownerId).as("owner_id"),
            eb.val(input.deviceTokenHash).as("device_token_hash"),
            eb.val(input.approval.approvalId).as("approval_id"),
            eb.val(input.approval.revision).as("approval_revision"),
            eb.val(input.approval.actionDigest).as("action_digest"),
            eb.val(input.approval.sessionGeneration).as("session_generation"),
            eb.val([...input.allowed]).as("allowed"),
            eb.val(new Date(input.expiresAt)).as("expires_at"),
            eb.val(at).as("created_at"),
            "delivery.registration_generation",
          ])
          .where(deliveryOf(input.ownerId, input.deviceTokenHash)).where(currentActionGrant))
        .returning("token_hash")
        .execute();
      return inserted.length === 1;
    });
    return minted ? { token, tokenHash, expiresAt: input.expiresAt } : null;
  }

  return {
    /**
     * Returns null without a current approval-action grant or room for another token.
     */
    mint(input: MintInput): Promise<{ token: string; tokenHash: string; expiresAt: number } | null> {
      const run = mintQueue.then(() => mintNow(input));
      mintQueue = run.catch((error: unknown) => {
        console.warn("[mobile] action token mint failed", error instanceof Error ? error.name : typeof error);
      });
      return run;
    },

    async lookup(tokenHash: string): Promise<ActionTokenRow | null> {
      const row = await db.selectFrom("mobile_action_tokens").selectAll().select(registrationLive.as("device_registered"))
        .where("token_hash", "=", tokenHash).executeTakeFirst();
      return row ? toRow(row, row.device_registered === true) : null;
    },

    /**
     * Step 1: one decision wins per token; the same decision may claim again until
     * consumed. Lock delivery before capabilities, the same order as upsert().
     * Removal, rotation and grant updates then either precede or follow the claim.
     */
    async claim(tokenHash: string, decision: MobileActionDecision, verifiedSecret: Buffer): Promise<ClaimResult> {
      return db.transaction().execute<ClaimResult>(async (trx) => {
        const delivery = await trx.selectFrom("notification_push_tokens as delivery")
          .innerJoin("mobile_action_tokens", (join) => join.on(actionDeliveryBinding))
          .select(["delivery.owner_id", "delivery.registration_generation", "mobile_action_tokens.device_token_hash"])
          .where("mobile_action_tokens.token_hash", "=", tokenHash)
          .forShare("delivery").executeTakeFirst();
        if (!delivery) {
          const token = await trx.selectFrom("mobile_action_tokens").select("token_hash")
            .where("token_hash", "=", tokenHash).executeTakeFirst();
          return { kind: token ? "unregistered" : "not_found" };
        }
        const grant = await trx.selectFrom("mobile_device_capabilities").select(["capabilities", "device_secret"])
          .where("token_hash", "=", delivery.device_token_hash).where("owner_id", "=", delivery.owner_id)
          .where("registration_generation", "=", delivery.registration_generation)
          .forShare().executeTakeFirst();
        if (!grant || !grant.capabilities.includes("actions_v1")
          || grant.device_secret.length !== verifiedSecret.length || !timingSafeEqual(grant.device_secret, verifiedSecret)) {
          return { kind: "unauthorized" };
        }
        const at = new Date(now());
        const claimed = await trx.updateTable("mobile_action_tokens")
          .set({ claimed_decision: decision, claimed_at: at })
          .where("token_hash", "=", tokenHash)
          .where("consumed_at", "is", null)
          .where("expires_at", ">", at)
          .where((eb) => eb.or([eb("claimed_decision", "is", null), eb("claimed_decision", "=", decision)]))
          .where(sql<boolean>`${decision} = ANY(allowed)`)
          .returningAll()
          .executeTakeFirst();
        if (claimed) return { kind: "claimed", row: toRow(claimed, true) };
        const row = await trx.selectFrom("mobile_action_tokens").selectAll()
          .where("token_hash", "=", tokenHash).executeTakeFirst();
        if (!row) return { kind: "not_found" };
        if (row.consumed_at !== null) return { kind: "settled", result: settledResult(row, decision) };
        const current = toRow(row, true);
        if (!current.allowed.includes(decision)) return { kind: "not_allowed" };
        if (current.claimedDecision && current.expiresAt > at.getTime()) return { kind: "in_flight" };
        return { kind: "expired" };
      });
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
     * Deletes a device's unused tokens whose registration is gone. They could
     * never claim again; this frees their room under the owner's cap. One
     * statement: tokens of the device's current registration are kept.
     */
    async revokeUnregisteredDevice(input: { ownerId: string; deviceTokenHash: string }): Promise<number> {
      const deleted = await db.deleteFrom("mobile_action_tokens")
        .where("owner_id", "=", input.ownerId)
        .where("device_token_hash", "=", input.deviceTokenHash)
        .where("consumed_at", "is", null)
        .where(sql<boolean>`NOT ${registrationLive}`)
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
      return db.transaction().execute(async (trx) => {
        const delivery = await trx.selectFrom("notification_push_tokens as delivery").select("registration_generation")
          .where("owner_id", "=", input.ownerId).where(deliveryTokenHash, "=", input.tokenHash)
          .forShare().executeTakeFirst();
        if (!delivery) return "unknown_token";
        const grant = {
          owner_id: input.ownerId,
          capabilities: [...new Set(input.capabilities)],
          device_secret: input.deviceSecret,
          app_build: input.appBuild,
          updated_at: new Date(now()),
          registration_generation: delivery.registration_generation,
        };
        await trx.insertInto("mobile_device_capabilities").values({ ...grant, token_hash: input.tokenHash })
          .onConflict((oc) => oc.column("token_hash").doUpdateSet(grant)).execute();
        return "saved";
      });
    },

    async get(tokenHash: string): Promise<DeviceRecord | null> {
      const row = await db.selectFrom("mobile_device_capabilities").selectAll()
        .where("token_hash", "=", tokenHash).where(grantRegistrationLive).executeTakeFirst();
      if (!row) return null;
      return { ownerId: row.owner_id, capabilities: row.capabilities as MobileCapability[], deviceSecret: Buffer.from(row.device_secret) };
    },

    /** Removes a bounded batch of grants that no longer have a live registration. */
    async sweepOrphans(): Promise<number> {
      return db.transaction().execute(async (trx) => {
        const orphan = sql<boolean>`NOT ${grantRegistrationLive}`;
        const candidates = await trx.selectFrom("mobile_device_capabilities").select("token_hash").where(orphan)
          .limit(512).forUpdate().skipLocked().execute();
        if (candidates.length === 0) return 0;
        // Check the registration again in a fresh statement while holding the grant locks.
        const deleted = await trx.deleteFrom("mobile_device_capabilities")
          .where("token_hash", "in", candidates.map((row) => row.token_hash)).where(orphan)
          .returning("token_hash").execute();
        return deleted.length;
      });
    },
  };
}

export type DeviceStore = ReturnType<typeof createDeviceStore>;
