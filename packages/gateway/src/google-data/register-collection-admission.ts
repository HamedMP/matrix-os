import type { Context } from 'hono';
import { z } from 'zod/v4';
import type { PlatformDb, UsersTable, ConnectedServicesTable } from '../platform-db.js';
import { GoogleCollectionRefusedError, type GoogleCollectionAdmission } from '../integrations/collection-hook.js';
import { connectedAccountMethod } from '../integrations/connection-projection.js';
import { createGoogleCollectionAdmission } from './runtime/collection-admission.js';
import { nativeGmailAppCollectionRoute } from './runtime/app-collection.js';

type CanonicalConnection = Pick<ConnectedServicesTable, 'id' | 'user_id' | 'service' | 'status'>
  & Partial<Pick<ConnectedServicesTable, 'pipedream_account_id'>>;
type CanonicalUser = Pick<UsersTable, 'id' | 'clerk_id'>;
export interface GoogleCollectionPlatformDb extends Pick<PlatformDb, 'googleData'> {
  getUserById(id: string): Promise<CanonicalUser | null>;
  getUserByClerkId(id: string): Promise<CanonicalUser | null>;
  getConnectedService(id: string): Promise<CanonicalConnection | null>;
}
const Principal = z.strictObject({ ownerId: z.string().regex(/^[A-Za-z0-9_-]{1,160}$/), handle: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/) });
const Connection = z.object({ id: z.uuid(), user_id: z.uuid(), service: z.literal('gmail'), status: z.literal('active') });
function deny(): never { throw new GoogleCollectionRefusedError(); }
function principal(c: Context) {
  if (c.get('internalSignedOwnerDelegation') !== true) return deny();
  const value = Principal.safeParse({ ownerId: c.get('internalContainerClerkUserId'), handle: c.get('internalContainerHandle') });
  return value.success ? value.data : deny();
}

/** Install ONLY behind the platform's actual machine bearer + signed owner middleware and
 * existing account-deletion mutation admission. Public owner inspection/export does not use
 * this factory. A valid machine envelope is not remote live-run or all-egress qualification. */
export function createGoogleCollectionAdmissionForPlatform(options: {
  db: GoogleCollectionPlatformDb;
  /** The machine token authenticated for this request's handle (owned computers sign with their own); never request JSON/headers. */
  machineTokenForHandle(handle: string, context: Context): string | Promise<string>;
  gmailConfig?: { clientId: string };
  now?: () => Date;
}): GoogleCollectionAdmission {
  const { db } = options; const services = db?.googleData;
  if (!services || ![services.repository?.snapshot, services.authority?.assertAuthorized, services.authority?.revalidate,
    services.requestLedger?.consume, db.getUserById, db.getUserByClerkId, db.getConnectedService,
    options.machineTokenForHandle].every(value => typeof value === 'function')) deny();
  const appRoute = options.gmailConfig?.clientId ? nativeGmailAppCollectionRoute(options.gmailConfig.clientId) : undefined;
  return {
    async admit(c, rawConnection, path) {
      try {
        const expected = principal(c); const connection = Connection.parse(rawConnection);
        if (connection.id !== connection.id.toLowerCase() || connection.user_id !== connection.user_id.toLowerCase()
          || path !== '/call' && path !== '/read-call') deny();
        const current = () => {
          const value = principal(c);
          if (c.req.raw.signal.aborted || value.ownerId !== expected.ownerId || value.handle !== expected.handle) deny();
        };
        current();
        const user = await db.getUserById(connection.user_id); current();
        if (!user || user.id !== connection.user_id || user.clerk_id !== expected.ownerId) deny();
        // Hono json() caches text; never JSON.stringify a parsed body before envelope verification.
        const body = await c.req.text(); current();
        async function ownsGmailAccount(ownerId: string, googleAccountId: string, nativeOnly = false) {
          current();
          const [owner, account] = await Promise.all([db.getUserByClerkId(ownerId), db.getConnectedService(googleAccountId)]); current();
          return Boolean(ownerId === expected.ownerId && googleAccountId === connection.id && owner && owner.id === connection.user_id
            && owner.clerk_id === expected.ownerId && account && account.id === connection.id
            && account.user_id === owner.id && account.service === 'gmail' && account.status === 'active'
            && (!nativeOnly || c.get('internalContainerPersonalOwner') === ownerId && connectedAccountMethod(account) === 'matrix'));
        }
        const receiver = createGoogleCollectionAdmission({ repository: services.repository, authority: services.authority,
          ledger: services.requestLedger, now: options.now,
          resolveRuntime: async context => {
            if (context !== c) deny(); current();
            const machineToken = await options.machineTokenForHandle(expected.handle, c); current();
            if (typeof machineToken !== 'string' || machineToken.length < 16 || machineToken.length > 4096) deny();
            return { ownerId: expected.ownerId, machineToken };
          },
          ownsGmailAccount,
          ...(appRoute ? { app: { repository: services.repository, route: appRoute,
            grantCurrent: claim => services.requestLedger.appGrantCurrent(claim),
            ownsNativeGmailAccount: (ownerId, googleAccountId) => ownsGmailAccount(ownerId, googleAccountId, true) } } : {}),
        });
        return await receiver.admit({ context: c, ownerId: expected.ownerId, googleAccountId: connection.id,
          activeGmailUserId: connection.user_id, path, body });
      } catch (error: unknown) {
        if (!(error instanceof GoogleCollectionRefusedError)) console.warn('[google-data] Collection admission unavailable', error instanceof Error ? 'Error' : 'UnknownError');
        throw new GoogleCollectionRefusedError();
      }
    },
    async reportAppGrant(c) {
      try {
        const { ownerId } = principal(c);
        if (c.get('internalContainerPersonalOwner') !== ownerId) deny();
        // The owner comes from the authenticated machine and signed delegation, never from the body.
        await services.requestLedger.appGrantCurrent({ ...(await c.req.json() as object), ownerId });
      } catch (error: unknown) {
        if (!(error instanceof GoogleCollectionRefusedError)) console.warn('[google-data] App grant report unavailable', error instanceof Error ? 'Error' : 'UnknownError');
        throw new GoogleCollectionRefusedError();
      }
    },
  };
}
