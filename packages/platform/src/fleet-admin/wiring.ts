import type { Hono } from 'hono';
import type { ClerkAuth } from '../clerk-auth.js';
import type { PlatformDB } from '../db.js';
import { PLATFORM_FEATURE_FLAGS, type ServerFeatureFlags } from '../feature-flags/server-flags.js';
import type { PlatformOrganizations } from '../organizations/wiring.js';
import { appOrigin } from '../origins.js';
import { parseInternalOrganizationId } from '../private-preview-access.js';
import { createFleetAppContextVerifier, type FleetSharedLaunchResolver } from './app-context.js';
import { createFleetAdminAuth, createFleetViewerResolver, type FleetFlagReader } from './auth.js';
import { createFleetAdminOperatorRoutes } from './operator-routes.js';
import { createFleetAdminRoutes } from './routes.js';
import { getActiveFleetGrant } from './store.js';
import { startFleetRetentionWorker, sweepFleetRetention, type FleetMetricsWorker } from './metrics-sampler.js';
import { runAsSingleton } from '../substrates/metal-singleton.js';

/**
 * Spec 2731 §9 (ENG-623): composes the fleet admin API from existing platform
 * pieces. Must be registered before personal session routing so the routes are
 * platform-served on the app domain and never proxied to a customer VPS.
 */
export type FleetAdminHost = Hono<any> & {
  shutdownFleetAdmin?: () => Promise<void>;
  /** Starts fleet admin background workers; the platform calls it only on the worker role. */
  startFleetAdminWorkers?: () => void;
};

export function registerFleetAdminRoutes(app: FleetAdminHost, options: {
  db: PlatformDB;
  env: NodeJS.ProcessEnv;
  clerkAuth?: Pick<ClerkAuth, 'extractToken' | 'verify'>;
  platformJwtSecret?: string;
  platformSecret: string;
  organizations?: Pick<PlatformOrganizations, 'projection' | 'repository'>;
  flags?: Pick<ServerFeatureFlags, 'evaluate'>;
  resolveSharedLaunch?: FleetSharedLaunchResolver;
  logError: (context: string, err: unknown) => void;
}): void {
  const internalOrganizationId = parseInternalOrganizationId(options.env.MATRIX_INTERNAL_CLERK_ORG_ID);
  const organizations = options.organizations;
  const auth = createFleetAdminAuth({
    resolveViewer: createFleetViewerResolver({
      ...(options.clerkAuth ? { clerkAuth: options.clerkAuth } : {}),
      ...(options.platformJwtSecret ? { platformJwtSecret: options.platformJwtSecret } : {}),
    }),
    internalOrganizationId,
    membership: organizations
      ? {
        isCurrentMember: (organizationId, actorId) => organizations.projection.isCurrentMember({ organizationId, actorId }),
        membershipRole: async (organizationId, actorId) => {
          const membership = await organizations.repository.getMembership({ organizationId, actorId });
          return membership?.state === 'active' ? membership.role : null;
        },
      }
      : undefined,
    grants: { activeRole: async (actorId) => (await getActiveFleetGrant(options.db, actorId))?.role ?? null },
    flags: fleetFlagReader(options.flags),
    appContext: createFleetAppContextVerifier({
      db: options.db,
      internalOrganizationId,
      ...(options.resolveSharedLaunch ? { resolveSharedLaunch: options.resolveSharedLaunch } : {}),
    }),
  });
  // Retention (samples and the PII access log) runs on the worker role, independent of metal.
  let retention: FleetMetricsWorker | undefined;
  app.startFleetAdminWorkers = () => {
    retention ??= startFleetRetentionWorker({
      sweep: () => sweepFleetRetention(options.db, new Date()),
      singleton: (key, run) => runAsSingleton(options.db, key, run),
      log: (event, fields) => options.logError(`[fleet-admin] ${event}`, fields),
    });
  };
  app.shutdownFleetAdmin = async () => {
    retention?.stop();
    await retention?.drain();
  };
  app.route('/api/admin/fleet', createFleetAdminRoutes({
    auth,
    allowedOrigins: [appOrigin(options.env)],
    logError: options.logError,
  }));
  app.route('/internal/fleet-admin', createFleetAdminOperatorRoutes({
    db: options.db,
    operatorSecret: options.platformSecret,
    logError: options.logError,
  }));
}

/** Flags fail closed: an unconfigured, unloaded or missing flag is off. */
export function fleetFlagReader(flags: Pick<ServerFeatureFlags, 'evaluate'> | undefined): FleetFlagReader {
  return {
    panelEnabled: async (actorId) => (await flags?.evaluate(PLATFORM_FEATURE_FLAGS.fleetAdminPanel, { distinctId: actorId })) === true,
    moneyEnabled: async (actorId) => (await flags?.evaluate(PLATFORM_FEATURE_FLAGS.fleetAdminMoneyActions, { distinctId: actorId })) === true,
  };
}
