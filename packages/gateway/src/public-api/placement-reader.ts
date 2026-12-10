import { appOsScopeSatisfied, type AppOsScope } from '@matrix-os/contracts/app-os';
import { PLACEMENT_PATH, PLACEMENT_TICKET_HEADER, PlacementReplySchema, placementOperation,
  type PlacementInventory } from '@matrix-os/contracts/mission-placements';
import { requireSecureCollaborationPlatformBaseUrl } from '../collaboration/platform-base-url.js';
import { readBoundedBody } from '../bounded-response-body.js';
import type { PublicApiCaller } from './routes.js';

/** Captures the admitted caller for this invocation; credentials never enter the domain handler. */
export function bindPlacementReader(env: NodeJS.ProcessEnv, request: Request, caller: PublicApiCaller,
  operation: string, fetcher: typeof fetch = fetch) {
  if (!placementOperation(operation)) return undefined;
  const slot = env.MATRIX_RUNTIME_SLOT || 'primary';
  const owner = caller.principal.userId;
  return async (signal: AbortSignal): Promise<PlacementInventory> => {
    const headers = new Headers({ 'x-matrix-placement-owner': owner, 'x-matrix-placement-slot': slot, 'x-matrix-placement-operation': operation });
    if (caller.kind === 'token') {
      if (caller.claims.sub !== owner || !appOsScopeSatisfied(caller.claims.scp as AppOsScope[], 'computers.read')
        || (caller.claims.cmp && !caller.claims.cmp.includes(slot))) return { status: 'denied' };
    }
    if (caller.principal.source === 'platform-verified') {
      const ticket = request.headers.get(PLACEMENT_TICKET_HEADER);
      if (!ticket || !env.MATRIX_HANDLE) return { status: 'unavailable' };
      headers.set(PLACEMENT_TICKET_HEADER, ticket);
      headers.set('x-matrix-placement-handle', env.MATRIX_HANDLE);
    } else if (caller.kind === 'token' || caller.principal.source === 'jwt') {
      const auth = request.headers.get('authorization');
      if (!auth || !/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/i.test(auth)) return { status: 'unavailable' };
      headers.set('authorization', auth);
    } else {
      // A development/configured owner can identify this gateway but cannot delegate its siblings.
      return { status: 'unavailable' };
    }
    if (!env.PLATFORM_INTERNAL_URL) return { status: 'unavailable' };
    try {
      const url = new URL(PLACEMENT_PATH, requireSecureCollaborationPlatformBaseUrl(env.PLATFORM_INTERNAL_URL));
      const response = await fetcher(url, { headers, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(4_000)]) });
      if (!response.ok) {
        await response.body?.cancel().catch((error: unknown) => {
          console.warn('[mission-placements] response cancellation failed', error instanceof Error ? error.name : 'UnknownError');
        });
        return { status: response.status === 401 || response.status === 403 ? 'denied' : 'unavailable' };
      }
      const reply = PlacementReplySchema.safeParse(JSON.parse(await readBoundedBody(response, 48 * 1024)));
      if (!reply.success) return { status: 'unavailable' };
      if (reply.data.ownerId !== owner) return { status: 'denied' };
      const slots = caller.kind === 'token' ? caller.claims.cmp : null;
      if (slots && reply.data.rows.some(row => !slots.includes(row.runtimeSlot))) return { status: 'denied' };
      return { status: 'ok', rows: reply.data.rows };
    } catch (error: unknown) {
      console.warn('[mission-placements] inventory unavailable', error instanceof Error ? error.name : 'UnknownError');
      return { status: 'unavailable' };
    }
  };
}
