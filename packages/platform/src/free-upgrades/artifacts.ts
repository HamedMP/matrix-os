import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod/v4';
import {
  FREE_UPGRADE_CHUNK_BYTES, FREE_UPGRADE_DATA_LIMIT, FREE_UPGRADE_MAX_OBJECTS,
  FREE_UPGRADE_PAID_MS, FREE_UPGRADE_READ_ONLY_MS,
  FreeUpgradeStorageRequest,
} from '@matrix-os/contracts/free-upgrade-transfer';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import type { PlatformDB } from '../db.js';
import { timingSafeTokenEquals } from '../platform-token.js';
import type { R2Client } from '../r2-client.js';

const URL_TTL_SECONDS = 60;
const DELETE_BATCH = 32;
const ORPHAN_MS = 7 * 86400_000;
const MIN_CLEANUP_AGE_MS = (URL_TTL_SECONDS + 5) * 1000;

type Storage = Pick<R2Client, 'getPresignedGetUrl' | 'getPresignedPutUrl' | 'headObject' | 'deleteObject'>;
type Role = 'source' | 'target' | 'rollback';
const machineSchema = z.string().min(1).max(128);

function pathFor(id: string, name: string) {
  return `matrixos-free-upgrades/${id}/${name}`;
}

export function freeUpgradeStorageToken(secret: string, id: string, machineId: string, role: Role) {
  return createHmac('sha256', secret).update(JSON.stringify(['free-upgrade-storage-v1', id, machineId, role])).digest('hex');
}

export async function getFreeUpgradeDataKey(db: PlatformDB, id: string, secret: string): Promise<string> {
  const wrappingKey = createHmac('sha256', secret).update('free-upgrade-wrap-v1').digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', wrappingKey, iv);
  cipher.setAAD(Buffer.from(id));
  const sealed = Buffer.concat([iv, cipher.update(randomBytes(32)), cipher.final(), cipher.getAuthTag()]);
  const row = await db.transaction(async (trx) => {
    const job = await trx.executor.selectFrom('free_upgrades').select('id').where('id', '=', id)
      .where('state', 'in', ['paid', 'target_building', 'warm_synced', 'read_only', 'final_synced', 'restored', 'verified_target', 'switched'])
      .forUpdate().executeTakeFirst();
    if (!job) throw new Error('upgrade_key_unavailable');
    await trx.executor.insertInto('free_upgrade_transfer_keys').values({
      upgrade_id: id, wrapped_key: sealed.toString('base64url'),
    }).onConflict((conflict) => conflict.column('upgrade_id').doNothing()).execute();
    return trx.executor.selectFrom('free_upgrade_transfer_keys').select('wrapped_key')
      .where('upgrade_id', '=', id).executeTakeFirstOrThrow();
  });
  const bytes = Buffer.from(row.wrapped_key, 'base64url');
  if (bytes.length !== 60) throw new Error('invalid_upgrade_key');
  const decipher = createDecipheriv('aes-256-gcm', wrappingKey, bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(44));
  decipher.setAAD(Buffer.from(id));
  return Buffer.concat([decipher.update(bytes.subarray(12, 44)), decipher.final()]).toString('base64url');
}

export function createFreeUpgradeArtifactRoutes(options: {
  db: PlatformDB;
  storage: Storage;
  secret: string;
  env: NodeJS.ProcessEnv;
}) {
  const { db, storage, secret, env } = options;
  const app = new Hono();
  app.post('/:id', bodyLimit({ maxSize: 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    const id = z.uuid().safeParse(c.req.param('id'));
    const machine = machineSchema.safeParse(c.req.header('x-matrix-machine-id'));
    const auth = c.req.header('authorization')?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
    if (!id.success || !machine.success || !auth) return c.json({ code: 'unavailable' }, 401);
    const isSource = timingSafeTokenEquals(auth, freeUpgradeStorageToken(secret, id.data, machine.data, 'source'));
    const isTarget = timingSafeTokenEquals(auth, freeUpgradeStorageToken(secret, id.data, machine.data, 'target'));
    const isRollback = timingSafeTokenEquals(auth, freeUpgradeStorageToken(secret, id.data, machine.data, 'rollback'));
    if (!isSource && !isTarget && !isRollback) return c.json({ code: 'unavailable' }, 401);
    try {
      const body = FreeUpgradeStorageRequest.safeParse(await c.req.json());
      if (!body.success) return c.json({ code: 'unavailable' }, 400);
      const request = body.data;
      if (request.action === 'thaw') {
        if (!isSource && !isRollback) return c.json({ code: 'unavailable' }, 403);
        const decision = await db.transaction(async (trx) => {
          const current = await trx.executor.selectFrom('free_upgrades')
            .select(['state', 'paid_at', 'read_only_at', 'rollback_fence_at', 'rollback_failed_at', 'rollback_exported_at'])
            .where('id', '=', id.data).where(isRollback ? 'target_machine_id' : 'source_machine_id', '=', machine.data).forUpdate().executeTakeFirst();
          if (!current) return null;
          const now = Date.now();
          if (isRollback) {
            if (current.state !== 'switched' || !current.rollback_fence_at) return false;
            if (current.rollback_failed_at) return true;
            if (Date.parse(current.rollback_fence_at) + FREE_UPGRADE_READ_ONLY_MS > now) return false;
            await trx.executor.updateTable('free_upgrades').set({ rollback_failed_at: new Date(now).toISOString() })
              .where('id', '=', id.data).where('state', '=', 'switched').execute();
            return true;
          }
          if (current.state === 'reversed') return true;
          const cutover = ['switched', 'verified', 'source_retired'].includes(current.state);
          const overdue = (current.paid_at && Date.parse(current.paid_at) + FREE_UPGRADE_PAID_MS <= now)
            || (current.read_only_at && Date.parse(current.read_only_at) + FREE_UPGRADE_READ_ONLY_MS <= now);
          return !cutover && (Boolean(overdue) || current.state === 'aborting' || current.state === 'abandoned');
        });
        return decision === null ? c.json({ code: 'unavailable' }, 404) : c.json({ thaw: decision });
      }
      if ((request.action === 'write') !== (isSource || isRollback)) return c.json({ code: 'unavailable' }, 403);
      const ownership = await db.executor.selectFrom('free_upgrades').select('clerk_user_id')
        .where('id', '=', id.data).executeTakeFirst();
      if (!ownership) return c.json({ code: 'unavailable' }, 404);
      const allowed = await withAccountDeletionOwnerLock(db, ownership.clerk_user_id, async (trx, admission) => {
        if (!admission.newWorkAllowed) return false;
        const upgrade = await trx.executor.selectFrom('free_upgrades').selectAll()
          .where('id', '=', id.data).where('clerk_user_id', '=', ownership.clerk_user_id)
          .where('paid_at', 'is not', null).executeTakeFirst();
        if (!upgrade) return false;
        const rollback = isRollback && upgrade.state === 'switched' && upgrade.target_machine_id === machine.data
          && upgrade.rollback_fence_at && !upgrade.rollback_failed_at && !upgrade.rollback_exported_at
          && Date.parse(upgrade.rollback_fence_at) + FREE_UPGRADE_READ_ONLY_MS > Date.now();
        const phase = rollback ? 'rollback' : upgrade.state === 'target_building' || upgrade.state === 'paid' ? 'warm'
          : ['read_only', 'final_synced', 'restored', 'verified_target'].includes(upgrade.state) ? 'final' : null;
        if (!phase) return false;
        if (request.object === 'final' || request.object === 'warm' || request.object === 'rollback') {
          if (request.object !== phase) return false;
        } else if (request.action === 'write' && request.size > FREE_UPGRADE_CHUNK_BYTES) return false;

        if (request.action === 'read') {
          const intent = await trx.executor.selectFrom('prebilling_provisioning_intents').select('machine_id')
            .where('id', '=', id.data).where('clerk_user_id', '=', ownership.clerk_user_id).executeTakeFirst();
          if (intent?.machine_id !== machine.data) return false;
          const receipt = await trx.executor.selectFrom('free_upgrade_transfer_objects').select('name')
            .where('upgrade_id', '=', id.data).where('name', '=', request.object).executeTakeFirst();
          return Boolean(receipt);
        }

        if (!rollback && (!isSource || machine.data !== upgrade.source_machine_id
          || !['paid', 'target_building', 'read_only'].includes(upgrade.state))) return false;
        const previous = await trx.executor.selectFrom('free_upgrade_transfer_objects').select('size')
          .where('upgrade_id', '=', id.data).where('name', '=', request.object).executeTakeFirst();
        if (previous) return Number(previous.size) === request.size;
        const quota = await trx.executor.updateTable('free_upgrade_transfer_keys')
          .set((eb) => ({ bytes_issued: eb('bytes_issued', '+', request.size),
            objects_issued: eb('objects_issued', '+', 1) }))
          .where('upgrade_id', '=', id.data).where('objects_issued', '<', (rollback ? 2 : 1) * FREE_UPGRADE_MAX_OBJECTS)
          .where('bytes_issued', '<=', (rollback ? 4 : 2) * FREE_UPGRADE_DATA_LIMIT - request.size)
          .returning('upgrade_id').executeTakeFirst();
        if (!quota) return false;
        await trx.executor.insertInto('free_upgrade_transfer_objects').values({
          upgrade_id: id.data, name: request.object, size: request.size, issued_at: new Date().toISOString(),
        }).onConflict((conflict) => conflict.columns(['upgrade_id', 'name']).doNothing()).execute();
        return true;
      }, env);
      if (!allowed) return c.json({ code: 'unavailable' }, 403);
      const key = pathFor(id.data, request.object);
      if (request.action === 'read') return c.json({ url: await storage.getPresignedGetUrl(key, URL_TTL_SECONDS) });
      if ((await storage.headObject(key, { signal: AbortSignal.timeout(10_000) })).exists) return c.json({ exists: true });
      return c.json({ url: await storage.getPresignedPutUrl(key, request.size, URL_TTL_SECONDS) });
    } catch (error: unknown) {
      if (error instanceof SyntaxError) return c.json({ code: 'unavailable' }, 400);
      console.warn('[free-upgrade] artifact unavailable', error instanceof Error ? error.name : typeof error);
      return c.json({ code: 'unavailable' }, 503);
    }
  });
  return app;
}

export async function revokeFreeUpgradeDataKey(db: PlatformDB, id: string): Promise<void> {
  await db.executor.deleteFrom('free_upgrade_transfer_keys').where('upgrade_id', '=', id).execute();
}

export async function sweepFreeUpgradeArtifacts(db: PlatformDB, storage: Storage): Promise<void> {
  const now = Date.now();
  const archiveCutoff = new Date(now - ORPHAN_MS).toISOString();
  const expired = await db.executor.selectFrom('free_upgrade_transfer_objects as receipt')
    .select(['receipt.upgrade_id', 'receipt.name']).where('receipt.issued_at', '<=', new Date(now - MIN_CLEANUP_AGE_MS).toISOString())
    // A rollback manifest can reference chunks first issued for the forward move.
    .where((eb) => eb.not(eb.exists(eb.selectFrom('free_upgrades as archive').select('archive.id')
      .whereRef('archive.id', '=', 'receipt.upgrade_id').where('archive.rollback_exported_at', 'is not', null)
      .where((archive) => archive.or([
        archive('archive.state', '=', 'reversed'),
        archive.and([archive('archive.state', '=', 'abandoned'), archive('archive.rollback_exported_at', '>', archiveCutoff)]),
      ])))))
    .where((eb) => eb.or([
      eb('receipt.issued_at', '<=', archiveCutoff),
      eb.exists(eb.selectFrom('free_upgrades as upgrade').select('upgrade.id')
        .whereRef('upgrade.id', '=', 'receipt.upgrade_id').where('upgrade.state', 'in', ['verified', 'source_retired', 'abandoned'])),
    ])).orderBy('receipt.issued_at').limit(DELETE_BATCH).execute();
  await db.executor.deleteFrom('free_upgrade_transfer_keys').where('upgrade_id', 'in',
    db.executor.selectFrom('free_upgrades').select('id').where('state', '=', 'abandoned')
      .where('rollback_exported_at', '<=', archiveCutoff)).execute();
  for (let cursor = 0; cursor < expired.length; cursor += 8) {
    const results = await Promise.allSettled(expired.slice(cursor, cursor + 8).map(async (row) => {
      await storage.deleteObject(pathFor(row.upgrade_id, row.name), { signal: AbortSignal.timeout(10_000) });
      await db.executor.deleteFrom('free_upgrade_transfer_objects').where('upgrade_id', '=', row.upgrade_id)
        .where('name', '=', row.name).execute();
    }));
    if (results.some(result => result.status === 'rejected')) {
      console.warn('[free-upgrade] artifact deletion will retry');
      return;
    }
  }
}
