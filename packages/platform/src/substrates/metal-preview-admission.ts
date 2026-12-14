import { sql } from 'kysely';
import type { PlatformDB } from '../db.js';

const PREVIEW_CAPACITY_LOCK_KEY = 'matrix:metal-preview:capacity';

/**
 * Admission for a new metal preview row (spec 2712), run inside the claim
 * transaction that inserts it, under the owner's provisioning lock:
 *
 * - a free-entitled owner is refused, so a preview is never counted or billed
 *   as a free runtime;
 * - the owner's previews on either substrate (except the failed row this
 *   build replaces) stay under the owner preview limit;
 * - the platform-wide metal preview cap is counted under one advisory lock, so
 *   concurrent previews for different owners cannot exceed it;
 * - under the same lock, the host's committed VM memory ceilings (every metal
 *   row on it whose VM may still exist, including soft-deleted rows with
 *   teardown pending, from platform records) plus this preview's ceiling must
 *   leave the free-user reserve below the host's admission ceiling. hostd
 *   reports physical free memory, which does not reflect ceilings of VMs that
 *   have not grown yet or are still being created.
 */
export async function admitMetalPreview(
  trx: PlatformDB,
  input: {
    clerkUserId: string; handle: string; ownerLimit: number; maxActive: number;
    host: { id: string; admissionCeilingMib: number };
    /** Memory ceiling of a preview VM, and of any other metal VM. */
    previewMaxMiB: number; otherMaxMiB: number;
    reserveMiB: number;
  },
): Promise<'free_owner' | 'owner_limit' | 'busy' | 'host_full' | null> {
  const free = await trx.executor.selectFrom('billing_entitlements').select('clerk_user_id')
    .where('clerk_user_id', '=', input.clerkUserId)
    .where('source', '=', 'free')
    .executeTakeFirst();
  if (free) return 'free_owner';
  const owned = await trx.executor.selectFrom('user_machines')
    .select(sql<string>`count(*)`.as('count'))
    .where('clerk_user_id', '=', input.clerkUserId)
    .where('provisioning_class', '=', 'preview')
    .where('runtime_slot', '<>', input.handle)
    .where('deleted_at', 'is', null)
    .executeTakeFirstOrThrow();
  if (Number(owned.count) >= input.ownerLimit) return 'owner_limit';
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${PREVIEW_CAPACITY_LOCK_KEY}, 0))`.execute(trx.executor);
  const active = await trx.executor.selectFrom('user_machines')
    .select(sql<string>`count(*)`.as('count'))
    .where('substrate', '=', 'metal')
    .where('provisioning_class', '=', 'preview')
    .where('status', 'in', ['provisioning', 'running'])
    .where('deleted_at', 'is', null)
    .executeTakeFirstOrThrow();
  if (Number(active.count) >= input.maxActive) return 'busy';
  const committed = await trx.executor.selectFrom('user_machines')
    .select(sql<string>`coalesce(sum(case when provisioning_class = 'preview' then ${input.previewMaxMiB}::bigint
      else ${input.otherMaxMiB}::bigint end), 0)`.as('mib'))
    .where('substrate', '=', 'metal')
    .where('metal_host_id', '=', input.host.id)
    // A VM holds memory until hostd confirms it destroyed. Soft-deleted rows
    // (PR closed, retired by a rebuild) keep counting while their teardown is
    // pending; a failed row stops counting once its teardown completed.
    .where((eb) => {
      const teardown = (pending: boolean) => eb.exists(eb.selectFrom('metal_vm_deletions as d')
        .select(sql<number>`1`.as('one'))
        .whereRef('d.machine_id', '=', 'user_machines.machine_id')
        .whereRef('d.generation', '=', 'user_machines.generation')
        .where('d.completed_at', pending ? 'is' : 'is not', null));
      return eb.or([
        eb.and([eb('deleted_at', 'is not', null), teardown(true)]),
        eb.and([
          eb('deleted_at', 'is', null),
          eb.not(eb.and([eb('status', '=', 'failed'), teardown(false), eb.not(teardown(true))])),
        ]),
      ]);
    })
    .executeTakeFirstOrThrow();
  const left = input.host.admissionCeilingMib - Number(committed.mib) - input.previewMaxMiB;
  return left < input.reserveMiB ? 'host_full' : null;
}
