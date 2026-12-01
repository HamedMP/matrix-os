import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { FleetRole } from '@matrix-os/contracts/fleet-admin';
import type { PlatformDB } from '../db.js';

/**
 * Spec 2731 (ENG-623): fleet roles and approved app builds. Every function
 * takes the caller's executor so a write can join the caller's transaction.
 */

export interface FleetGrant {
  clerkUserId: string;
  role: FleetRole;
  grantedBy: string;
  grantedAt: Date;
}

export interface FleetAppBuild {
  ownerClerkUserId: string;
  appId: string;
  buildId: string;
  approvedBy: string;
  approvedAt: Date;
}

export type BootstrapOutcome = 'created' | 'exists';

// Serializes "only while none exists" bootstraps across platform instances.
const BOOTSTRAP_OWNER_LOCK = 623_001;
const BOOTSTRAP_BUILD_LOCK = 623_002;

/**
 * Records a completed operator bootstrap as an action plus its audit event,
 * inside the caller's transaction, so the change and its audit commit together.
 */
async function recordOperatorBootstrap(trx: PlatformDB, input: {
  type: 'staff.bootstrap_owner' | 'app.bootstrap_build';
  targetKind: 'grant' | 'app_build';
  targetId: string;
  targetOwner: string;
  params: Record<string, string>;
  now: Date;
}): Promise<void> {
  const actionId = `fa_${randomBytes(18).toString('base64url')}`;
  const params = JSON.stringify(input.params);
  await trx.executor.insertInto('fleet_admin_actions').values({
    action_id: actionId,
    actor_clerk_user_id: 'operator',
    actor_role: 'operator_bootstrap',
    idempotency_key: null,
    type: input.type,
    target_kind: input.targetKind,
    target_id: input.targetId,
    target_owner_clerk_user_id: input.targetOwner,
    app_context: JSON.stringify({ kind: 'operator' }),
    reason_code: 'bootstrap',
    reason: 'Operator bootstrap',
    params,
    params_hash: createHash('sha256').update(params).digest('hex'),
    summary: params,
    amount_minor: null,
    currency: null,
    status: 'succeeded',
    result_code: null,
    external_ref: null,
    expires_at: input.now,
    lease_until: null,
    created_at: input.now,
    updated_at: input.now,
    completed_at: input.now,
    redacted_at: null,
  }).execute();
  await trx.executor.insertInto('fleet_admin_action_events').values({
    action_id: actionId,
    actor_clerk_user_id: 'operator',
    type: input.type,
    target_id: input.targetId,
    target_owner_clerk_user_id: input.targetOwner,
    status: 'succeeded',
    result_code: null,
    external_ref: null,
    at: input.now,
    redacted_at: null,
  }).execute();
}

export async function getActiveFleetGrant(db: PlatformDB, clerkUserId: string): Promise<FleetGrant | null> {
  const row = await db.executor.selectFrom('fleet_admin_grants').selectAll()
    .where('clerk_user_id', '=', clerkUserId)
    .where('revoked_at', 'is', null)
    .executeTakeFirst();
  return row ? { clerkUserId: row.clerk_user_id, role: row.role, grantedBy: row.granted_by, grantedAt: row.granted_at } : null;
}

/**
 * Operator bootstrap: grants `owner` to one user, only while no active owner
 * exists. Concurrent bootstraps serialize on a transaction advisory lock, so
 * at most one succeeds.
 */
export async function bootstrapFleetOwner(
  db: PlatformDB,
  input: { clerkUserId: string; now: Date },
): Promise<BootstrapOutcome> {
  return db.transaction(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(${BOOTSTRAP_OWNER_LOCK})`.execute(trx.executor);
    const owner = await trx.executor.selectFrom('fleet_admin_grants').select('clerk_user_id')
      .where('role', '=', 'owner').where('revoked_at', 'is', null).executeTakeFirst();
    if (owner) return 'exists';
    await trx.executor.insertInto('fleet_admin_grants')
      .values({
        clerk_user_id: input.clerkUserId, role: 'owner', granted_by: 'operator_bootstrap',
        granted_at: input.now, revoked_at: null, revoked_by: null,
      })
      .onConflict((oc) => oc.column('clerk_user_id').doUpdateSet({
        role: 'owner', granted_by: 'operator_bootstrap', granted_at: input.now, revoked_at: null, revoked_by: null,
      }))
      .execute();
    await recordOperatorBootstrap(trx, {
      type: 'staff.bootstrap_owner', targetKind: 'grant', targetId: input.clerkUserId,
      targetOwner: input.clerkUserId, params: { clerkUserId: input.clerkUserId, role: 'owner' }, now: input.now,
    });
    return 'created';
  });
}

export async function getLiveFleetAppBuild(
  db: PlatformDB,
  input: { ownerClerkUserId: string; appId: string },
): Promise<FleetAppBuild | null> {
  const row = await db.executor.selectFrom('fleet_admin_app_builds').selectAll()
    .where('owner_clerk_user_id', '=', input.ownerClerkUserId)
    .where('app_id', '=', input.appId)
    .where('revoked_at', 'is', null)
    .executeTakeFirst();
  return row
    ? { ownerClerkUserId: row.owner_clerk_user_id, appId: row.app_id, buildId: row.build_id, approvedBy: row.approved_by, approvedAt: row.approved_at }
    : null;
}

/** Operator bootstrap of the first approved build, only while no build has ever been approved. */
export async function bootstrapFleetAppBuild(
  db: PlatformDB,
  input: { ownerClerkUserId: string; appId: string; buildId: string; now: Date },
): Promise<BootstrapOutcome> {
  return db.transaction(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(${BOOTSTRAP_BUILD_LOCK})`.execute(trx.executor);
    const any = await trx.executor.selectFrom('fleet_admin_app_builds').select('build_id').executeTakeFirst();
    if (any) return 'exists';
    await trx.executor.insertInto('fleet_admin_app_builds').values({
      owner_clerk_user_id: input.ownerClerkUserId, app_id: input.appId, build_id: input.buildId,
      approved_by: 'operator_bootstrap', approved_at: input.now, revoked_at: null, revoked_by: null,
    }).execute();
    await recordOperatorBootstrap(trx, {
      type: 'app.bootstrap_build', targetKind: 'app_build', targetId: `${input.appId}:${input.buildId}`,
      targetOwner: input.ownerClerkUserId,
      params: { ownerClerkUserId: input.ownerClerkUserId, appId: input.appId, buildId: input.buildId }, now: input.now,
    });
    return 'created';
  });
}

/**
 * `redacted:` plus a domain-separated hash. Account deletion passes its own
 * keyed owner hash when it has one; Clerk ids are random, so the unkeyed
 * fallback does not reveal the customer either.
 */
export function redactedFleetTargetId(clerkUserId: string, ownerHash?: (owner: string) => string): string {
  const digest = ownerHash
    ? ownerHash(clerkUserId)
    : createHash('sha256').update('matrix-fleet-admin-redaction\0').update(clerkUserId).digest('hex');
  return `redacted:${digest.slice(0, 32)}`;
}

/**
 * Account deletion (spec 2731 §6): removes the deleted owner's identity from
 * every fleet admin record. Must run inside the deletion transaction. Money
 * and staff-action rows stay, redacted; PII access-log rows are deleted; any
 * grant or approved build the user held as staff is revoked.
 */
export async function redactFleetAdminOwner(
  trx: PlatformDB,
  input: { clerkUserId: string; ownerHash?: (owner: string) => string; now: Date },
): Promise<void> {
  const owner = input.clerkUserId;
  const redactedId = redactedFleetTargetId(owner, input.ownerHash);
  const redactedJson = JSON.stringify({ redacted: true });
  await trx.executor.updateTable('fleet_admin_actions')
    .set({
      target_owner_clerk_user_id: null,
      target_id: sql<string>`CASE WHEN target_kind IN ('user', 'grant') OR target_owner_clerk_user_id = ${owner} THEN ${redactedId} ELSE target_id END`,
      params: redactedJson,
      summary: redactedJson,
      redacted_at: input.now,
      updated_at: input.now,
    })
    .where('redacted_at', 'is', null)
    .where((eb) => eb.or([
      eb('target_owner_clerk_user_id', '=', owner),
      eb.and([eb('target_kind', 'in', ['user', 'grant']), eb('target_id', '=', owner)]),
    ]))
    .execute();
  await trx.executor.updateTable('fleet_admin_action_events')
    .set({ target_owner_clerk_user_id: null, target_id: redactedId, redacted_at: input.now })
    .where('redacted_at', 'is', null)
    .where((eb) => eb.or([eb('target_owner_clerk_user_id', '=', owner), eb('target_id', '=', owner)]))
    .execute();
  await trx.executor.deleteFrom('fleet_admin_detail_views')
    .where((eb) => eb.or([eb('target_owner_clerk_user_id', '=', owner), eb('actor_clerk_user_id', '=', owner)]))
    .execute();
  await trx.executor.updateTable('fleet_admin_grants')
    .set({ revoked_at: input.now, revoked_by: 'account_deletion' })
    .where('clerk_user_id', '=', owner).where('revoked_at', 'is', null)
    .execute();
  await trx.executor.updateTable('fleet_admin_app_builds')
    .set({ revoked_at: input.now, revoked_by: 'account_deletion' })
    .where('owner_clerk_user_id', '=', owner).where('revoked_at', 'is', null)
    .execute();
}
