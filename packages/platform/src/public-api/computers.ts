import { sql } from 'kysely';
import { MAX_COMPUTERS_PAGE } from '@matrix-os/contracts/app-os';
import type { MatrixComputer } from '@matrix-os/contracts';
import type { AppOsOutput } from '@matrix-os/contracts/app-os';
import { resolveRuntimePlacement } from '../runtime-placement.js';
import { accessibleUserMachinePredicate, UserMachineProvisioningClassSchema, type PlatformDB } from '../db.js';
import { projectComputer } from '../computer-routes.js';
import type { UserRuntimeComputerRecord } from '../computer-repository.js';
import { HANDLE_PATTERN_SOURCE } from '../platform-route-utils.js';

const SLOT_PATTERN = '^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$';

/**
 * One page of the owner's computers for `computers.list` (spec 2773 A2):
 * cloud, preview and owned. `primary` first, then by runtime slot. The cursor
 * is the last slot of the previous page.
 */
export async function listOwnerComputersPage(
  db: PlatformDB, clerkUserId: string, options: { after?: string; limit?: number; slots?: readonly string[] | null; includeHostedRegion?: boolean },
): Promise<AppOsOutput<"computers.list">> {
  await db.ready;
  // A computer-limited token sees only its computers (Codex P1).
  if (options.slots && options.slots.length === 0) return { items: [], nextCursor: null };
  const limit = Math.max(1, Math.min(options.limit ?? MAX_COMPUTERS_PAGE, MAX_COMPUTERS_PAGE));
  let query = db.executor
    .selectFrom('user_machines')
    .select(['handle', 'runtime_slot', 'provisioning_class', 'status', 'location', 'image_version', 'last_seen_at', 'private_address'])
    .select((eb) => eb.selectFrom('owned_machine_links')
      .select('owned_machine_links.display_name')
      .whereRef('owned_machine_links.machine_id', '=', 'user_machines.machine_id')
      .as('display_name'))
    .where(accessibleUserMachinePredicate(clerkUserId))
    .where('deleted_at', 'is', null)
    .where('provisioning_class', 'in', ['customer', 'preview', 'private-preview', 'owned'])
    .where(sql<boolean>`${sql.ref('handle')} ~ ${HANDLE_PATTERN_SOURCE}`)
    .where(sql<boolean>`${sql.ref('runtime_slot')} ~ ${SLOT_PATTERN}`)
    .where(sql<boolean>`char_length(${sql.ref('runtime_slot')}) <= 32`);
  if (options.slots) query = query.where('runtime_slot', 'in', [...options.slots]);
  if (options.after === 'primary') query = query.where('runtime_slot', '!=', 'primary');
  else if (options.after) query = query.where('runtime_slot', '!=', 'primary').where('runtime_slot', '>', options.after);
  const rows = await query
    .orderBy(sql`CASE WHEN runtime_slot = 'primary' THEN 0 ELSE 1 END`)
    .orderBy('runtime_slot', 'asc')
    .limit(limit + 1)
    .execute();
  const page = rows.slice(0, limit);
  const items = page.flatMap((row) => {
    const record: UserRuntimeComputerRecord = {
      handle: row.handle, runtimeSlot: row.runtime_slot,
      provisioningClass: UserMachineProvisioningClassSchema.parse(row.provisioning_class),
      status: row.status, imageVersion: row.image_version,
      ...(row.provisioning_class === 'owned'
        ? { lastSeenAt: row.last_seen_at, privateAddress: row.private_address, displayName: row.display_name ?? null } : {}),
    };
    const computer = projectComputer(record);
    if (!computer) return [];
    const region = options.includeHostedRegion && computer.kind !== 'owned' ? resolveRuntimePlacement(row.location) : null;
    return [region ? { ...computer, hostedRegion: region.networkZone } : computer];
  });
  return { items, nextCursor: rows.length > limit ? page.at(-1)!.runtime_slot : null };
}

export async function getOwnerComputer(db: PlatformDB, clerkUserId: string, slot: string, slots: readonly string[] | null = null): Promise<MatrixComputer | null> {
  if (slots && !slots.includes(slot)) return null;
  // Owners hold at most a few computers; the page query keeps one projection path.
  let after: string | undefined;
  for (let pages = 0; pages < 8; pages++) {
    const page = await listOwnerComputersPage(db, clerkUserId, { ...(after ? { after } : {}), limit: MAX_COMPUTERS_PAGE, slots });
    const found = page.items.find((item) => item.runtimeSlot === slot);
    if (found) return found;
    if (!page.nextCursor) return null;
    after = page.nextCursor;
  }
  return null;
}
