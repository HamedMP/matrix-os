import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { z } from 'zod/v4';
import { isPreviewPairBundle } from '@matrix-os/contracts/preview-pair';
import { CustomerVpsError, logCustomerVpsError } from '../customer-vps-errors.js';
import type { DeployResult, DeployTarget } from '../customer-vps-types.js';
import { mapUserMachine } from '../database/user-machine-records.js';
import { getHostBundleRelease, getHostBundleReleaseByChannel, type PlatformDB } from '../db.js';
import { readBoundedHostJson } from '../speech/host-readiness.js';
import { mapBounded } from './metal-build-helpers.js';
import type { SubstrateRegistry } from './registry.js';
import { runtimeHostChannel } from './runtime-host-channel.js';

const ELIGIBLE_STATUSES = ['running', 'suspending', 'suspended', 'resuming'] as const;
const RETRY_DELAY_MS = 15 * 60_000;
const UPDATE_BATCH_SIZE = 3;
const UpdateChannelSchema = z.enum(['stable', 'canary', 'beta', 'dev']);
const UpdateInfoSchema = z.object({
  runningVersion: z.string().min(1).max(128),
  updateChannel: UpdateChannelSchema.optional(),
});

async function deployableReleaseVersion(db: PlatformDB, target: Omit<DeployTarget, 'handle'>): Promise<string | null> {
  const release = target.version
    ? await getHostBundleRelease(db, target.version)
    : target.channel ? await getHostBundleReleaseByChannel(db, target.channel) : undefined;
  if (!release || release.sourcePr !== null || isPreviewPairBundle(release.version)
    || !/^[a-f0-9]{64}$/.test(release.sha256) || release.sha256 === '0'.repeat(64)) return null;
  return release.version;
}

export async function queueMetalCustomerUpdates(
  db: PlatformDB,
  target: DeployTarget | undefined,
  now: Date,
): Promise<{ count: number; results: DeployResult['results'] }> {
  await db.ready;
  const eligible = db.executor.selectFrom('user_machines')
    .select('machine_id')
    .where('substrate', '=', 'metal')
    .where('provisioning_class', '=', 'customer')
    .where('deleted_at', 'is', null)
    .where('status', 'in', ELIGIBLE_STATUSES);
  const scope = target?.handle ? eligible.where('handle', '=', target.handle) : eligible;
  if (!await scope.limit(1).executeTakeFirst()) return { count: 0, results: [] };

  let version: string | null = null;
  if (target?.version || target?.channel) {
    version = await deployableReleaseVersion(db, target);
    if (!version) throw new CustomerVpsError(409, 'invalid_state', 'Update unavailable');
  }

  const requestId = randomUUID();
  const update = db.executor.updateTable('user_machines')
    .set((eb) => {
      const sameRequest = eb.and([
        sql<boolean>`metal_update_version IS NOT DISTINCT FROM ${version}::text`,
        eb('metal_update_generation', '=', eb.ref('generation')),
      ]);
      return {
        metal_update_version: version,
        metal_update_generation: eb.ref('generation'),
        metal_update_request_id: eb.case().when(sameRequest).then(eb.ref('metal_update_request_id')).else(requestId).end(),
        metal_update_retry_at: eb.case().when(sameRequest).then(eb.ref('metal_update_retry_at')).else(now).end(),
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

export async function reconcileMetalCustomerUpdates(input: {
  db: PlatformDB;
  platformSecret: string;
  substrates: Pick<SubstrateRegistry, 'resolveUpstream'>;
  now?: Date;
}): Promise<void> {
  const { db } = input;
  const now = input.now ?? new Date();
  await db.ready;
  const due = await db.executor.selectFrom('user_machines')
    .selectAll()
    .where('substrate', '=', 'metal')
    .where('provisioning_class', '=', 'customer')
    .where('status', '=', 'running')
    .where('deleted_at', 'is', null)
    .where('metal_update_request_id', 'is not', null)
    .whereRef('metal_update_generation', '=', 'generation')
    .where('metal_update_retry_at', '<=', now)
    .orderBy('metal_update_retry_at')
    .orderBy('machine_id')
    .limit(UPDATE_BATCH_SIZE)
    .execute();
  await mapBounded(due, UPDATE_BATCH_SIZE, async (row) => {
    const requestId = row.metal_update_request_id;
    if (!requestId) return;
    const pending = db.executor.updateTable('user_machines')
      .where('machine_id', '=', row.machine_id)
      .where('generation', '=', row.generation)
      .where('metal_update_request_id', '=', requestId)
      .where('status', '=', 'running')
      .where('deleted_at', 'is', null);
    try {
      const claimed = await pending.where('metal_update_retry_at', '<=', now)
        .set({ metal_update_retry_at: new Date(now.getTime() + RETRY_DELAY_MS) })
        .returningAll().executeTakeFirst();
      if (!claimed) return;
      const send = runtimeHostChannel(input, mapUserMachine(claimed));
      if (!send) return;
      const info = await send({ method: 'GET', path: '/api/system/info', timeoutMs: 5_000 });
      if (info.asleep) return;
      const parsed = UpdateInfoSchema.safeParse(await readBoundedHostJson(info.response));
      if (!parsed.success) return;
      const { runningVersion, updateChannel } = parsed.data;
      // A deploy without a target respects the subscription stored by each guest.
      const version = claimed.metal_update_version
        ?? (updateChannel ? await deployableReleaseVersion(db, { channel: updateChannel }) : null);
      if (!version) return;
      if (runningVersion === version) {
        await pending.set({
          metal_update_version: null, metal_update_request_id: null,
          metal_update_generation: null, metal_update_retry_at: null,
        }).executeTakeFirst();
        return;
      }
      const latest = await pending.set({ metal_update_version: version }).returning('machine_id').executeTakeFirst();
      if (!latest) return;
      const result = await send({
        method: 'POST', path: '/api/system/update', timeoutMs: 10_000, body: JSON.stringify({ version }),
      });
      if (result.asleep) return;
      await result.response.body?.cancel();
      if (!result.response.ok) {
        logCustomerVpsError(`metal update rejected machineId=${row.machine_id}`, new Error(`HTTP ${result.response.status}`));
      }
    } catch (error: unknown) {
      logCustomerVpsError(`metal update failed machineId=${row.machine_id}`, error);
    }
  });
}
