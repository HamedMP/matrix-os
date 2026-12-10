import { Hono, type Context } from 'hono';
import { MatrixComputerRuntimeSlotSchema, MatrixComputerHandleSchema } from '@matrix-os/contracts';
import { appOsScopeSatisfied, type AppOsScope } from '@matrix-os/contracts/app-os';
import { placementOperation, PLACEMENT_PATH, PLACEMENT_TICKET_HEADER } from '@matrix-os/contracts/mission-placements';
import { apiAccessBearer, verifyLiveApiAccessJwt } from '../api-tokens/access-keys.js';
import type { AppDomainIdentity } from '../session-routing-identity.js';
import { readPlacementRows } from './computers.js';
import type { PlatformPublicApiDeps } from './routes.js';
import { verifyPlacementTicket } from './placement-ticket.js';
import { platformExternalAction } from './external-action-log.js';

export function placementRoutes(deps: PlatformPublicApiDeps, identify: (c: Context) => Promise<AppDomainIdentity | null | 'error'>) {
  const routes = new Hono();
  routes.get(PLACEMENT_PATH, async c => {
    c.header('Cache-Control', 'private, no-store');
    const owner = c.req.header('x-matrix-placement-owner') ?? '';
    const slot = MatrixComputerRuntimeSlotSchema.safeParse(c.req.header('x-matrix-placement-slot'));
    const operation = c.req.header('x-matrix-placement-operation') ?? '';
    if (!/^[a-zA-Z0-9_-]{1,256}$/.test(owner) || !slot.success || !placementOperation(operation)) return c.body(null, 400);
    const auth = c.req.header('authorization');
    const ticket = c.req.header(PLACEMENT_TICKET_HEADER);
    let slots: readonly string[] | null = null;
    let audit: ReturnType<typeof platformExternalAction> | undefined;
    try {
      if (c.req.header('cookie')) return c.body(null, 403);
      if (ticket) {
        const handle = MatrixComputerHandleSchema.safeParse(c.req.header('x-matrix-placement-handle'));
        if (auth || !handle.success || !verifyPlacementTicket(ticket, deps.platformSecret, owner, handle.data, slot.data, operation)) return c.body(null, 403);
      } else {
        if (!auth?.startsWith('Bearer ')) return c.body(null, 401);
        const token = apiAccessBearer(auth);
        if (token) {
          const claims = await verifyLiveApiAccessJwt(deps.db, token, deps.apiAccessKeys);
          if (!claims || claims.sub !== owner) return c.body(null, 403);
          audit = platformExternalAction(deps.db, claims, 'computers.list');
          if (!appOsScopeSatisfied(claims.scp as AppOsScope[], 'computers.read') || (claims.cmp && !claims.cmp.includes(slot.data))) {
            await audit.finish('denied', 'denied');
            return c.body(null, 403);
          }
          slots = claims.cmp;
          await audit.start('');
        } else {
          const identity = await identify(c);
          if (identity === 'error') return c.body(null, 503);
          if (identity?.source !== 'auth' || identity.userId !== owner) return c.body(null, 403);
        }
      }
      if (!(await deps.gate.resolved(owner)).studio_v2_api) {
        await audit?.finish('error', 'unavailable');
        return c.body(null, 503);
      }
      const rows = await readPlacementRows(deps.db, owner, slots);
      await audit?.finish('ok', null);
      return c.json({ ownerId: owner, rows });
    } catch (error: unknown) {
      deps.logRouteError(PLACEMENT_PATH, error);
      await audit?.finish('error', 'unavailable').catch(failure => deps.logRouteError(PLACEMENT_PATH, failure));
      return c.body(null, 503);
    }
  });
  return routes;
}
