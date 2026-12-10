import { sql } from 'kysely';

import {
  accessibleUserMachinePredicate,
  UserMachineProvisioningClassSchema,
  type PlatformDB,
  type UserMachineProvisioningClass,
} from './db.js';
import { HANDLE_PATTERN_SOURCE } from './platform-route-utils.js';

export interface UserRuntimeComputerRecord {
  handle: string;
  runtimeSlot: string;
  provisioningClass: UserMachineProvisioningClass;
  status: string;
  imageVersion: string | null;
  /** Present only for clients that requested hosted placement. */
  location?: string | null;
  /** Spec 2707: owned machines report liveness and their tunnel origin here. */
  lastSeenAt?: string | null;
  privateAddress?: string | null;
  /** Spec 2707 G2: the owner-given name of an owned machine. */
  displayName?: string | null;
}

export async function listUserRuntimeComputersByClerkId(
  db: PlatformDB,
  clerkUserId: string,
  limit: number,
  selectedRuntimeSlot?: string,
  options: { includeOwned?: boolean; includeHostedRegion?: boolean } = {},
): Promise<UserRuntimeComputerRecord[]> {
  await db.ready;
  const boundedLimit = Math.max(1, Math.min(limit, 21));
  let query = db.executor
    .selectFrom('user_machines')
    .select(['handle', 'runtime_slot', 'provisioning_class', 'status', 'location', 'image_version', 'last_seen_at', 'private_address'])
    // Spec 2707 G2: owned rows carry the owner-given name from their link row.
    .select((eb) => eb.selectFrom('owned_machine_links')
      .select('owned_machine_links.display_name')
      .whereRef('owned_machine_links.machine_id', '=', 'user_machines.machine_id')
      .as('display_name'))
    .where(accessibleUserMachinePredicate(clerkUserId))
    .where('deleted_at', 'is', null)
    // Older clients parse a strict computer list; owned rows are opt-in (spec 2707).
    .where('provisioning_class', 'in', options.includeOwned
      ? ['customer', 'preview', 'private-preview', 'owned']
      : ['customer', 'preview', 'private-preview'])
    .where(sql<boolean>`${sql.ref('handle')} ~ ${HANDLE_PATTERN_SOURCE}`)
    .where(sql<boolean>`${sql.ref('runtime_slot')} ~ ${'^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$'}`)
    .where(sql<boolean>`char_length(${sql.ref('runtime_slot')}) <= 32`);
  if (selectedRuntimeSlot) {
    query = query.orderBy(sql`CASE WHEN runtime_slot = ${selectedRuntimeSlot} THEN 0 WHEN runtime_slot = 'primary' THEN 1 ELSE 2 END`);
  } else {
    query = query.orderBy(sql`CASE WHEN runtime_slot = 'primary' THEN 0 ELSE 1 END`);
  }
  const rows = await query
    .orderBy('provisioned_at', 'desc')
    .limit(boundedLimit)
    .execute();
  return rows.map((row) => ({
    handle: row.handle,
    runtimeSlot: row.runtime_slot,
    provisioningClass: UserMachineProvisioningClassSchema.parse(row.provisioning_class),
    status: row.status,
    imageVersion: row.image_version,
    ...(options.includeHostedRegion ? { location: row.location } : {}),
    ...(row.provisioning_class === 'owned'
      ? { lastSeenAt: row.last_seen_at, privateAddress: row.private_address, displayName: row.display_name ?? null }
      : {}),
  }));
}
