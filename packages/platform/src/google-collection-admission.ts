import type { Context } from 'hono';
import { buildPlatformVerificationToken } from './platform-token.js';
import { HANDLE_PATTERN } from './platform-route-utils.js';
import type { CheckGmailAppGrant } from './gmail-app-grant.js';

/** Structural dynamic-runtime contract; no gateway source import in the platform build. */
export interface InternalGoogleCollectionAdmission {
  admit(c: Context, connection: { id: string; user_id: string; service: string; status: string }, path: '/call' | '/read-call'):
    Promise<{ beforeSend(signal: AbortSignal): Promise<void>; release(): Promise<void> }>;
}
export interface GatewayGoogleCollectionAdmissionOptions<DB> {
  db: DB;
  machineTokenForHandle(handle: string, context: Context): string;
  gmailConfig?: { clientId: string };
  checkAppGrant?: CheckGmailAppGrant;
}

export function createPlatformGoogleCollectionAdmission<DB>(options: {
  integrationDb: DB; platformSecret: string;
  gmailConfig?: GatewayGoogleCollectionAdmissionOptions<DB>['gmailConfig'];
  checkAppGrant?: CheckGmailAppGrant;
  createAdmission(input: GatewayGoogleCollectionAdmissionOptions<DB>): InternalGoogleCollectionAdmission;
}): InternalGoogleCollectionAdmission {
  if (!options.platformSecret || typeof options.createAdmission !== 'function') throw new Error('Internal Gmail admission unavailable');
  return options.createAdmission({ db: options.integrationDb, gmailConfig: options.gmailConfig,
    checkAppGrant: options.checkAppGrant, machineTokenForHandle: (handle, context) => {
    if (!HANDLE_PATTERN.test(handle)) throw new Error('Internal Gmail admission unavailable');
    // Spec 2707: the integration middleware stores the bearer it matched for this handle; an
    // owned computer signs with its own epoch-bound token rather than the handle-wide one.
    const authenticated: unknown = context.get('internalRuntimeToken');
    if (typeof authenticated === 'string' && context.get('internalContainerHandle') === handle) return authenticated;
    return buildPlatformVerificationToken(handle, options.platformSecret);
  } });
}
