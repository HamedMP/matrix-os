import type { FleetAppContext } from '@matrix-os/contracts/fleet-admin';
import type { PlatformDB } from '../db.js';
import type { FleetAppContextDecision, FleetAppContextVerifier } from './auth.js';
import { getActiveFleetGrant, getLiveFleetAppBuild } from './store.js';

/** The launch a 2689 shared-app viewer opened, as the platform recorded it. */
export interface FleetSharedLaunch {
  ownerId: string;
  organizationId: string;
  appId: string;
  buildId: string;
}

/**
 * Resolves a launch only for the actor who opened it and only while it is
 * unexpired and the share is still admitted for that actor. Null otherwise.
 */
export type FleetSharedLaunchResolver = (input: {
  launchId: string;
  scopeId: string;
  actorId: string;
}) => Promise<FleetSharedLaunch | null>;

/**
 * Spec 2731 §8.1 item 5: an admin request names the app UI it comes from, and
 * only an owner-approved exact build may use a staff session. `platform_page`
 * is accepted here; whether a route allows it is decided by the route.
 */
export function createFleetAppContextVerifier(options: {
  db: PlatformDB;
  internalOrganizationId: string | null;
  /** Absent until the 2689 platform-request bridge is composed; shared contexts then fail closed. */
  resolveSharedLaunch?: FleetSharedLaunchResolver;
}): FleetAppContextVerifier {
  async function approved(ownerId: string, appId: string, buildId: string): Promise<boolean> {
    const [build, ownerGrant] = await Promise.all([
      getLiveFleetAppBuild(options.db, { ownerClerkUserId: ownerId, appId }),
      getActiveFleetGrant(options.db, ownerId),
    ]);
    return build?.buildId === buildId && ownerGrant?.role === 'owner';
  }

  return {
    async verify(context: FleetAppContext, actorId: string): Promise<FleetAppContextDecision> {
      if (context.kind === 'platform_page') return 'ok';
      if (context.kind === 'owner') {
        return await approved(actorId, context.appId, context.buildId) ? 'ok' : 'forbidden';
      }
      if (!options.resolveSharedLaunch || !options.internalOrganizationId) return 'forbidden';
      const launch = await options.resolveSharedLaunch({ launchId: context.launchId, scopeId: context.scopeId, actorId });
      // Expired, foreign and revoked launches all look the same from here; the
      // viewer relaunches once and a foreign launch then fails again.
      if (!launch) return 'expired';
      if (launch.organizationId !== options.internalOrganizationId) return 'forbidden';
      return await approved(launch.ownerId, launch.appId, launch.buildId) ? 'ok' : 'forbidden';
    },
  };
}
