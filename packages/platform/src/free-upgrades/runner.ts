import { randomUUID } from 'node:crypto';
import { FREE_UPGRADE_PAID_MS, FREE_UPGRADE_READ_ONLY_MS, FREE_UPGRADE_WATCH_MS } from '@matrix-os/contracts/free-upgrade-transfer';
import { sql, type Selectable } from 'kysely';
import { withAccountDeletionOwnerLock, getAccountDeletionAdmission } from '../account-deletion/admission.js';
import { getUserMachine, type PlatformDB, type UserMachineRecord } from '../db.js';
import { compensationForSession, enqueueCheckoutCompensation, retireFreeOwnerCheckoutAttempt } from '../free-tier/free-owner-compensation.js';
import { cleanupExpiredPrebillingCheckout, getPrebillingIntentByCheckoutAttempt } from '../prebilling-provisioning-store.js';
import { enqueueMetalVmDeletion } from '../substrates/metal-vm-deletions.js';
import { cutOverFreeUpgrade } from './cutover.js';
import { reverseFreeUpgrade } from './rollback.js';
import type { createFreeUpgradePreparation } from './preparation.js';
import type { FreeUpgradeState, FreeUpgradesTable } from './schema.js';
import { FREE_UPGRADE_SOURCE_SLOT } from './slots.js';

const RETENTION_MS = 48 * 60 * 60_000;
const LEASE_MS = 5 * 60_000;
const RETRY_MS = 10_000;
const WORKER_INTERVAL_MS = 10_000;
const MAX_TRACKED = 5;
const MAX_PER_METAL_HOST = 2;
const ACTIVE_MOVES = ['target_building', 'warm_synced', 'read_only', 'final_synced',
  'restored', 'verified_target'] as const satisfies readonly FreeUpgradeState[];
const RUNNABLE = ['paid', 'target_building', 'warm_synced', 'read_only', 'final_synced',
  'restored', 'verified_target', 'switched', 'verified', 'aborting', 'reversed'] as const satisfies readonly FreeUpgradeState[];

type Upgrade = Selectable<FreeUpgradesTable>;
type Phase = 'warm' | 'quiesce' | 'final' | 'restore' | 'verify' | 'activate' | 'resume_source' | 'delete_artifacts' | 'export_rollback' | 'thaw_rollback';

export interface UpgradeGuestTransfer {
  canStart?(owner: string, upgradeId: string): Promise<boolean>;
  sweepArtifacts?(): Promise<void>;
  /** Guest operations are idempotent by upgrade ID and phase. The transport must enforce guest identity and bounded I/O. */
  run(phase: Phase, input: { upgradeId: string; source?: UserMachineRecord; target?: UserMachineRecord; signal: AbortSignal }): Promise<boolean>;
  retrieveStripeSubscription(subscriptionId: string): Promise<unknown>;
  ensureSourceAwake(source: UserMachineRecord): Promise<boolean>;
  suspendSource(source: UserMachineRecord): Promise<boolean>;
  prepareRollbackSource?(source: UserMachineRecord, upgradeId: string): Promise<boolean>;
}

async function lease(db: PlatformDB, now: Date, fleetLimit: number, hostLimit: number): Promise<Upgrade[]> {
  const at = now.toISOString();
  const cutoff = new Date(now.getTime() - RETENTION_MS).toISOString();
  return db.transaction(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext('free-upgrades-worker-capacity'))`.execute(trx.executor);
    const leasedCount = await trx.executor.selectFrom('free_upgrades')
      .select(({ fn }) => fn.countAll<number>().as('count')).where('lease_until', '>', at).executeTakeFirstOrThrow();
    const available = fleetLimit - Number(leasedCount.count);
    if (available <= 0) return [];
    const moving = trx.executor.selectFrom('free_upgrades as upgrade')
      .innerJoin('user_machines as source', 'source.machine_id', 'upgrade.source_machine_id')
      .select(({ fn }) => fn.countAll<number>().as('count'))
      .where((eb) => eb.or([
        eb('upgrade.state', 'in', ACTIVE_MOVES),
        eb.and([eb('upgrade.state', '=', 'paid'), eb('upgrade.lease_until', '>', at)]),
      ]));
    let moveSlots = fleetLimit - Number((await moving.executeTakeFirstOrThrow()).count);
    const candidates = await trx.executor.selectFrom('free_upgrades as upgrade')
      .innerJoin('user_machines as source', 'source.machine_id', 'upgrade.source_machine_id')
      .selectAll('upgrade').select('source.metal_host_id')
      .where('upgrade.state', 'in', RUNNABLE)
      .where((eb) => eb.or([eb('upgrade.lease_until', 'is', null), eb('upgrade.lease_until', '<=', at)]))
      .where((eb) => eb.or([eb('upgrade.next_attempt_at', 'is', null), eb('upgrade.next_attempt_at', '<=', at)]))
      .where((eb) => eb.or([eb('upgrade.state', '<>', 'verified'), eb('upgrade.verified_at', '<=', cutoff)]))
      .orderBy(sql`CASE WHEN upgrade.state = 'paid' THEN 1 ELSE 0 END`)
      .orderBy('upgrade.next_attempt_at', 'asc').orderBy('upgrade.created_at', 'asc')
      .limit(Math.min(100, fleetLimit * hostLimit * 2)).forUpdate('upgrade').skipLocked().execute();
    const results: Upgrade[] = [];
    for (const candidate of candidates) {
      if (results.length >= available) break;
      const host = candidate.metal_host_id;
      if (!host) continue;
      const startMove = candidate.state === 'paid' && candidate.paid_at
        && Date.parse(candidate.paid_at) + FREE_UPGRADE_PAID_MS > now.getTime();
      if (startMove) {
        if (moveSlots <= 0) continue;
        const onHost = await moving.where('source.metal_host_id', '=', host).executeTakeFirstOrThrow();
        if (Number(onHost.count) >= hostLimit) continue;
      }
      const leasedOnHost = await trx.executor.selectFrom('free_upgrades as upgrade')
        .innerJoin('user_machines as source', 'source.machine_id', 'upgrade.source_machine_id')
        .select(({ fn }) => fn.countAll<number>().as('count'))
        .where('source.metal_host_id', '=', host).where('upgrade.lease_until', '>', at).executeTakeFirstOrThrow();
      if (Number(leasedOnHost.count) >= hostLimit) continue;
      const updated = await trx.executor.updateTable('free_upgrades').set({
        lease_id: randomUUID(), lease_until: new Date(now.getTime() + LEASE_MS).toISOString(),
      }).where('id', '=', candidate.id).where('generation', '=', candidate.generation)
        .where('state', '=', candidate.state).returningAll().executeTakeFirst();
      if (updated) {
        results.push(updated);
        if (startMove) moveSlots -= 1;
      }
    }
    return results;
  });
}

function claimedUpdate(db: PlatformDB, upgrade: Upgrade) {
  return db.executor.updateTable('free_upgrades').where('id', '=', upgrade.id).where('state', '=', upgrade.state)
    .where('generation', '=', upgrade.generation).where('lease_id', '=', upgrade.lease_id)
    .where('lease_until', '>', new Date().toISOString());
}

async function advance(db: PlatformDB, upgrade: Upgrade, target: FreeUpgradeState, patch: {
  target_machine_id?: string;
  failed_at?: string;
  read_only_at?: string;
  verified_at?: string;
  activated_at?: string;
  rollback_fence_at?: string;
  rollback_exported_at?: string;
  rollback_failed_at?: string;
  next_attempt_at?: string;
} = {}) {
  await claimedUpdate(db, upgrade).set({
    lease_id: null, lease_until: null, generation: upgrade.generation + 1,
    next_attempt_at: new Date().toISOString(), state: target, ...patch,
  }).execute();
}

async function expireUnclaimedHolds(db: PlatformDB, at: string) {
  await sql`
    WITH expired AS (
      SELECT upgrade.id, upgrade.generation FROM free_upgrades upgrade
      JOIN upgrade_holds hold ON hold.upgrade_id = upgrade.id
      WHERE upgrade.state = 'held' AND hold.expires_at <= ${at}
      ORDER BY hold.expires_at LIMIT 100 FOR UPDATE OF upgrade SKIP LOCKED
    ), abandoned AS (
      UPDATE free_upgrades upgrade SET state = 'abandoned', generation = upgrade.generation + 1
      FROM expired WHERE upgrade.id = expired.id
        AND upgrade.state = 'held' AND upgrade.generation = expired.generation
      RETURNING upgrade.id
    )
    DELETE FROM upgrade_holds hold USING abandoned WHERE hold.upgrade_id = abandoned.id
  `.execute(db.executor);
}

export function startFreeUpgradeRunner(options: {
  db: PlatformDB;
  env: NodeJS.ProcessEnv;
  transfer: UpgradeGuestTransfer;
  preparation: ReturnType<typeof createFreeUpgradePreparation>;
  reconcileExpiredCheckouts?: (now: Date) => Promise<void>;
  fleetLimit?: number;
  hostLimit?: number;
}): () => Promise<void> {
  const { db, env, transfer, preparation } = options;
  let active: Promise<void> | undefined;
  let sweeping: Promise<void> | undefined;
  let sweepAfter = 0;
  let checkingCheckout: Promise<void> | undefined;
  let closed = false;
  const lifetime = new AbortController();

  async function execute(upgrade: Upgrade) {
    const now = new Date();
    const at = now.toISOString();
    const { state, id, clerk_user_id: owner } = upgrade;
    const recordedSource = await getUserMachine(db, upgrade.source_machine_id);
    const source = recordedSource && !recordedSource.deletedAt && recordedSource.generation === upgrade.source_generation
      ? recordedSource : undefined;
    const shouldAbort = state !== 'aborting' && state !== 'switched' && state !== 'verified' && state !== 'reversed' && (
      !source || (upgrade.paid_at && now.getTime() >= Date.parse(upgrade.paid_at) + FREE_UPGRADE_PAID_MS)
      || (upgrade.read_only_at && now.getTime() >= Date.parse(upgrade.read_only_at) + FREE_UPGRADE_READ_ONLY_MS)
      || !(await getAccountDeletionAdmission(db, owner, env)).newWorkAllowed
    );
    if (shouldAbort) {
      console.error('[free-upgrade] ALERT move exceeded deadline or owner unavailable', id);
      return advance(db, upgrade, 'aborting', { failed_at: at });
    }
    const attempt = await db.executor.selectFrom('billing_checkout_attempts').select('stripe_session_id')
      .where('id', '=', id).where('clerk_user_id', '=', owner).executeTakeFirst();
    if (!attempt?.stripe_session_id || !upgrade.stripe_payment) throw new Error('upgrade_payment_missing');
    const intent = await getPrebillingIntentByCheckoutAttempt(db, id);
    const targetId = upgrade.target_machine_id ?? intent?.machineId;
    const target = targetId ? await getUserMachine(db, targetId) : undefined;
    const sessionId = attempt.stripe_session_id;
    const payment = upgrade.stripe_payment;
    const signal = () => AbortSignal.any([lifetime.signal, AbortSignal.timeout(30_000)]);
    if (state === 'aborting') {
      // Queue the refund even when the failed move left the source temporarily unreachable.
      await withAccountDeletionOwnerLock(db, owner, async (trx) => {
        if (!await compensationForSession(trx, sessionId)) {
          await enqueueCheckoutCompensation(trx, {
            stripeSessionId: sessionId, checkoutAttemptId: id, stripeSubscriptionId: payment.subscriptionId, at,
          });
        }
        await retireFreeOwnerCheckoutAttempt(trx, sessionId, 'abandoned', at, true);
      }, env);
      if (source && upgrade.read_only_at && !await transfer.run('resume_source', { upgradeId: id, source, target, signal: signal() })) return;
      if (!await transfer.run('delete_artifacts', { upgradeId: id, source: source ?? target, target, signal: signal() })) return;
      await withAccountDeletionOwnerLock(db, owner, async (trx) => {
        const dropped = await claimedUpdate(trx, upgrade).set({
          state: 'abandoned', generation: upgrade.generation + 1, lease_until: null, lease_id: null,
        }).returning('id').executeTakeFirst();
        if (!dropped) return;
        if (intent) {
          await trx.executor.updateTable('prebilling_provisioning_intents').set({ payment_confirmed_at: null })
            .where('id', '=', intent.id).where('state', '<>', 'authorized').execute();
          await cleanupExpiredPrebillingCheckout(trx, { intentId: intent.id, clerkUserId: owner, stripeSessionId: sessionId, now: at });
        }
        await trx.executor.deleteFrom('upgrade_holds').where('upgrade_id', '=', id).execute();
      }, env);
      return;
    }
    if (!source) throw new Error('upgrade_source_changed');
    const run = (phase: Phase) => transfer.run(phase, { upgradeId: id, source, target, signal: signal() });
    if (state === 'paid') return advance(db, upgrade, 'target_building');
    if (state === 'target_building') {
      if (!await transfer.ensureSourceAwake(source)) return;
      if (target?.status === 'failed' && target.attempt >= 3) {
        console.error('[free-upgrade] ALERT target build attempts exhausted', id);
        return advance(db, upgrade, 'aborting', { failed_at: at });
      }
      if (!target || target.status === 'failed') {
        await preparation.preparePaid({
          upgradeId: id, owner, serverType: upgrade.quote.serverType, regionSlug: upgrade.quote.regionSlug,
          sessionId: attempt.stripe_session_id, sessionExpiresAt: upgrade.checkout_expires_at ?? at,
        });
        return;
      }
      if (intent?.state !== 'ready_waiting_for_billing' || target.status !== 'running') return;
      if (await run('warm')) return advance(db, upgrade, 'warm_synced', { target_machine_id: target.machineId });
      return;
    }
    if (!target && state !== 'verified' && state !== 'reversed') throw new Error('upgrade_target_missing');
    switch (state) {
      case 'warm_synced':
        // Persist the quiesce deadline before the first guest-side write fence.
        return advance(db, upgrade, 'read_only', { read_only_at: at });
      case 'read_only':
        if (await run('quiesce') && await run('final')) return advance(db, upgrade, 'final_synced');
        return;
      case 'final_synced':
        if (await run('restore')) return advance(db, upgrade, 'restored');
        return;
      case 'restored':
        if (await run('verify')) return advance(db, upgrade, 'verified_target');
        return;
      case 'verified_target':
        await cutOverFreeUpgrade(db, upgrade, await transfer.retrieveStripeSubscription(upgrade.stripe_payment.subscriptionId), env);
        return;
      case 'switched': {
        if (!upgrade.activated_at) {
          if (await run('activate') && await transfer.suspendSource(source)) {
            return advance(db, upgrade, 'switched', { activated_at: at });
          }
          return;
        }
        const verifyAt = Date.parse(upgrade.switched_at ?? upgrade.activated_at) + FREE_UPGRADE_WATCH_MS;
        if (upgrade.rollback_requested_at && !upgrade.rollback_failed_at) {
          const deadline = Date.parse(upgrade.rollback_fence_at ?? upgrade.rollback_requested_at) + FREE_UPGRADE_READ_ONLY_MS;
          if (now.getTime() >= deadline) {
            console.error('[free-upgrade] ALERT rollback export deadline exceeded', id);
            return advance(db, upgrade, 'switched', { rollback_failed_at: at });
          }
          if (!await transfer.prepareRollbackSource?.(source, id)) return;
          if (!upgrade.rollback_fence_at) return advance(db, upgrade, 'switched', { rollback_fence_at: at });
          if (!upgrade.rollback_exported_at) {
            if (await run('export_rollback')) return advance(db, upgrade, 'switched', { rollback_exported_at: at });
            return;
          }
          await reverseFreeUpgrade(db, upgrade, attempt.stripe_session_id, env);
          return;
        }
        if (upgrade.rollback_failed_at && upgrade.rollback_fence_at && !await run('thaw_rollback')) return;
        if (upgrade.rollback_failed_at && !await transfer.suspendSource(source)) return;
        if (now.getTime() < verifyAt) {
          return advance(db, upgrade, 'switched', { next_attempt_at: new Date(verifyAt).toISOString() });
        }
        if (await run('delete_artifacts')) return advance(db, upgrade, 'verified', { verified_at: new Date().toISOString() });
        return;
      }
      case 'reversed':
        if (await run('resume_source')) return advance(db, upgrade, 'abandoned');
        return;
      case 'verified':
        if (!source.metalHostId || source.runtimeSlot !== FREE_UPGRADE_SOURCE_SLOT || source.status !== 'suspended') return;
        await db.transaction(async (trx) => {
          const done = await claimedUpdate(trx, upgrade).set({
            state: 'source_retired', generation: upgrade.generation + 1, lease_id: null, lease_until: null,
          }).returning('id').executeTakeFirst();
          if (!done) return;
          const retired = await trx.executor.updateTable('user_machines')
            .set({ status: 'deleted', deleted_at: at })
            .where('machine_id', '=', source.machineId).where('runtime_slot', '=', FREE_UPGRADE_SOURCE_SLOT)
            .where('generation', '=', source.generation).where('status', '=', 'suspended')
            .where('deleted_at', 'is', null).returning('machine_id').executeTakeFirst();
          if (!retired) throw new Error('upgrade_source_retirement_conflict');
          await enqueueMetalVmDeletion(trx, {
            metalHostId: source.metalHostId!, machineId: source.machineId, generation: source.generation,
            metalVmId: source.metalVmId, reason: 'upgraded', now,
          });
        });
    }
  }

  async function tick() {
    const now = new Date();
    await expireUnclaimedHolds(db, now.toISOString());
    if (transfer.sweepArtifacts && !sweeping && now.getTime() >= sweepAfter) {
      sweepAfter = now.getTime() + 60_000;
      sweeping = transfer.sweepArtifacts().catch((error: unknown) => {
        console.warn('[free-upgrade] artifact sweep unavailable', error instanceof Error ? error.name : typeof error);
      }).finally(() => { sweeping = undefined; });
    }
    if (options.reconcileExpiredCheckouts && !checkingCheckout) {
      checkingCheckout = options.reconcileExpiredCheckouts(now).catch((error: unknown) => {
        console.warn('[free-upgrade] unpaid Checkout check unavailable', error instanceof Error ? error.name : typeof error);
      }).finally(() => { checkingCheckout = undefined; });
    }
    const jobs = await lease(db, now, options.fleetLimit ?? MAX_TRACKED, options.hostLimit ?? MAX_PER_METAL_HOST);
    const results = await Promise.allSettled(jobs.map(async upgrade => {
      try {
        await execute(upgrade);
      } finally {
        await claimedUpdate(db, upgrade).set({
          lease_id: null, lease_until: null, next_attempt_at: new Date(Date.now() + RETRY_MS).toISOString(),
        }).execute();
      }
    }));
    for (const result of results) {
      if (result.status === 'rejected') console.error('[free-upgrade] runner step failed', result.reason instanceof Error ? result.reason.message : 'unknown');
    }
  }

  function runTick() {
    if (closed || active) return;
    active = tick().catch((error: unknown) => {
      console.error('[free-upgrade] worker unavailable', error instanceof Error ? error.name : typeof error);
    }).finally(() => { active = undefined; });
  }

  const timer = setInterval(runTick, WORKER_INTERVAL_MS);
  timer.unref();
  runTick();
  return async () => {
    closed = true;
    clearInterval(timer);
    lifetime.abort();
    await Promise.all([active, sweeping, checkingCheckout]);
  };
}
