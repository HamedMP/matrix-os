import { Hono, type Context, type Env } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { sql, type ColumnType } from 'kysely';
import { z } from 'zod/v4';
import type { PlatformDB } from '../db.js';
import { timingSafeTokenEquals } from '../platform-token.js';
import { CUSTOMER_VPS_DEFAULT_MAX_PROVISION_ATTEMPTS } from '../customer-vps-config.js';
import type { FreeTierConfig } from './config.js';
import { FREE_RUNTIME_SLOT } from './free-entitlement.js';
import { CLAIMED_HOLD_RESERVE_MS } from '../growth/hold-timing.js';
import { releaseStaffInviteHolds, takeFreeCapacityLock } from '../growth/holds-repository.js';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';

/**
 * Free-tier invites and operator administration (spec 2691, ENG-520; ported
 * from PR #3414). Capacity counts admitted free owners and their metal
 * runtimes instead of container runtimes.
 */

export interface FreeTierInvitesTable {
  clerk_user_id: string;
  invited_by: string;
  created_at: ColumnType<Date, Date | string | undefined, never>;
  consumed_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  growth_invite_id: ColumnType<string | null, string | null | undefined, string>;
}

export interface FreeTierInvite {
  clerkUserId: string;
  invitedBy: string;
  createdAt: Date;
  consumedAt: Date | null;
}

export type AddInviteOutcome = 'created' | 'exists';
export type RemoveInviteOutcome = 'removed' | 'not_found' | 'consumed';
export type RedeemInviteOutcome = 'redeemed' | 'already_redeemed' | 'not_invited';

export interface FreeTierCapacity {
  /** Free owners holding or acquiring a free computer (see countFreeOwners). */
  runtimes: number;
  maxRuntimes: number;
  running: number;
  invitesPending: number;
  inviteRequired: boolean;
}

export const ClerkUserIdParamSchema = z.string().regex(/^user_[A-Za-z0-9]{1,128}$/);
const InvitedBySchema = z.string().regex(/^[A-Za-z0-9._@:-]{1,128}$/);
const AddInviteBodySchema = z.strictObject({ clerkUserId: ClerkUserIdParamSchema, invitedBy: InvitedBySchema });
const EmptyQuerySchema = z.strictObject({});
const OPERATOR_BODY_LIMIT = 4096;
const MIN_OPERATOR_SECRET_LENGTH = 16;

export async function addFreeTierInvite(
  db: PlatformDB,
  input: { clerkUserId: string; invitedBy: string },
): Promise<AddInviteOutcome> {
  const inserted = await db.executor.insertInto('free_tier_invites')
    .values({ clerk_user_id: input.clerkUserId, invited_by: input.invitedBy })
    .onConflict((oc) => oc.column('clerk_user_id').doNothing())
    .returning('clerk_user_id')
    .executeTakeFirst();
  return inserted ? 'created' : 'exists';
}

export async function getFreeTierInvite(db: PlatformDB, clerkUserId: string): Promise<FreeTierInvite | undefined> {
  const row = await db.executor.selectFrom('free_tier_invites').selectAll()
    .where('clerk_user_id', '=', clerkUserId).executeTakeFirst();
  return row
    ? { clerkUserId: row.clerk_user_id, invitedBy: row.invited_by, createdAt: row.created_at, consumedAt: row.consumed_at }
    : undefined;
}

/** Only an unconsumed invite is removed; a consumed one is the record of a runtime that exists. */
type InviteRemovalOptions = { env?: NodeJS.ProcessEnv; releaseHolds?: typeof releaseStaffInviteHolds };

export async function removeFreeTierInvite(db: PlatformDB, clerkUserId: string, options: InviteRemovalOptions = {}): Promise<RemoveInviteOutcome> {
  return withAccountDeletionOwnerLock(db, clerkUserId, async (trx) => {
    await takeFreeCapacityLock(trx);
    const invite = await trx.executor.selectFrom('free_tier_invites').select(['growth_invite_id', 'consumed_at'])
      .where('clerk_user_id', '=', clerkUserId).forUpdate().executeTakeFirst();
    if (!invite) return 'not_found';
    if (invite.consumed_at) return 'consumed';
    if (invite.growth_invite_id === null) await (options.releaseHolds ?? releaseStaffInviteHolds)(trx, clerkUserId, new Date());
    await trx.executor.deleteFrom('free_tier_invites').where('clerk_user_id', '=', clerkUserId)
      .where('consumed_at', 'is', null).returning('clerk_user_id').executeTakeFirstOrThrow();
    return 'removed';
  }, options.env);
}

function inviteEligible() {
  // Grace is for claims that arrived before expiry. An unclaimed hold stops
  // authorizing new admission at its displayed deadline.
  return sql<boolean>`(free_tier_invites.growth_invite_id IS NULL OR EXISTS (
    SELECT 1 FROM growth_waitlist_holds h
    WHERE h.growth_invite_id = free_tier_invites.growth_invite_id
      AND h.clerk_user_id = free_tier_invites.clerk_user_id
      AND h.released_at IS NULL
      AND CASE WHEN h.claimed_at IS NULL THEN h.expires_at > clock_timestamp()
        ELSE h.claimed_at + make_interval(secs => ${CLAIMED_HOLD_RESERVE_MS / 1000}) > clock_timestamp() END
  ))`;
}

export async function hasRedeemableFreeTierInvite(db: PlatformDB, clerkUserId: string): Promise<boolean> {
  const invite = await db.executor.selectFrom('free_tier_invites').select('clerk_user_id')
    .where('clerk_user_id', '=', clerkUserId).where('consumed_at', 'is', null)
    .where(inviteEligible()).executeTakeFirst();
  return Boolean(invite);
}

/**
 * The guarded UPDATE is the redemption: of any number of concurrent callers,
 * exactly one sees a row returned. Run inside the transaction that admits
 * the owner (stores the free entitlement), so a refusal leaves the invite unconsumed.
 */
export async function redeemFreeTierInvite(db: PlatformDB, clerkUserId: string, source: 'any' | 'operator' = 'any'): Promise<RedeemInviteOutcome> {
  const redeemed = await db.executor.updateTable('free_tier_invites')
    .set({ consumed_at: sql<Date>`now()` })
    .where('clerk_user_id', '=', clerkUserId)
    .where('consumed_at', 'is', null)
    .where(source === 'operator' ? sql<boolean>`growth_invite_id IS NULL` : inviteEligible())
    .returning('clerk_user_id')
    .executeTakeFirst();
  if (redeemed) return 'redeemed';
  return (await getFreeTierInvite(db, clerkUserId))?.consumedAt ? 'already_redeemed' : 'not_invited';
}

/**
 * How long an admitted owner with no live computer keeps their place after
 * their last admission or build attempt (ENG-735). Owners moved onto the free
 * plan (the 2026-12-06 Hetzner-to-metal move) may have no computer for days
 * until they come back or the move is completed for them, so their place is
 * held well past one build's registration window. Two weeks of no admission
 * and no build attempt means the admission was abandoned.
 */
export const FREE_ADMISSION_ABANDONED_AFTER_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Free owners holding or still waiting for a free computer: the quantity
 * `maxRuntimes` caps. An owner with a stored free entitlement counts:
 *
 * - while they hold a live (not failed, not deleted) customer metal runtime in
 *   the free slot, however old their admission; otherwise
 * - while their computer is pending: their admission, or their latest build
 *   attempt (even one whose row was since deleted), is inside
 *   `FREE_ADMISSION_ABANDONED_AFTER_MS`, and their build has not failed for
 *   good.
 *
 * Failed for good: the free slot's active row is a failed first build that
 * used every attempt (`maxProvisionAttempts`), which the provisioner refuses
 * to rebuild (`retry_exhausted`). A failed computer that once ran is not: it
 * waits for support and keeps its place while pending. An owner who stopped
 * counting checks the ceiling again before building (the metal claim's
 * admission hook). Previews share metal hosts but are never free runtimes
 * (spec 2712).
 */
export async function countFreeOwners(
  db: PlatformDB,
  now: Date = new Date(),
  maxProvisionAttempts: number = CUSTOMER_VPS_DEFAULT_MAX_PROVISION_ATTEMPTS,
): Promise<number> {
  const row = await countedFreeOwners(db, now, maxProvisionAttempts)
    .select(sql<string>`count(*)`.as('count'))
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

/** Whether this owner counts against the ceiling (see countFreeOwners). */
export async function countsAsFreeOwner(
  db: PlatformDB,
  clerkUserId: string,
  now: Date = new Date(),
  maxProvisionAttempts: number = CUSTOMER_VPS_DEFAULT_MAX_PROVISION_ATTEMPTS,
): Promise<boolean> {
  const row = await countedFreeOwners(db, now, maxProvisionAttempts)
    .select('e.clerk_user_id')
    .where('e.clerk_user_id', '=', clerkUserId)
    .executeTakeFirst();
  return Boolean(row);
}

export function countedFreeOwners(
  db: PlatformDB,
  now: Date,
  maxProvisionAttempts: number = CUSTOMER_VPS_DEFAULT_MAX_PROVISION_ATTEMPTS,
) {
  const since = new Date(now.getTime() - FREE_ADMISSION_ABANDONED_AFTER_MS).toISOString();
  const freeSlotRows = sql`user_machines m WHERE m.clerk_user_id = e.clerk_user_id AND m.substrate = 'metal'
    AND m.provisioning_class = 'customer' AND m.runtime_slot = ${FREE_RUNTIME_SLOT}`;
  return db.executor.selectFrom('billing_entitlements as e')
    .where('e.source', '=', 'free')
    .where(sql<boolean>`(
      EXISTS (SELECT 1 FROM ${freeSlotRows} AND m.deleted_at IS NULL AND m.status <> 'failed')
      OR (
        GREATEST(e.effective_from::timestamptz,
          (SELECT max(m.provisioned_at::timestamptz) FROM ${freeSlotRows})) >= ${since}::timestamptz
        AND NOT EXISTS (SELECT 1 FROM ${freeSlotRows} AND m.deleted_at IS NULL AND m.status = 'failed'
          AND m.attempt >= ${maxProvisionAttempts}
          AND m.last_seen_at IS NULL AND m.recovery_old_server_id IS NULL)
      )
    )`);
}

/** Correlates the capacity admission decision with an owner in an outer query. */
export function freeOwnerAdmissionExists(db: PlatformDB, at: Date, owner: string, maxProvisionAttempts?: number) {
  const admitted = countedFreeOwners(db, at, maxProvisionAttempts)
    .select('e.clerk_user_id').whereRef('e.clerk_user_id', '=', sql.ref(owner));
  return sql<boolean>`EXISTS (${admitted})`;
}

export async function readFreeTierCapacity(
  db: PlatformDB,
  config: FreeTierConfig,
  now: Date = new Date(),
): Promise<FreeTierCapacity> {
  const running = await db.executor.selectFrom('user_machines')
    .innerJoin('billing_entitlements', 'billing_entitlements.clerk_user_id', 'user_machines.clerk_user_id')
    .select(sql<string>`count(*)`.as('running'))
    .where('billing_entitlements.source', '=', 'free')
    .where('user_machines.substrate', '=', 'metal')
    // Previews share metal hosts but are never free runtimes (spec 2712).
    .where('user_machines.provisioning_class', '=', 'customer')
    .where('user_machines.runtime_slot', '=', FREE_RUNTIME_SLOT)
    .where('user_machines.status', '=', 'running')
    .where('user_machines.deleted_at', 'is', null)
    .executeTakeFirstOrThrow();
  const invites = await db.executor.selectFrom('free_tier_invites')
    .select(sql<string>`count(*)`.as('pending'))
    .where('consumed_at', 'is', null)
    .executeTakeFirstOrThrow();
  return {
    runtimes: await countFreeOwners(db, now, config.maxProvisionAttempts),
    maxRuntimes: config.maxRuntimes,
    running: Number(running.running),
    invitesPending: Number(invites.pending),
    inviteRequired: config.inviteRequired,
  };
}

function noStore(c: Context): void {
  c.header('Cache-Control', 'no-store');
}

/** Operator administration, authenticated with the platform operator credential. */
export function createFreeTierOperatorRoutes(options: {
  db: PlatformDB;
  operatorSecret: string;
  config: FreeTierConfig;
  logError?: (message: string, err: unknown) => void;
} & InviteRemovalOptions): Hono {
  const logError = options.logError ?? ((message, err) => {
    console.error(message, err instanceof Error ? err.message : String(err));
  });
  const app = new Hono();

  app.use('*', async (c, next) => {
    noStore(c);
    if (options.operatorSecret.length < MIN_OPERATOR_SECRET_LENGTH) return c.json({ error: 'unavailable' }, 503);
    const authorization = c.req.header('authorization');
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined;
    if (!timingSafeTokenEquals(token, options.operatorSecret)) return c.json({ error: 'unauthorized' }, 401);
    return next();
  });

  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    logError('[free-tier] operator route failed', err);
    noStore(c);
    return c.json({ error: 'internal_error' }, 500);
  });

  app.post('/invites', bodyLimit({ maxSize: OPERATOR_BODY_LIMIT }), async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch (err: unknown) {
      if (!(err instanceof SyntaxError)) throw err;
      return c.json({ error: 'invalid_request' }, 400);
    }
    const parsed = AddInviteBodySchema.safeParse(body);
    if (!parsed.success) return c.json({ error: 'invalid_request' }, 400);
    const outcome = await addFreeTierInvite(options.db, parsed.data);
    const invite = await getFreeTierInvite(options.db, parsed.data.clerkUserId);
    return c.json(
      { invite: { clerkUserId: parsed.data.clerkUserId, consumed: Boolean(invite?.consumedAt) } },
      outcome === 'created' ? 201 : 200,
    );
  });

  app.delete('/invites/:userId', bodyLimit({ maxSize: OPERATOR_BODY_LIMIT }), async (c) => {
    const userId = ClerkUserIdParamSchema.safeParse(c.req.param('userId'));
    if (!userId.success) return c.json({ error: 'invalid_request' }, 400);
    const outcome = await removeFreeTierInvite(options.db, userId.data, options);
    if (outcome === 'removed') return c.body(null, 204);
    return outcome === 'consumed' ? c.json({ error: 'invite_consumed' }, 409) : c.json({ error: 'not_found' }, 404);
  });

  app.get('/capacity', async (c) => {
    if (!EmptyQuerySchema.safeParse(c.req.query()).success) return c.json({ error: 'invalid_request' }, 400);
    return c.json(await readFreeTierCapacity(options.db, options.config), 200);
  });

  return app;
}

/** Mounts operator administration ahead of session routing so the operator credential reaches its own guard. */
export function registerFreeTierOperatorRoutes<E extends Env>(
  app: Hono<E>,
  options: { db: PlatformDB; platformSecret: string; config: FreeTierConfig | undefined } & InviteRemovalOptions,
): void {
  if (!options.config) return;
  app.route('/internal/free-tier', createFreeTierOperatorRoutes({
    db: options.db, operatorSecret: options.platformSecret, config: options.config, env: options.env, releaseHolds: options.releaseHolds,
  }));
}
