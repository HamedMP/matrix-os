import { getRunningUserMachineByClerkId, type PlatformDB } from '../db.js';
import { issueSyncJwt } from '../sync-jwt.js';
import { getRuntimeEntitlementDecisionForUser } from '../runtime-entitlement.js';
import type { WhatsAppAgentTarget } from './agent-client.js';

/**
 * Rabbit channels run on the owner's primary computer (spec 2795 R-U1). The public platform proxy
 * resolves a fresh owner+primary-slot JWT from authoritative machine data; no user-controlled URL.
 */
export function createPrimaryAgentTargetResolver(deps: { db: PlatformDB; env: NodeJS.ProcessEnv; secret: string; publicUrl: string }) {
  return async (owner: string): Promise<WhatsAppAgentTarget | null> => {
    const machine = await getRunningUserMachineByClerkId(deps.db, owner, 'primary');
    if (!machine || machine.clerkUserId !== owner || machine.provisioningClass !== 'customer') return null;
    const entitlement = await getRuntimeEntitlementDecisionForUser(deps.db, owner, deps.env, machine.runtimeSlot, machine.provisioningClass);
    if (!entitlement.runtimeProxyAllowed) return null;
    const jwt = await issueSyncJwt({ secret: deps.secret, clerkUserId: owner, handle: machine.handle,
      gatewayUrl: deps.publicUrl, runtimeSlot: 'primary', expiresInSec: 60 });
    return { machineId: machine.machineId, gatewayUrl: deps.publicUrl, token: jwt.token };
  };
}
