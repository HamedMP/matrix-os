import { createHmac, randomUUID } from 'node:crypto';
import { sql, type Selectable } from 'kysely';
import { z } from 'zod/v4';
import type { HostdCapacityResponse } from '@matrix-os/contracts';
import { isPreviewPairBundle } from '@matrix-os/contracts/preview-pair';
import {
  compareManagedHostVersions, HostBundleDigestSchema, HostBundleVersionSchema, ManagedHostUpdateStateSchema,
  PINNED_HOST_UPDATE_WINDOW_MS, type PinnedHostUpdateSchema, type VerifyHostRollbackSchema,
} from '@matrix-os/contracts/pinned-host-update';
import { CustomerVpsError, logCustomerVpsError } from '../customer-vps-errors.js';
import type { DeployResult, DeployTarget } from '../customer-vps-types.js';
import { mapUserMachine } from '../database/user-machine-records.js';
import { getHostBundleRelease, getHostBundleReleaseByChannel, type PlatformDB, type UserMachinesTable } from '../db.js';
import { timingSafeTokenEquals } from '../platform-token.js';
import { readBoundedHostJson } from '../speech/host-readiness.js';
import { mapBounded } from './metal-build-helpers.js';
import { METAL_POOL_FREE_MIN_BYTES, METAL_POOL_MAX_DATA_PERCENT, METAL_POOL_MAX_METADATA_PERCENT } from './metal-provisioner.js';
import type { SubstrateRegistry } from './registry.js';
import { runtimeHostChannel, type RuntimeHostSend } from './runtime-host-channel.js';

const ELIGIBLE_STATUSES = ['running', 'suspending', 'suspended', 'resuming'] as const;
const RETRY_DELAY_MS = 15 * 60_000;
const APPLY_CHECK_MS = 2 * 60_000;
const APPLY_SETTLEMENT_LIMIT_MS = 120 * 60_000;
const UPDATE_BATCH_SIZE = 3;
const UpdateInfoSchema = z.object({
  managedUpdate: ManagedHostUpdateStateSchema,
  runningVersion: z.string().min(1).max(128),
  updateChannel: z.enum(['stable', 'canary', 'beta', 'dev']).optional(),
  release: z.object({
    version: z.string().min(1).max(128),
    sha256: HostBundleDigestSchema.optional(),
    bundleSha256: HostBundleDigestSchema.optional(),
  }),
  build: z.object({ sha: z.string().min(1).max(64) }),
});

async function deployableRelease(db: PlatformDB, target: Omit<DeployTarget, 'handle'>) {
  const release = target.version
    ? await getHostBundleRelease(db, target.version)
    : target.channel ? await getHostBundleReleaseByChannel(db, target.channel) : undefined;
  if (!release || release.sourcePr !== null || isPreviewPairBundle(release.version)
    || !HostBundleVersionSchema.safeParse(release.version).success
    || !HostBundleDigestSchema.safeParse(release.sha256).success) return null;
  return release;
}

export async function queueMetalCustomerUpdates(
  db: PlatformDB,
  target: DeployTarget | undefined,
  now: Date,
): Promise<{ count: number; results: DeployResult['results'] }> {
  await db.ready;
  if (target?.allowRollback && (!target.handle || !target.version || target.channel)) {
    throw new CustomerVpsError(400, 'invalid_state', 'Rollback requires a handle and an exact version');
  }
  const eligible = db.executor.selectFrom('user_machines')
    .select('machine_id')
    .where('substrate', '=', 'metal')
    .where('provisioning_class', '=', 'customer')
    .where('deleted_at', 'is', null)
    .where('status', 'in', ELIGIBLE_STATUSES);
  const scope = target?.handle ? eligible.where('handle', '=', target.handle) : eligible;
  if (!await scope.limit(1).executeTakeFirst()) return { count: 0, results: [] };

  const release = target?.version || target?.channel ? await deployableRelease(db, target) : null;
  if ((target?.version || target?.channel) && !release) {
    throw new CustomerVpsError(409, 'invalid_state', 'Update unavailable');
  }
  const allowRollback = target?.allowRollback === true;
  const intent = release ? (target?.channel ? `channel:${target.channel}:${release.version}`
    : `version:${release.version}:${allowRollback}`) : 'subscription';
  const requestId = randomUUID();
  const update = db.executor.updateTable('user_machines')
    .set((eb) => {
      const sameRequest = eb.and([
        eb('metal_update_intent', '=', intent),
        eb('metal_update_generation', '=', eb.ref('generation')),
      ]);
      return {
        metal_update_intent: intent,
        metal_update_allow_rollback: allowRollback,
        metal_update_version: eb.case().when(sameRequest).then(eb.ref('metal_update_version')).else(release?.version ?? null).end(),
        metal_update_sha256: eb.case().when(sameRequest).then(eb.ref('metal_update_sha256')).else(release?.sha256 ?? null).end(),
        metal_update_generation: eb.ref('generation'),
        metal_update_request_id: eb.case().when(sameRequest).then(eb.ref('metal_update_request_id')).else(requestId).end(),
        metal_update_retry_at: eb.case().when(sameRequest).then(eb.ref('metal_update_retry_at')).else(now).end(),
        metal_update_failure: eb.case().when(sameRequest).then(eb.ref('metal_update_failure')).else(null).end(),
      };
    })
    .where('machine_id', 'in', scope)
    .where('substrate', '=', 'metal')
    .where('provisioning_class', '=', 'customer')
    .where('deleted_at', 'is', null)
    .where('status', 'in', ELIGIBLE_STATUSES);
  if (!target?.handle) {
    const saved = await db.executor
      .with('queued_metal', () => update.returning('machine_id'))
      .selectFrom('queued_metal')
      .select(sql<string>`count(*)`.as('count'))
      .executeTakeFirstOrThrow();
    return { count: Number(saved.count), results: [] };
  }
  const rows = await update.returning(['machine_id', 'handle']).execute();
  return {
    count: rows.length,
    results: rows.map((row) => ({ machineId: row.machine_id, handle: row.handle, status: 'queued' })),
  };
}

type Machine = Selectable<UserMachinesTable>;
type ApplyIdentity = Pick<Machine, 'machine_id' | 'generation' | 'metal_vm_id' | 'metal_update_request_id'>;
type UpdateInfo = z.infer<typeof UpdateInfoSchema>;
type UpdateWorker = {
  db: PlatformDB;
  platformSecret: string;
  substrates: Pick<SubstrateRegistry, 'resolveUpstream'>;
  readCapacity(hostId: string): Promise<HostdCapacityResponse | null>;
  poolMaxDataPercent?: number;
  poolMaxMetadataPercent?: number;
  now?: Date;
};

function signRollback(secret: string, vm: ApplyIdentity, pin: z.infer<typeof PinnedHostUpdateSchema>, attemptId: string): string {
  const { version, expectedSha256, allowRollback, expiresAt } = pin;
  return createHmac('sha256', secret).update(JSON.stringify([
    'matrix-metal-rollback-v2', vm.machine_id, vm.generation, vm.metal_vm_id, vm.metal_update_request_id,
    attemptId, version, expectedSha256, allowRollback, expiresAt,
  ])).digest('hex');
}

export async function verifyMetalRollback(
  db: PlatformDB, platformSecret: string, request: z.infer<typeof VerifyHostRollbackSchema>, consume: boolean,
): Promise<boolean> {
  const remaining = request.expiresAt - Date.now();
  if (remaining <= 0 || remaining > PINNED_HOST_UPDATE_WINDOW_MS) return false;
  const liveClaim = (store: PlatformDB) => store.executor.selectFrom('user_machines')
    .select(['machine_id', 'generation', 'metal_vm_id', 'metal_update_request_id'])
    .where('machine_id', '=', request.machineId).where('handle', '=', request.handle)
    .where('substrate', '=', 'metal').where('provisioning_class', '=', 'customer')
    .where('status', '=', 'running').where('deleted_at', 'is', null)
    .whereRef('metal_update_generation', '=', 'generation')
    .whereRef('metal_update_apply_generation', '=', 'generation')
    .whereRef('metal_update_apply_request_id', '=', 'metal_update_request_id')
    .where('metal_update_rollback_attempt_id', '=', request.rollbackAttemptId)
    .where('metal_update_allow_rollback', '=', true)
    .where('metal_update_version', '=', request.version)
    .where('metal_update_sha256', '=', request.expectedSha256);
  const matches = (claim: ApplyIdentity | undefined) => claim !== undefined && request.expiresAt > Date.now()
    && timingSafeTokenEquals(request.rollbackProof, signRollback(platformSecret, claim, request, request.rollbackAttemptId));
  if (!consume) return matches(await liveClaim(db).executeTakeFirst());
  return db.transaction(async (trx) => {
    const claim = await liveClaim(trx).forUpdate().executeTakeFirst();
    if (!matches(claim)) return false;
    const consumed = await trx.executor.updateTable('user_machines').where('machine_id', '=', request.machineId)
      .where('metal_update_rollback_attempt_id', '=', request.rollbackAttemptId)
      .set({ metal_update_rollback_attempt_id: null }).returning('machine_id').executeTakeFirst();
    return consumed !== undefined;
  });
}

const clearedRequest = {
  metal_update_intent: null, metal_update_allow_rollback: false,
  metal_update_version: null, metal_update_sha256: null, metal_update_request_id: null,
  metal_update_generation: null, metal_update_retry_at: null, metal_update_failure: null,
};

function machineUpdate(db: PlatformDB, row: Machine) {
  return db.executor.updateTable('user_machines')
    .where('machine_id', '=', row.machine_id)
    .where('generation', '=', row.generation)
    .where('status', '=', 'running')
    .where('deleted_at', 'is', null);
}

function pendingRequest(db: PlatformDB, row: Machine) {
  return machineUpdate(db, row)
    .where('metal_update_request_id', '=', row.metal_update_request_id)
    .whereRef('metal_update_generation', '=', 'generation');
}

async function readGuest(send: RuntimeHostSend): Promise<UpdateInfo | null> {
  const info = await send({ method: 'GET', path: '/api/system/info', timeoutMs: 5_000 });
  if (info.asleep) return null;
  const parsed = UpdateInfoSchema.safeParse(await readBoundedHostJson(info.response));
  return parsed.success ? parsed.data : null;
}

function isInstalled(info: UpdateInfo, version: string, sha256: string, commit: string): boolean {
  const digest = info.release.bundleSha256 ?? info.release.sha256;
  return info.release.version === version && digest === sha256
    && (info.release.sha256 === undefined || info.release.sha256 === sha256)
    && info.runningVersion === version && info.build.sha === commit;
}

const clearedApply = {
  metal_update_apply_generation: null, metal_update_apply_request_id: null, metal_update_apply_check_at: null,
  metal_update_apply_deadline_at: null, metal_update_rollback_attempt_id: null,
};

async function hostHasUpdateHeadroom(input: UpdateWorker, hostId: string, size: number): Promise<boolean> {
  const capacity = await input.readCapacity(hostId);
  return Boolean(capacity?.thinPool && capacity.poolFreeBytes > METAL_POOL_FREE_MIN_BYTES + 8 * size
    && capacity.thinPool.dataPercent < (input.poolMaxDataPercent ?? METAL_POOL_MAX_DATA_PERCENT)
    && capacity.thinPool.metadataPercent < (input.poolMaxMetadataPercent ?? METAL_POOL_MAX_METADATA_PERCENT));
}

async function reserveApply(input: UpdateWorker, row: Machine, hostId: string, now: Date, rollbackAttemptId: string | null): Promise<boolean> {
  // Serialize host admission across worker processes. Each host admits one outstanding apply.
  return input.db.transaction(async (trx) => {
    const host = await trx.executor.selectFrom('metal_hosts').select('id').where('id', '=', hostId).forUpdate()
      .executeTakeFirst();
    if (!host) return false;
    const occupied = await trx.executor.selectFrom('user_machines').select('machine_id')
      .where('metal_host_id', '=', hostId)
      .where('status', '=', 'running').where('deleted_at', 'is', null)
      .whereRef('metal_update_apply_generation', '=', 'generation').limit(1).executeTakeFirst();
    if (occupied) return false;
    const claimed = await pendingRequest(trx, row).where('metal_host_id', '=', hostId)
      .where((eb) => eb.or([eb('metal_suspend_lease_until', 'is', null), eb('metal_suspend_lease_until', '<=', now)]))
      .set({
        metal_update_apply_generation: row.generation, metal_update_apply_request_id: row.metal_update_request_id,
        metal_update_apply_check_at: new Date(now.getTime() + APPLY_CHECK_MS),
        metal_update_apply_deadline_at: new Date(now.getTime() + APPLY_SETTLEMENT_LIMIT_MS),
        metal_update_rollback_attempt_id: rollbackAttemptId,
      })
      .returning('machine_id').executeTakeFirst();
    return claimed !== undefined;
  });
}

async function reconcileApply(input: UpdateWorker, row: Machine, now: Date): Promise<void> {
  // A bounded poll lease lets another worker recover a failed probe. The host
  // reservation belongs to this generation until the guest settles or the
  // gateway remains unreachable at the persisted deadline.
  const nextCheck = new Date(now.getTime() + APPLY_CHECK_MS);
  const active = machineUpdate(input.db, row).whereRef('metal_update_apply_generation', '=', 'generation');
  const claimed = await active.where('metal_update_apply_check_at', '<=', now)
    .set((eb) => ({
      metal_update_apply_check_at: nextCheck,
      metal_update_apply_deadline_at: eb.fn.coalesce('metal_update_apply_deadline_at', eb.val(new Date(now.getTime() + APPLY_SETTLEMENT_LIMIT_MS))),
    })).returningAll().executeTakeFirst();
  if (!claimed) return;
  let info: UpdateInfo | null = null;
  try {
    const send = runtimeHostChannel(input, mapUserMachine(claimed));
    if (send) info = await readGuest(send);
  } catch (error: unknown) {
    logCustomerVpsError(`metal update settlement probe failed machineId=${row.machine_id}`, error);
  }
  const timedOut = !info && claimed.metal_update_apply_deadline_at !== null && claimed.metal_update_apply_deadline_at <= now;
  if (info?.managedUpdate !== 'idle' && !timedOut) return;

  const release = info && claimed.metal_update_version ? await getHostBundleRelease(input.db, claimed.metal_update_version) : null;
  const complete = info && release && claimed.metal_update_sha256
    && isInstalled(info, release.version, claimed.metal_update_sha256, release.gitCommit);
  // A newer deploy may have replaced the request while the old apply ran.
  // Clear a completed target only if it is still the desired request.
  await input.db.transaction(async (trx) => {
    const released = await machineUpdate(trx, row).whereRef('metal_update_apply_generation', '=', 'generation')
      .where('metal_update_apply_check_at', '=', nextCheck)
      .set(clearedApply).returning('machine_id').executeTakeFirst();
    if (!released || !claimed.metal_update_request_id) return;
    if (complete) await pendingRequest(trx, claimed).set(clearedRequest).execute();
    else if (claimed.metal_update_request_id === claimed.metal_update_apply_request_id) {
      await pendingRequest(trx, claimed).set({
        metal_update_retry_at: new Date(now.getTime() + RETRY_DELAY_MS),
        metal_update_failure: timedOut ? 'settlement_timeout' : 'apply_failed',
      }).execute();
    }
  });
}

async function dispatchUpdate(input: UpdateWorker, row: Machine, now: Date): Promise<void> {
  const pending = pendingRequest(input.db, row);
  const claimed = await pending.where('metal_update_retry_at', '<=', now)
    .set({ metal_update_retry_at: new Date(now.getTime() + RETRY_DELAY_MS) }).returningAll().executeTakeFirst();
  if (!claimed) return;
  const send = runtimeHostChannel(input, mapUserMachine(claimed));
  if (!send) return;
  const info = await readGuest(send);
  if (info?.managedUpdate !== 'idle') return;

  // Keep the pinned version and SHA even when a subscription changes channels.
  const release = await deployableRelease(input.db, claimed.metal_update_version
    ? { version: claimed.metal_update_version } : { channel: info.updateChannel });
  if (!release || (claimed.metal_update_sha256 && release.sha256 !== claimed.metal_update_sha256)) return;
  const { version, sha256, gitCommit, size } = release;
  if (isInstalled(info, version, sha256, gitCommit)) {
    await pending.set(clearedRequest).execute();
    return;
  }
  const ordering = [info.release.version, info.runningVersion].map((current) => compareManagedHostVersions(version, current));
  if (!claimed.metal_update_allow_rollback && ordering.some((order) => order === undefined || order < 0)) return;

  const pinned = await pending.set({ metal_update_version: version, metal_update_sha256: sha256 })
    .returning('machine_id').executeTakeFirst();
  const hostId = claimed.metal_host_id;
  const rollbackAttemptId = claimed.metal_update_allow_rollback ? randomUUID() : null;
  if (!pinned || !hostId || !await reserveApply(input, claimed, hostId, now, rollbackAttemptId)) return;
  let admitted = false;
  try {
    admitted = await hostHasUpdateHeadroom(input, hostId, size);
  } finally {
    if (!admitted) await machineUpdate(input.db, claimed)
      .where('metal_update_apply_request_id', '=', claimed.metal_update_request_id)
      .where('metal_update_apply_check_at', '=', new Date(now.getTime() + APPLY_CHECK_MS))
      .set(clearedApply).execute();
  }
  if (!admitted) return;
  const pin = { version, expectedSha256: sha256, allowRollback: claimed.metal_update_allow_rollback,
    expiresAt: now.getTime() + PINNED_HOST_UPDATE_WINDOW_MS };
  const rollback = rollbackAttemptId
    ? { rollbackAttemptId, rollbackProof: signRollback(input.platformSecret, claimed, pin, rollbackAttemptId) }
    : undefined;
  const result = await send({
    method: 'POST', path: '/api/system/update/pinned', timeoutMs: 10_000,
    body: JSON.stringify({ ...pin, ...rollback }),
  });
  if (result.asleep) return;
  await result.response.body?.cancel();
  if (!result.response.ok) {
    logCustomerVpsError(`metal update rejected machineId=${row.machine_id}`, new Error(`HTTP ${result.response.status}`));
  }
}

export async function reconcileMetalCustomerUpdates(input: UpdateWorker): Promise<void> {
  const { db } = input;
  const now = input.now ?? new Date();
  await db.ready;
  const running = db.executor.selectFrom('user_machines').selectAll()
    .where('substrate', '=', 'metal')
    .where('provisioning_class', '=', 'customer')
    .where('status', '=', 'running')
    .where('deleted_at', 'is', null);
  const active = await running.whereRef('metal_update_apply_generation', '=', 'generation')
    .where('metal_update_apply_check_at', '<=', now)
    .orderBy('metal_update_apply_check_at').orderBy('machine_id').limit(UPDATE_BATCH_SIZE).execute();
  const process = async (rows: Machine[], work: typeof dispatchUpdate) => mapBounded(rows, UPDATE_BATCH_SIZE, async (row) => {
    try {
      await work(input, row, now);
    } catch (error: unknown) {
      logCustomerVpsError(`metal update failed machineId=${row.machine_id}`, error);
    }
  });
  await process(active, reconcileApply);

  const due = await running.where('metal_update_request_id', 'is not', null)
    .whereRef('metal_update_generation', '=', 'generation')
    .where(sql<boolean>`metal_update_apply_generation IS DISTINCT FROM generation`)
    .where('metal_update_retry_at', '<=', now)
    .orderBy('metal_update_retry_at').orderBy('machine_id').limit(UPDATE_BATCH_SIZE).execute();
  await process(due, dispatchUpdate);
}
