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
import { FleetAdminError } from './errors.js';
import { getActiveFleetGrant } from './store.js';
import { startFleetRetentionWorker, sweepFleetRetention, type FleetMetricsWorker } from './metrics-sampler.js';
import { runAsSingleton } from '../substrates/metal-singleton.js';
import Stripe from 'stripe';
import { createFleetClerkActions, createFleetClerkAdapter, createFleetPostHogAdapter, FLEET_EXTERNAL_TIMEOUT_MS } from './adapters.js';
import { createFleetActionService, type FleetActionService } from './actions.js';
import { DEFAULT_REFUND_DAILY_MAX_MINOR, DEFAULT_REFUND_MAX_MINOR, type FleetStripeActions, type FleetStripeRefundStatus } from './action-handlers.js';
import { expirePreparedActions } from './action-store.js';
import { reconcileCompRuntimeActions, suspendExpiredComps } from './comp-expiry.js';
import { createFleetLifecycle } from './lifecycle.js';
import type { CustomerVpsService } from '../customer-vps-types.js';
import type { SubstrateRegistry } from '../substrates/registry.js';
import { CLERK_DEFAULT_ROLES } from '../organizations/roles.js';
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
  /** Starts fleet admin workers (retention, action reconciler); the platform calls it only on the worker role. */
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
  substrates?: SubstrateRegistry;
  customerVps?: Pick<CustomerVpsService, 'resize' | 'delete'>;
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
  const actions = createFleetActionService({
    db: options.db,
    now: () => new Date(),
    lifecycle: createFleetLifecycle({
      db: options.db,
      ...(options.substrates ? { substrates: options.substrates } : {}),
      ...(options.customerVps ? { customerVps: options.customerVps } : {}),
    }),
    ...(integrations.stripeActions ? { stripe: integrations.stripeActions } : {}),
    ...(options.env.CLERK_SECRET_KEY ? { clerk: createFleetClerkActions({ secretKey: options.env.CLERK_SECRET_KEY }) } : {}),
    isStaffCandidate: async (clerkUserId) => {
      if (!internalOrganizationId || !organizations) return false;
      // Read the role only after the refresh settles, as staff authorization does.
      if (!(await organizations.projection.isCurrentMember({ organizationId: internalOrganizationId, actorId: clerkUserId }))) return false;
      const membership = await organizations.repository.getMembership({ organizationId: internalOrganizationId, actorId: clerkUserId });
      return membership?.state === 'active' && (CLERK_DEFAULT_ROLES as readonly string[]).includes(membership.role);
    },
    refundMaxMinor: positiveIntEnv(options.env.FLEET_REFUND_MAX_MINOR, DEFAULT_REFUND_MAX_MINOR),
    refundDailyMaxMinor: positiveIntEnv(options.env.FLEET_REFUND_DAILY_MAX_MINOR, DEFAULT_REFUND_DAILY_MAX_MINOR),
  });
  // Retention (samples and the PII access log) and the action reconciler run
  // on the worker role, independent of metal.
  let retention: FleetMetricsWorker | undefined;
  const workers = { stop: (): void => {}, drain: async (): Promise<void> => {} };
  app.startFleetAdminWorkers = () => {
    retention ??= startFleetRetentionWorker({
      sweep: () => sweepFleetRetention(options.db, new Date()),
      singleton: (key, run) => runAsSingleton(options.db, key, run),
      log: (event, fields) => options.logError(`[fleet-admin] ${event}`, fields),
    });
    const worker = startFleetActionWorker(options.db, actions, options.logError);
    Object.assign(workers, worker);
  };
  app.shutdownFleetAdmin = async () => {
    retention?.stop();
    workers.stop();
    await Promise.all([retention?.drain(), workers.drain()]);
    await integrations.close();
  };
  app.route('/api/admin/fleet', createFleetAdminRoutes({
    auth,
    db: options.db,
    actions,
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
    stripeActions: env.STRIPE_SECRET_KEY ? createStripeActions(new Stripe(env.STRIPE_SECRET_KEY, {
      apiVersion: MATRIX_STRIPE_API_VERSION, typescript: true, timeout: FLEET_EXTERNAL_TIMEOUT_MS,
    })) : undefined,
    close: async () => { await dispatcher?.close(); },
  };
}

function positiveIntEnv(value: string | undefined, fallback: number): number {
  if (value === undefined || !/^\d{1,9}$/.test(value.trim())) return fallback;
  const parsed = Number(value.trim());
  return parsed > 0 ? parsed : fallback;
}

const RECONCILE_INTERVAL_MS = 60_000;
const RECONCILE_PER_PASS = 20;

/**
 * Every minute: finishes interrupted external actions (each under a lease)
 * and expires prepared actions nobody executed. Errors are logged; stop()
 * prevents further passes and drain() waits for the one in flight.
 */
export function startFleetActionWorker(
  db: PlatformDB,
  actions: Pick<FleetActionService, 'reconcileOne'>,
  logError: (context: string, err: unknown) => void,
  intervalMs = RECONCILE_INTERVAL_MS,
  now: () => Date = () => new Date(),
) {
  let stopped = false;
  let inFlight: Promise<void> = Promise.resolve();
  const pass = async () => {
    try {
      for (let i = 0; i < RECONCILE_PER_PASS && !stopped; i += 1) {
        if (!(await actions.reconcileOne())) break;
      }
      await expirePreparedActions(db, now());
      // Comps that ran out queue a suspension for owners still without paid access.
      await suspendExpiredComps(db, now());
      // Comp suspend/resume work that was interrupted, or whose owner's paid access changed since, is repaired.
      await reconcileCompRuntimeActions(db, now());
    } catch (err: unknown) {
      logError('[fleet-admin] action reconcile pass failed', err);
    }
  };
  const timer = setInterval(() => { inFlight = inFlight.then(pass); }, intervalMs);
  timer.unref?.();
  return {
    stop: () => { stopped = true; clearInterval(timer); },
    drain: () => inFlight,
  };
}

/** Stripe calls for money actions; each mutation carries the action id as metadata and an idempotency key. */
export function createStripeActions(stripe: Pick<Stripe, 'charges' | 'refunds' | 'customers'>): FleetStripeActions {
  return {
    async retrieveCharge(chargeId) {
      try {
        const charge = await stripe.charges.retrieve(chargeId);
        return {
          id: charge.id,
          customerId: typeof charge.customer === 'string' ? charge.customer : charge.customer?.id ?? null,
          amountMinor: charge.amount,
          amountRefundedMinor: charge.amount_refunded,
          currency: charge.currency,
          status: charge.status,
          disputed: charge.disputed,
          createdAt: new Date(charge.created * 1000).toISOString(),
        };
      } catch (err: unknown) {
        if ((err as { statusCode?: unknown })?.statusCode === 404) return null;
        throw err;
      }
    },
    async createRefund(input) {
      const refund = await stripeDefinite(() => stripe.refunds.create({
        charge: input.chargeId,
        amount: input.amountMinor,
        reason: input.reason as Stripe.RefundCreateParams.Reason,
        metadata: { matrix_admin_action_id: input.actionId },
      }, { idempotencyKey: input.idempotencyKey }));
      return { id: refund.id, status: stripeRefundStatus(refund.status) };
    },
    async createCredit(input) {
      const txn = await stripeDefinite(() => stripe.customers.createBalanceTransaction(input.customerId, {
        amount: -input.amountMinor,
        currency: input.currency,
        description: 'Matrix: one month added by support',
        metadata: { matrix_admin_action_id: input.actionId },
      }, { idempotencyKey: input.idempotencyKey }));
      return { id: txn.id };
    },
    async findRefund(chargeId, actionId) {
      const page = await stripe.refunds.list({ charge: chargeId, limit: 100 });
      const match = page.data.find((r) => r.metadata?.matrix_admin_action_id === actionId);
      return match ? { id: match.id, status: stripeRefundStatus(match.status) } : null;
    },
    async findCredit(customerId, actionId, since) {
      let startingAfter: string | undefined;
      // At most five pages of 100: credits are rare; past that the outcome stays unknown.
      for (let page = 0; page < 5; page += 1) {
        const list = await stripe.customers.listBalanceTransactions(customerId, {
          limit: 100, ...(startingAfter ? { starting_after: startingAfter } : {}),
        });
        for (const txn of list.data) {
          if (txn.metadata?.matrix_admin_action_id === actionId) return { id: txn.id };
          if (txn.created * 1000 < since.getTime() - 60_000) return null;
        }
        if (!list.has_more || list.data.length === 0) return null;
        startingAfter = list.data.at(-1)!.id;
      }
      return null;
    },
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

/**
 * Stripe refused the request outright (for example the charge is already
 * fully refunded): the action is a final failure, not an unknown outcome.
 * Network errors, timeouts, 409 idempotency conflicts, 429 and 5xx stay
 * unknown so the reconciler reads the outcome back.
 */
export async function stripeDefinite<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err: unknown) {
    const status = (err as { statusCode?: unknown })?.statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500 && status !== 409 && status !== 429) {
      throw new FleetAdminError('conflict', { cause: err });
    }
    throw err;
  }
}

/** Stripe refund statuses; anything unrecognized is treated as still pending, never as success. */
export function stripeRefundStatus(status: string | null | undefined): FleetStripeRefundStatus {
  return status === 'succeeded' || status === 'failed' || status === 'canceled' || status === 'requires_action' ? status : 'pending';
}
