import { createHmac } from 'node:crypto';
import type { PlatformDB } from './db.js';
import { buildOwnedMachineVerificationToken, buildPlatformVerificationToken, buildRuntimeAuthToken, timingSafeTokenEquals } from './platform-token.js';

type RuntimeAuthMachine = Parameters<typeof buildRuntimeAuthToken>[0];

/** Proof of the verified user that the runtime gateway checks against its own bearer. */
export function buildRuntimeUserProof(machine: RuntimeAuthMachine, userId: string, platformSecret: string): string {
  return createHmac('sha256', buildRuntimeAuthToken(machine, platformSecret)).update(userId).digest('hex');
}

export const OWNED_MAX_MACHINES_PER_HANDLE = 8;

export interface MatchedRuntimeBearer {
  token: string;
  ownedMachineId: string | null;
}

/**
 * Matches a runtime's bearer on machine-to-platform routes keyed by handle:
 * either the handle-wide token of a hosted runtime, or the current-epoch token
 * of one of the owner's live owned machines. Returns the matched token with the
 * owned machine it belongs to (null for a hosted runtime), or null. Callers must
 * act as that machine: a handle can have several computers.
 * A revoked owned machine fails because its epoch moved.
 */
export async function matchRuntimeBearerForHandle(
  db: PlatformDB, handle: string, bearer: string | undefined, platformSecret: string,
): Promise<MatchedRuntimeBearer | null> {
  if (!bearer || !platformSecret) return null;
  const handleToken = buildPlatformVerificationToken(handle, platformSecret);
  if (timingSafeTokenEquals(bearer, handleToken)) return { token: handleToken, ownedMachineId: null };
  await db.ready;
  const owned = await db.executor.selectFrom('user_machines')
    .select(['machine_id', 'handle', 'runtime_slot', 'runtime_token_epoch'])
    .where('handle', '=', handle).where('substrate', '=', 'owned').where('deleted_at', 'is', null)
    .limit(OWNED_MAX_MACHINES_PER_HANDLE).execute();
  let matched: MatchedRuntimeBearer | null = null;
  for (const row of owned) {
    const expected = buildOwnedMachineVerificationToken(
      { handle: row.handle, machineId: row.machine_id, runtimeSlot: row.runtime_slot }, platformSecret, row.runtime_token_epoch);
    if (timingSafeTokenEquals(bearer, expected)) matched = { token: expected, ownedMachineId: row.machine_id };
  }
  return matched;
}

/** The delegated-actor proof a runtime signs with its own bearer. */
export function verifyRuntimeDelegationProof(runtimeToken: string, actorId: string, proof: string): boolean {
  return timingSafeTokenEquals(proof, createHmac('sha256', runtimeToken).update(actorId).digest('hex'));
}
