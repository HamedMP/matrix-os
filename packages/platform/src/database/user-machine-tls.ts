import { sql } from 'kysely';
import type { PlatformDB } from '../db.js';

/**
 * Pins accepted for an address. An address that is not exactly one active machine has none.
 * A recovery routes to the old machine (profile-routing.ts), whose key the row keeps until
 * the replacement registers.
 */
export async function loadCustomerVpsPins(db: PlatformDB, publicIPv4: string): Promise<string[]> {
  await db.ready;
  const rows = await db.executor.selectFrom('user_machines').select(['tls_spki_sha256', 'tls_spki_next_sha256'])
    .where('deleted_at', 'is', null)
    .where((eb) => eb.or([
      eb.and([eb('status', '!=', 'recovering'), eb('public_ipv4', '=', publicIPv4)]),
      eb.and([eb('status', '=', 'recovering'), eb('recovery_old_server_id', 'is not', null), eb('recovery_old_public_ipv4', '=', publicIPv4)]),
    ])).limit(2).execute();
  if (rows.length !== 1) return [];
  return [rows[0]!.tls_spki_sha256, rows[0]!.tls_spki_next_sha256].filter((pin): pin is string => pin !== null);
}

/** Registration is authoritative: a rebuilt machine never keeps its predecessor's key. */
export async function replaceMachineTlsPin(db: PlatformDB, machineId: string, spkiSha256: string | null): Promise<void> {
  await db.executor.updateTable('user_machines')
    .set({ tls_spki_sha256: spkiSha256, tls_spki_next_sha256: null, tls_pin_updated_at: sql`now()` })
    .where('machine_id', '=', machineId).where('deleted_at', 'is', null).execute();
}

/** Operator reset. Until the machine enrolls again, `enforce` refuses it. False when no active machine matched. */
export async function clearMachineTlsPin(db: PlatformDB, machineId: string): Promise<boolean> {
  await db.ready;
  const cleared = await db.executor.updateTable('user_machines')
    .set({ tls_spki_sha256: null, tls_spki_next_sha256: null, tls_pin_updated_at: sql`now()` })
    .where('machine_id', '=', machineId).where('deleted_at', 'is', null).returning('machine_id').executeTakeFirst();
  return cleared !== undefined;
}

export type TlsPinPhase = 'enroll' | 'stage' | 'promote';

/** One conditional UPDATE per phase; false means the precondition did not hold. Repeats are idempotent. */
export async function advanceMachineTlsPin(
  db: PlatformDB, machineId: string, tokenEpoch: number, phase: TlsPinPhase, spkiSha256: string,
): Promise<boolean> {
  await db.ready;
  const query = db.executor.updateTable('user_machines').where('machine_id', '=', machineId)
    .where('runtime_token_epoch', '=', tokenEpoch).where('status', '=', 'running').where('deleted_at', 'is', null);
  const touched = { tls_pin_updated_at: sql<Date>`now()` };
  const result = phase === 'enroll'
    ? await query.set({ ...touched, tls_spki_sha256: spkiSha256 })
      .where((eb) => eb.or([eb('tls_spki_sha256', 'is', null), eb('tls_spki_sha256', '=', spkiSha256)])).returning('machine_id').executeTakeFirst()
    : phase === 'stage'
      ? await query.set({ ...touched, tls_spki_next_sha256: spkiSha256 })
        .where('tls_spki_sha256', 'is not', null).where('tls_spki_sha256', '!=', spkiSha256)
        // The machine may already serve an acknowledged staged key, so another rotation cannot replace it.
        .where((eb) => eb.or([eb('tls_spki_next_sha256', 'is', null), eb('tls_spki_next_sha256', '=', spkiSha256)])).returning('machine_id').executeTakeFirst()
      : await query.set({ ...touched, tls_spki_sha256: spkiSha256, tls_spki_next_sha256: null })
        .where((eb) => eb.or([
          eb('tls_spki_next_sha256', '=', spkiSha256),
          eb.and([eb('tls_spki_sha256', '=', spkiSha256), eb('tls_spki_next_sha256', 'is', null)]),
        ])).returning('machine_id').executeTakeFirst();
  return result !== undefined;
}
