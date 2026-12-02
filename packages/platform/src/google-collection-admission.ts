import type { Context } from 'hono';
import { buildPlatformVerificationToken } from './platform-token.js';
import { HANDLE_PATTERN } from './platform-route-utils.js';

/** Structural dynamic-runtime contract; no gateway source import in the platform build. */
export interface InternalGoogleCollectionAdmission {
  admit(c: Context, connection: { id: string; user_id: string; service: string; status: string }, path: '/call' | '/read-call'):
    Promise<{ beforeSend(signal: AbortSignal): Promise<void>; release(): Promise<void> }>;
}
export function createPlatformGoogleCollectionAdmission<DB>(options: {
  integrationDb: DB; platformSecret: string;
  createAdmission(input: { db: DB; machineTokenForHandle(handle: string, context: Context): string }): InternalGoogleCollectionAdmission;
}): InternalGoogleCollectionAdmission {
  if (!options.platformSecret || typeof options.createAdmission !== 'function') throw new Error('Internal Gmail admission unavailable');
  return options.createAdmission({ db: options.integrationDb, machineTokenForHandle: (handle, context) => {
    if (!HANDLE_PATTERN.test(handle)) throw new Error('Internal Gmail admission unavailable');
    // Spec 2707: the integration middleware stores the bearer it matched for this handle; an
    // owned computer signs with its own epoch-bound token rather than the handle-wide one.
    const authenticated: unknown = context.get('internalRuntimeToken');
    if (typeof authenticated === 'string' && context.get('internalContainerHandle') === handle) return authenticated;
    return buildPlatformVerificationToken(handle, options.platformSecret);
  } });
}
