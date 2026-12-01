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
import Stripe from 'stripe';
import { createFleetClerkAdapter, createFleetPostHogAdapter, FLEET_EXTERNAL_TIMEOUT_MS } from './adapters.js';
import { createFleetPanels, type FleetStripeReader } from './panels.js';
import { MATRIX_STRIPE_API_VERSION } from '../stripe-billing.js';
import { createHetznerClient } from '../customer-vps-hetzner.js';
import { loadCustomerVpsConfig } from '../customer-vps-config.js';
import { loadMetalSubstrateConfig } from '../substrates/metal-config.js';
import { createHostdClient, createHostdDispatcher } from '../substrates/hostd-client.js';
import { createMetalHostsRepository } from '../substrates/metal-hosts-repository.js';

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
  const integrations = createFleetIntegrations(options.db, options.env, options.logError);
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
    await integrations.close();
  };
  app.route('/api/admin/fleet', createFleetAdminRoutes({
    auth,
    db: options.db,
    panels: integrations.panels,
    ...(integrations.clerk ? { clerk: integrations.clerk } : {}),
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

/**
 * External reads for VM detail panels. Each is configured only when its
 * secret exists; a missing one makes its panel answer 503, never 404.
 */
function createFleetIntegrations(db: PlatformDB, env: NodeJS.ProcessEnv, logError: (context: string, err: unknown) => void) {
  const clerk = env.CLERK_SECRET_KEY ? createFleetClerkAdapter({ secretKey: env.CLERK_SECRET_KEY }) : undefined;
  const posthogKey = env.POSTHOG_FLEET_QUERY_KEY?.trim();
  const posthogProject = env.POSTHOG_PROJECT_ID?.trim();
  const posthog = posthogKey && posthogProject && /^\d{1,12}$/.test(posthogProject)
    ? createFleetPostHogAdapter({
      apiHost: env.POSTHOG_API_HOST?.trim() || 'https://eu.posthog.com', projectId: posthogProject, queryKey: posthogKey,
    })
    : undefined;
  const stripe = env.STRIPE_SECRET_KEY ? createStripeChargeReader(new Stripe(env.STRIPE_SECRET_KEY, {
    apiVersion: MATRIX_STRIPE_API_VERSION, typescript: true, timeout: FLEET_EXTERNAL_TIMEOUT_MS,
  })) : undefined;
  let hetzner: ReturnType<typeof createHetznerClient> | undefined;
  try {
    hetzner = env.HETZNER_API_TOKEN ? createHetznerClient(loadCustomerVpsConfig(env)) : undefined;
  } catch (err: unknown) {
    logError('[fleet-admin] hetzner configuration unavailable', err);
  }
  const metal = loadMetalSubstrateConfig(env);
  const dispatcher = metal.enabled ? createHostdDispatcher(metal.caPem) : undefined;
  const hostd = metal.enabled && dispatcher
    ? {
      hosts: createMetalHostsRepository(db.kysely),
      clientFor: (host: { id: string; apiUrl: string }) => createHostdClient(host, metal.apiToken, { dispatcher }),
    }
    : undefined;
  const panels = createFleetPanels({
    db,
    ...(clerk ? { clerk } : {}),
    ...(posthog ? { posthog } : {}),
    ...(stripe ? { stripe } : {}),
    ...(hetzner ? { hetzner } : {}),
    ...(hostd ? { hostd } : {}),
  });
  return {
    panels,
    clerk,
    close: async () => { await dispatcher?.close(); },
  };
}

/** Projects the last ten charges of one customer; nothing else of the Stripe object leaves here. */
export function createStripeChargeReader(stripe: Pick<Stripe, 'charges'>): FleetStripeReader {
  return {
    async listCharges(customerId, signal) {
      if (signal.aborted) throw signal.reason;
      const page = await stripe.charges.list({ customer: customerId, limit: 10 });
      return page.data.slice(0, 10).map((charge) => ({
        id: charge.id,
        amountMinor: charge.amount,
        amountRefundedMinor: charge.amount_refunded,
        currency: charge.currency,
        status: charge.status,
        createdAt: new Date(charge.created * 1000).toISOString(),
        disputed: charge.disputed,
      }));
    },
  };
}
