import { isGmailOAuthCallback, isGmailPipedreamCallback } from './integration-public-path.js';
import { loadPilotCohortPolicy } from '@matrix-os/contracts';
import { createPilotCohortAccessGuard, restrictClerkAuthToPilot } from './pilot-cohort-access.js';
import { registerFundedHostConfigRoutes } from "./funded-host-config-registration.js";
import { registerBrowserChatApprovalRoutes } from "./browser-chat-approval-registration.js";
import { createRabbitTemplateSessionRoutes } from './rabbit-template-sessions.js';
import type { BrowserApprovalMachineLookup } from "./browser-approval-machine-lookup.js";
import { createPreviewDriveRoutes, type PreviewDriveIntegration } from './preview-drive-routes.js';
import { createPreviewPairRoutes, type PreviewPairRoutesDeps } from './preview-pair/routes.js';
import { createAccountDeletionRoutes } from './account-deletion/routes.js';
import { recordSiteRecipientLifecycle } from './sites/account-lifecycle.js';
import { terminateEmailClerkSessionForMatrixSignOut } from './sites/email-viewer-sessions.js';
import type { AccountDeletionRuntime } from './account-deletion/wiring.js';
import { createGmailOwnerSessionVerifier, registerInternalIntegrationRoutes } from './internal-integration-route-registration.js';
import { registerGetStartedBotNameRoutes } from './get-started-bot-names.js';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  createPostHogErrorTracker,
  installPostHogHonoErrorTracking,
  isMatrixTelemetryEvent,
  MATRIX_TELEMETRY_EVENTS,
  type MatrixTelemetryEvent,
} from '@matrix-os/observability';
import type Dockerode from 'dockerode';
import { Agent } from 'undici';
import { createCustomerVpsProxyDispatcher } from './customer-vps-dispatcher.js';
import { z } from 'zod/v4';
import {
  type PlatformDB,
  getContainer,
  getContainerByClerkId,
  getActiveUserMachineByHandle,
  getRunningUserMachineByClerkId,
  getRunningUserMachineByHandle,
  listActiveUserMachinesByClerkId,
  listUserMachines,
  listAllUserMachines,
  updateLastActive,
  ensureGuardianState,
  type UserMachineRecord,
} from './db.js';
import type { Orchestrator } from './orchestrator.js';
import { createSocialApi } from './social.js';
import { createStoreApi } from './store-api.js';
import { createStoreAdminRoutes } from './store/routes.js';
import { mountMatrixStore, storeRabbitTemplatePolicy } from './store/mount.js';
import { resolveStoreSigner } from './store/signing.js';
import type { ServerFeatureFlags } from './feature-flags/server-flags.js';
import { createSocialFeedApi } from './social-api.js';
import type { ClerkAuth } from './clerk-auth.js';
import type { MatrixProvisioner } from './matrix-provisioning.js';
import { createFreeTierIdleSleepMinutesResolver } from './free-tier/config.js';
import { createAuthRoutes } from './auth-routes.js';
import { issueSyncJwt, verifySyncJwt } from './sync-jwt.js';
import {
  isAppDomainHost,
  isCodeDomainHost,
} from './ws-upgrade.js';
import {
  buildPlatformVerificationToken,
  timingSafeTokenEquals,
} from './platform-token.js';
import type { CustomerVpsService } from './customer-vps.js';
import { createCustomerVpsRoutes } from './customer-vps-routes.js';
import { CustomerVpsError } from './customer-vps-errors.js';
import {
  buildCustomerVpsProxyUrl,
} from './profile-routing.js';
import { getRuntimeEntitlementDecision, getRuntimeEntitlementDecisionForUser, resolveEffectiveBillingEntitlement, stripeBillingEntitlementsEnabled } from './runtime-entitlement.js';
import { createAccountDeletionMutationGuard } from './account-deletion/integration-admission.js';
import { createAccountDeletionBillingWebhookGuard } from './account-deletion/billing-webhook-guard.js';
import { getAccountDeletionAdmission } from './account-deletion/admission.js';
import { createAccountDeletionGuardedStripeClient } from './account-deletion/billing-admission.js';
import { createBillingRoutes, type BillingTelemetryOptions } from './billing-routes.js';
import { createBillingOffersRoutes } from './lifecycle/offers-route.js';
import { createBillingDetailsRoutes } from './lifecycle/billing-details-route.js';
import type { OwnerPlanSync } from './owner-plan-identity.js';
import { createRedditConversionsClient } from './reddit-conversions.js';
import { createPrebillingProvisioningCoordinator } from './prebilling-provisioning.js';
import { loadPrebillingProvisioningConfig } from './prebilling-provisioning-config.js';
import { createJourneyRoutes, createJourneyUserResolver } from './journey-routes.js';
import { createGuardianInternalRoutes } from './guardian/internal-routes.js';
import { registerGrowthRoutes } from './growth/register.js';
import { academyCertificatesInstalled, createAcademyCertificateRoutes } from './academy/certificate-routes.js';
import { createInternalGrowthClassifier } from './growth/internal-analytics.js';
import { CLAIM_PATH, captureClaimArrival } from './growth/claim-routes.js';
import { createJourneyLoader } from './journey-loader.js';
import { createJourneyProvisioner } from './journey-provisioning.js';
import {
  sanitizeProxyResponseHeaders,
} from './proxy-headers.js';
import { appOrigin } from './origins.js';
import { createComputerHealthReader } from './public-api/computer-health.js';
import {
  createStripeBillingClient,
  createUnavailableStripeBillingClient,
} from './stripe-billing.js';
import type { CustomerVpsObjectStore } from './customer-vps-r2.js';
import { deriveSiteEmailReadiness, registerSiteRoutesIfConfigured } from './sites/registration.js';
import { registerDiscoveryPlatformRoutes } from './discovery/wiring.js';
import { recordPlatformHttpRequest } from './metrics.js';
import {
  createLaunchReadinessService,
  createPlatformLaunchEvidenceLoader,
} from './launch-readiness.js';
import { createLaunchReadinessRoutes } from './launch-readiness-routes.js';
import { mountHostBundleRoutes } from './host-bundle-composition.js';
import { createPrivatePreviewRoutes } from './private-preview-routes.js';
import { createPrivatePreviewAccess } from './private-preview-wiring.js';
import type { PrivatePreviewMembershipCheck } from './private-preview-access.js';
import { createGoldenSnapshotRoutes } from './golden-snapshot-routes.js';
import type { GoldenSnapshotService } from './golden-snapshot-service.js';
import type { GoldenSnapshotRuntimeConfig } from './golden-snapshot-schema.js';
import { createLegacyContainerRoutes } from './legacy-container-routes.js';
import type { FreeTierRuntime } from './free-tier/provision-free-runtime.js';
import { registerFreeTierOperatorRoutes } from './free-tier/invites.js';
import { createAppSessionRoutes } from './app-session-routes.js';
import { createComputerRoutes } from './computer-routes.js';
import { createPlatformPublicApiRoutes } from './public-api/routes.js';
import { registerDevOwnedComputerInventory } from './owned-machines/inventory.js';
import { createApiTokenRoutes, devTokenOwner } from './api-tokens/routes.js';
import { createRevocationPush } from './api-tokens/revocation-push.js';
import { startApiTokenRevocationWorker } from './api-tokens/revocation-queue.js';
import { createApiTokenRepository } from './api-tokens/repository.js';
import { readApiAccessKeys } from './api-tokens/access-keys.js';
import { createPlatformFeatureGate } from './public-api/feature-gate.js';
import { createPlatformMcpRoutes } from './mcp-registration.js';
import type { ExternalCoreMcp } from './mcp-core-tools.js';
import { registerCustomMcpRoutes } from './custom-mcp-route-registration.js';
import { createUnavailableIntegrationRoutes } from './integration-route-fallback.js';
import {
  HANDLE_PATTERN,
  describeError,
  ensureProvisionedPlatformUser,
  isPostgresUniqueViolation,
  logPlatformRouteError,
  requireValidHandle,
} from './platform-route-utils.js';
import {
  fetchDeviceDisplayProfile,
  selectProvisionIdentityForClerkUser,
} from './provisioning-identity.js';
import {
  probeCustomerVpsRelease,
  probeCustomerVpsRuntime,
  createFleetRuntimeProbe,
  releaseVersionFromProbe,
} from './runtime-probes.js';
import { createPlatformMetricsRoutes } from './platform-metrics-routes.js';
import { createPreviewTerminalRunRelay } from './customer-vps-preview-relay.js';
import { createAtsRoutes } from './ats-routes.js';
import { ATS_OPEN_ROLE_SLUGS } from './ats-roles.js';
import type { AtsDB } from './ats-db.js';
import { createCustomerVpsTlsPolicy, resolveCustomerVpsTlsMode } from './customer-vps-tls.js';
import { createCustomerVpsTlsRoutes } from './customer-vps-tls-routes.js';
import {
  APP_SESSION_COOKIE,
  readCookie,
} from './session-cookies.js';
import {
  buildForwardedQueryString,
} from './request-routing.js';
import {
  APP_ASSET_ROUTE_OMITTED_QUERY_PARAMS,
  shouldForwardProxyHeader,
} from './session-routing-proxy.js';
import {
  resolveAppDomainIdentity,
} from './session-routing-identity.js';
import { createSessionRoutingMiddleware } from './session-routing-middleware.js';
import { createMobileActionRelayAdmission } from './mobile-action-relay.js';
import { runtimeProxyBodyLimit } from './runtime-proxy-fetch.js';
import { createPlatformSubstrateRegistry } from './substrates/platform-substrates.js';
import type { SubstrateRegistry } from './substrates/registry.js';
import { proxyLegacyRouteToSubstrate } from './substrates/legacy-proxy-route.js';
import {
  resolveContainerEndpoint,
} from './container-endpoint.js';
import { startPlatformServer } from './platform-startup.js';
import {
  checkCustomerVpsPrimaryStorageEnv,
  checkHomeMirrorS3Env,
  checkHostBundleStorageEnv,
  checkPublicSitesEnv,
  checkUnsafeDefaultSecrets,
  collectTenantPublicTelemetryEnv,
} from './platform-startup-env.js';
import type { PlatformApp } from './platform-app-types.js';
import type { PlatformCollaborationComposition } from './collaboration/wiring.js';
export { escapeInlineScriptJson } from './auth-pages.js';
export { buildPostAuthRedirectPath } from './request-routing.js';
export type { PlatformApp } from './platform-app-types.js';
export {
  checkCustomerVpsPrimaryStorageEnv,
  checkHomeMirrorS3Env,
  checkHostBundleStorageEnv,
  checkPublicSitesEnv,
  checkUnsafeDefaultSecrets,
} from './platform-startup-env.js';
export {
  buildPlatformWebSocketUpgradeHeaders,
  classifySessionRoutedHost,
  classifyWebSocketPath,
  getTrustedSessionRouteHost,
  getTrustedSessionRoutedWebSocketHost,
} from './session-routing-websocket.js';

const PORT = Number(process.env.PLATFORM_PORT ?? 9000);
const PLATFORM_SECRET = process.env.PLATFORM_SECRET ?? '';
const PLATFORM_JWT_SECRET = process.env.PLATFORM_JWT_SECRET ?? '';
const ADMIN_BODY_LIMIT = 64 * 1024;
const PROXY_BODY_LIMIT = 10 * 1024 * 1024;
const PROXY_TIMEOUT_MS = 30_000;
const AUTH_SHELL_PROXY_TIMEOUT_MS = 5_000;
const CODE_SERVER_PORT = Number(process.env.MATRIX_CODE_SERVER_PORT ?? 8787);

// User containers churn frequently, so keep proxy connections short-lived
// instead of letting long-lived pooled upstream state go stale.
const containerProxyDispatcher = new Agent({
  pipelining: 0,
  keepAliveTimeout: 1,
  keepAliveMaxTimeout: 1,
  connections: 64,
});

// Customer VPS origins are stable per machine, so this pool keeps warm TLS
// connections; see customer-vps-dispatcher.ts for the stale-socket policy.
const customerVpsTls = createCustomerVpsTlsPolicy(resolveCustomerVpsTlsMode());
const customerVpsProxyDispatcher = createCustomerVpsProxyDispatcher({ tls: customerVpsTls });
const WS_TOKEN_EXPIRES_IN_SEC = 5 * 60;

const SocialSendBodySchema = z.object({
  text: z.string().min(1).max(10_000),
  from: z.object({
    handle: z.string().regex(HANDLE_PATTERN),
    displayName: z.string().min(1).max(100).optional(),
  }),
});

function logCodeDomainUpstreamFailure(opts: {
  handle: string;
  runtimeSlot?: string | null;
  publicIPv4?: string | null;
  path: string;
  status: number;
}): void {
  console.warn(
    `[platform] code-domain vps upstream 5xx handle=${opts.handle} runtimeSlot=${opts.runtimeSlot ?? 'unknown'} publicIPv4=${opts.publicIPv4 ?? 'unknown'} path=${JSON.stringify(opts.path)} status=${opts.status}`,
  );
}

function bearerTokenEquals(authHeader: string | undefined, expected: string): boolean {
  if (!authHeader?.startsWith('Bearer ')) {
    return false;
  }
  return timingSafeTokenEquals(authHeader.slice(7), expected);
}


function applyNoStoreHeaders(c: import('hono').Context): void {
  c.header('Cache-Control', 'no-store, private');
  c.header('CDN-Cache-Control', 'no-store');
  c.header('Cloudflare-CDN-Cache-Control', 'no-store');
  c.header('Pragma', 'no-cache');
  c.header('Expires', '0');
}

function jsonCustomerVpsError(c: import('hono').Context, err: unknown, context: string) {
  if (err instanceof CustomerVpsError) {
    const status = err.status === 402 ? 402 : err.status === 409 ? 409 : 503;
    const code = err.status === 402
      ? 'billing_required'
      : err.status === 409
        ? 'provisioning_conflict'
        : 'provisioning_failed';
    return c.json({ error: err.publicMessage, code }, status as never);
  }
  if (isPostgresUniqueViolation(err)) {
    return c.json({ error: 'Handle unavailable', code: 'handle_unavailable' }, 409);
  }
  logPlatformRouteError(context, err);
  return c.json({ error: 'Provisioning failed', code: 'provisioning_failed' }, 503);
}

/** The gateway CLI logins and `/api/me` hand out: this platform's own app origin (a preview stays on the preview). */
export function getGatewayUrlForHandle(handle: string): string {
  const safeHandle = requireValidHandle(handle);
  const tmpl = process.env.GATEWAY_URL_TEMPLATE;
  if (tmpl) {
    return tmpl.replace('{handle}', safeHandle);
  }
  return appOrigin();
}

export function createApp(deps: {
  db: PlatformDB;
  atsDb?: AtsDB;
  docker?: Dockerode;
  orchestrator: Orchestrator;
  clerkAuth?: ClerkAuth;
  matrixProvisioner?: MatrixProvisioner;
  platformSecret?: string;
  /** Studio v2 flags for the public API (spec 2773 F1). */
  studioFlags?: ServerFeatureFlags;
  startApiTokenRevocationWorker?: boolean;
  browserApprovalMachineLookup?: BrowserApprovalMachineLookup;
  integrationRoutes?: Hono<any>;
  gmailLaunchRoutes?: Hono<any>;
  internalIntegrationRoutes?: Hono<any>;
  previewDriveIntegration?: PreviewDriveIntegration;
  previewPairs?: PreviewPairRoutesDeps;
  customMcpRoutes?: Hono<any>;
  internalCustomMcpRoutes?: Hono<any>;
  internalCustomMcpApprovalRoutes?: Hono<any>;
  /** Spec 2691: Matrix Core tools for the external `/mcp` endpoint (set once Custom MCP starts). */
  externalCoreMcp?: ExternalCoreMcp;
  /** Organization → Connections admin routes (spec 2691); platform-owned, never proxied to a VPS. */
  orgMcpRoutes?: Hono<any>;
  /** Studio v2 WS-11 Team, org and sharing routes (spec 2789); platform-owned, gated by studio-v2-team-org. */
  teamOrgRoutes?: Hono<any>;
  /** WS-11 org billing webhook branch (D7); null or absent when org billing is not wired. */
  orgBillingWebhook?: Parameters<typeof createBillingRoutes>[0]['orgBillingWebhook'];
  /** Matrix Core repo webhook, admin sync, and VPS tarball routes (spec 2691); platform-owned. */
  assignedComputerRoutes?: Hono<any>;
  coreRepoRoutes?: Hono<any>;
  internalSyncRoutes?: Hono<any>;
  internalFundedAiRuntimeRoutes?: Hono<any>;
  internalFundedAiRelayRoutes?: Hono<any>;
  internalFundedAiOperatorRoutes?: Hono<any>;
  internalSpeechRuntimeRoutes?: Hono<any>;
  whatsappRoutes?: Hono<any>;
  fundedAiRepository?: import('./ai-funded-policy-repository.js').AiFundedPolicyRepository;
  fundedModelProbes?: import('./ai-funded-model-probes.js').FundedModelProbeService;
  collaboration?: PlatformCollaborationComposition;
  accountDeletion?: AccountDeletionRuntime;
  slackRoutes?: Hono<any>;
  customerVpsService?: CustomerVpsService;
  activateManagedFeatures?: import('./managed-feature-activation.js').ManagedFeatureActivator;
  activatePreviewRuntimeAccess?: import('./preview-runtime-activation.js').PreviewRuntimeAccessActivator;
  /** Overrides the collaboration organization projection for Private Preview membership. */
  privatePreviewMembership?: PrivatePreviewMembershipCheck;
  goldenSnapshotService?: GoldenSnapshotService;
  goldenSnapshotConfig?: GoldenSnapshotRuntimeConfig;
  customerVpsObjectStore?: CustomerVpsObjectStore;
  hostBundleObjectStore?: CustomerVpsObjectStore;
  sitesObjectStore?: CustomerVpsObjectStore;
  assertPrimaryStorageReady?: (options?: { force?: boolean }) => Promise<void>;
  assertSitesStorageReady?: (options?: { force?: boolean }) => Promise<void>;
  substrateRegistry?: SubstrateRegistry;
  freeTier?: FreeTierRuntime;
  /** Read-only metal capacity for one Studio v2 Builder (spec 2792 LC-3); absent without metal. */
  builderAvailability?: import('./lifecycle/builder-availability.js').BuilderAvailabilityReader;
  /** Server-side PostHog flags (Studio v2 lifecycle switch, spec 2792). */
  flags?: import('./feature-flags/server-flags.js').ServerFeatureFlags;
  /** Writes owners' plans to Clerk metadata and PostHog after entitlement writes commit (ENG-520). */
  ownerPlanSync?: Pick<OwnerPlanSync, 'schedule'>;
  /** Spec 2707: owned machine enrollment, machine and owner routes. */
  computeNetworkRoutes?: Hono;
  ownedMachineRoutes?: Hono;
  ownedSlotActions?: import('./owned-machines/runtime.js').OwnedMachinesRuntime['slotActions'];
  growthFlags?: import('./feature-flags/server-flags.js').ServerFeatureFlags;
  /** PostHog runtime switches (the Store rollout switch reads it). */
  featureFlags?: ServerFeatureFlags;
  growthLegacyPromotion?: import('./ai-funded-policy-routes.js').AiFundedPromotionalGrantConfig;
  env?: NodeJS.ProcessEnv;
}) {
  const { db, docker, orchestrator, matrixProvisioner } = deps;
  const appEnv = deps.env ?? process.env;
  const pilotCohortPolicy = loadPilotCohortPolicy(appEnv);
  if (pilotCohortPolicy.status === 'invalid' || (pilotCohortPolicy.status === 'enabled' && !deps.clerkAuth)) {
    throw new Error('Pilot access configuration unavailable');
  }
  const clerkAuth = restrictClerkAuthToPilot(deps.clerkAuth, pilotCohortPolicy);
  const legacyContainerRoutingEnabled =
    appEnv.MATRIX_LEGACY_CONTAINER_ROUTING_ENABLED === 'true' && !deps.customerVpsService;
  const platformSecret = deps.platformSecret ?? appEnv.PLATFORM_SECRET ?? '';
  const goldenSnapshotOperatorSecret = appEnv.GOLDEN_SNAPSHOT_OPERATOR_SECRET ?? '';
  if (deps.goldenSnapshotService && deps.goldenSnapshotConfig
    && (goldenSnapshotOperatorSecret.length < 16
      || platformSecret.length < 16
      || goldenSnapshotOperatorSecret === platformSecret)) {
    throw new Error('Golden snapshot control-plane credentials are misconfigured');
  }
  const allowHostBundleSyncStoreFallback = appEnv.CUSTOMER_VPS_ENABLED !== 'true';
  const app = new Hono<{
    Variables: {
      platformUserId: string;
      platformHandle: string;
      internalContainerHandle: string;
      internalContainerClerkUserId: string;
    };
  }>() as PlatformApp;
  const posthogErrorTracker = installPostHogHonoErrorTracking(app, {
    service: 'matrix-platform',
  });
  const posthogShutdowns: Array<() => Promise<void>> = [() => posthogErrorTracker.shutdown()];
  const classifyInternalGrowth = createInternalGrowthClassifier(appEnv);
  function capturePlatformEvent(
    event: MatrixTelemetryEvent,
    properties: Record<string, string | number | boolean | null | undefined>,
    options?: { distinctId?: string },
  ): void {
    const distinctId = options?.distinctId ?? 'matrix-platform';
    void classifyInternalGrowth(event, posthogErrorTracker.enabled ? distinctId : undefined).then((internal) => {
      return posthogErrorTracker.captureEvent(event, {
        distinctId,
        properties,
        ...(internal === undefined ? {} : { set: { matrix_internal: internal } }),
      });
    }).catch((err: unknown) => {
      const kind = err instanceof Error ? err.name : typeof err;
      console.warn(`[posthog] Failed to queue platform event ${event}: ${kind}`);
    });
  }
  app.capturePlatformEvent = capturePlatformEvent;
  function captureFunnelEvent(
    event: string,
    options?: BillingTelemetryOptions,
  ): void {
    if (!isMatrixTelemetryEvent(event)) {
      console.warn(`[posthog] Dropping unknown platform funnel event: ${event}`);
      return;
    }
    capturePlatformEvent(event, options?.properties ?? {}, { distinctId: options?.distinctId });
  }

  const BILLING_AUTH_FAILURE_HEADER = 'X-Auth-Failure';
  const BILLING_APP_SESSION_STALE_FAILURE = 'app-session-stale';

  async function resolveBillingClerkUserId(c: Context): Promise<string | null> {
    const authorization = c.req.header('authorization');
    const cookie = c.req.header('cookie');
    const clerkToken = clerkAuth?.extractToken(authorization, cookie);
    const bearerToken = authorization?.startsWith('Bearer ') ? authorization.slice(7) : null;
    const appSessionToken = readCookie(cookie, APP_SESSION_COOKIE);
    if (!clerkToken && !bearerToken && !appSessionToken) return null;

    try {
      if (clerkAuth && clerkToken) {
        const result = await clerkAuth.verify(clerkToken);
        if (result.authenticated && result.userId) return result.userId;
        console.warn('[billing] Clerk verification returned unauthenticated');
      }
    } catch (err: unknown) {
      const kind = err instanceof Error ? err.name : typeof err;
      console.warn(`[billing] Clerk verification failed: ${kind}`);
    }

    const syncJwtToken = bearerToken ?? appSessionToken;
    if (!platformJwtSecret || !syncJwtToken) return null;
    try {
      const claims = await verifySyncJwt(syncJwtToken, { secret: platformJwtSecret });
      return claims.sub;
    } catch (err: unknown) {
      const kind = err instanceof Error ? err.name : typeof err;
      const source = bearerToken ? 'native token' : 'app session token';
      console.warn(`[billing] ${source} verification failed: ${kind}`);
      if (!bearerToken && appSessionToken) {
        c.header(BILLING_AUTH_FAILURE_HEADER, BILLING_APP_SESSION_STALE_FAILURE);
      }
      return null;
    }
  }

  app.use('*', async (c, next) => {
    const started = performance.now();
    let status = 500;
    try {
      await next();
      status = c.res.status;
    } finally {
      if (c.req.path !== '/metrics') {
        recordPlatformHttpRequest({
          method: c.req.method,
          path: c.req.path,
          status,
          durationSeconds: (performance.now() - started) / 1000,
        });
      }
    }
  });

  app.use(CLAIM_PATH, captureClaimArrival());
  app.use('*', createPilotCohortAccessGuard({ policy: pilotCohortPolicy, clerkAuth: deps.clerkAuth,
    jwtSecret: process.env.PLATFORM_JWT_SECRET ?? '' }));

  app.route('/', createAccountDeletionRoutes({service:deps.accountDeletion?.service,
    verify:async(token)=>{const result=await clerkAuth?.verify(token);return result?.authenticated?result.userId??null:null;},
    webhookSecret:appEnv.CLERK_USER_WEBHOOK_SIGNING_SECRET, publishableKey:appEnv.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
    exportData:deps.accountDeletion?.exportData,exportPlatformData:deps.accountDeletion?.exportPlatformData,
    registerAppleAuthorization:deps.accountDeletion?.registerAppleAuthorization,
    recordRecipientLifecycle: appEnv.ACCOUNT_DELETION_SECRET
      ? event => recordSiteRecipientLifecycle(db, { ...event, secret: appEnv.ACCOUNT_DELETION_SECRET })
      : undefined,
    recordSessionTermination: appEnv.ACCOUNT_DELETION_SECRET
      ? sessionId => terminateEmailClerkSessionForMatrixSignOut(db, sessionId,
        appEnv.ACCOUNT_DELETION_SECRET!) : undefined,
    onUserCreated:(id,now)=>ensureGuardianState(db,{clerkUserId:id,now}),
    newRequestsEnabled:appEnv.ACCOUNT_DELETION_ENABLED==='true'}));

  // Health check (unauthenticated)
  app.get('/health', (c) => c.json({ status: 'ok' }));

  // Slack owns signature/runtime/account authentication. Employees may link
  // without a personal computer, so these routes precede tenant routing.
  if (deps.slackRoutes) app.route('/', deps.slackRoutes);

  const platformMetricsRoutes = createPlatformMetricsRoutes({
    db,
    customerVpsEnabled: Boolean(deps.customerVpsService),
    probeRuntime: (machine) => probeCustomerVpsRuntime(machine, platformSecret, customerVpsProxyDispatcher),
    logRouteError: logPlatformRouteError,
  });

  // Matrix well-known endpoints (unauthenticated, required for federation)
  const matrixServer = process.env.MATRIX_SERVER ?? 'matrix-os.com';
  const matrixHomeserverUrl = process.env.MATRIX_HOMESERVER_URL ?? 'https://matrix-os.com';

  app.get('/.well-known/matrix/server', (c) =>
    c.json({ 'm.server': matrixServer }),
  );
  app.get('/.well-known/matrix/client', (c) =>
    c.json({ 'm.homeserver': { base_url: matrixHomeserverUrl } }),
  );

  app.route('/', platformMetricsRoutes.routes);

  if (deps.goldenSnapshotService && deps.goldenSnapshotConfig) {
    app.route('/system-bundles', createGoldenSnapshotRoutes({
      db,
      service: deps.goldenSnapshotService,
      config: deps.goldenSnapshotConfig,
      platformSecret,
      operatorSecret: goldenSnapshotOperatorSecret,
    }));
  }
  mountHostBundleRoutes(app, {
    db,
    platformSecret,
    adminBodyLimit: ADMIN_BODY_LIMIT,
    getHostBundleObjectStore: () => deps.hostBundleObjectStore ?? (allowHostBundleSyncStoreFallback ? deps.customerVpsObjectStore : undefined),
    capturePlatformEvent,
    logRouteError: logPlatformRouteError,
    goldenSnapshotCompatibility: deps.goldenSnapshotConfig?.compatibility,
    goldenSnapshotFreshnessMaxAgeMs: deps.goldenSnapshotConfig?.freshnessMaxAgeMs,
  });

  // OAuth 2.0 Device Flow (RFC 8628) -- mounted before any host-based routing
  // so the CLI's poll/code endpoints work regardless of which subdomain hits
  // the platform. Public endpoints; admin Bearer middleware below skips them.
  const platformJwtSecret = process.env.PLATFORM_JWT_SECRET ?? '';
  if (platformJwtSecret) {
    const deviceAuthPublicUrl =
      appEnv.NEXT_PUBLIC_MATRIX_APP_URL ??
      appEnv.PLATFORM_PUBLIC_URL ??
      `http://localhost:${appEnv.PLATFORM_PORT ?? 9000}`;
    app.route(
      '/',
      createAuthRoutes({
        db,
        flags: deps.flags,
        clerkAuth,
        pilotCohortPolicy,
        jwtSecret: platformJwtSecret,
        supportIdentitySecret: appEnv.POSTHOG_CONVERSATIONS_IDENTITY_SECRET,
        platformUrl: deviceAuthPublicUrl,
        gatewayUrlForHandle: getGatewayUrlForHandle,
        ignoreLegacyContainers: Boolean(deps.customerVpsService),
        ownHostSetup: Boolean(deps.ownedMachineRoutes),
        fetchUserProfile: (clerkUserId) => fetchDeviceDisplayProfile(clerkUserId, process.env),
        captureEvent: (event, properties) => {
          capturePlatformEvent(MATRIX_TELEMETRY_EVENTS.CLI_COMMAND_RUN, {
            auth_event: event,
            ...properties,
          });
        },
      }),
    );
  }

  if (deps.whatsappRoutes) app.route('/', deps.whatsappRoutes);
  app.route('/', createPlatformMcpRoutes({ db, env: appEnv, coreMcp: () => deps.externalCoreMcp }));
  app.route('/', createPreviewPairRoutes({ ...deps.previewPairs,
    enabled: (appEnv.MATRIX_PREVIEW_PAIR_ENABLED === 'true' || appEnv.MATRIX_PREVIEW_PAIR_MAINTENANCE_ENABLED === 'true')
      && deps.previewPairs?.enabled === true }));
  app.route('/', createComputerRoutes({
    db,
    clerkAuth,
    appEnv,
    platformJwtSecret,
    legacyContainerRoutingEnabled,
    applyNoStoreHeaders,
    logRouteError: logPlatformRouteError,
    getGatewayUrlForHandle,
  }));
  const studioGate = createPlatformFeatureGate({ ...(deps.studioFlags ? { flags: deps.studioFlags } : {}), env: appEnv });
  const apiAccessKeys = readApiAccessKeys(appEnv, (err) => logPlatformRouteError('API signing key', err));
  const substrates = deps.substrateRegistry ?? createPlatformSubstrateRegistry(db, appEnv);
  if (deps.startApiTokenRevocationWorker) {
    app.shutdownApiTokenRevocations = startApiTokenRevocationWorker({
      db, log: (event, details) => console.warn(`[api-tokens] ${event}`, details), push: createRevocationPush({
        platformSecret, substrates, fetchDispatcher: customerVpsProxyDispatcher,
        computersOf: (owner) => listActiveUserMachinesByClerkId(db, owner),
      }),
    });
  }
  const apiTokenRepository = createApiTokenRepository(db);
  app.route('/', createPlatformPublicApiRoutes({ db, clerkAuth, apiAccessKeys, platformJwtSecret, platformSecret, legacyContainerRoutingEnabled,
    computerHealth: createComputerHealthReader(db, { platformSecret, substrates, fetchDispatcher: customerVpsProxyDispatcher }),
    appOrigin: appOrigin(appEnv), ownedSlotActions: deps.ownedSlotActions, gate: studioGate, logRouteError: logPlatformRouteError,
    workerChannel: { substrates, fetchDispatcher: customerVpsProxyDispatcher },
    apiTokens: {
      list: (owner) => apiTokenRepository.list(owner),
      revoke: async (owner, tokenId) => {
        const result = await apiTokenRepository.revoke(owner, tokenId, 'token');
        return result === 'not_found' ? 'not_found' : 'revoked';
      },
    } }));
  app.route('/', createApiTokenRoutes({ db, clerkAuth, apiAccessKeys, platformJwtSecret, legacyContainerRoutingEnabled, gate: studioGate, logRouteError: logPlatformRouteError,
    edgeSecret: appEnv.EDGE_ROUTER_SECRET,
    ...(devTokenOwner(appEnv) ? { devOwner: devTokenOwner(appEnv)! } : {}) }));
  if (deps.computeNetworkRoutes) app.route('/', deps.computeNetworkRoutes);
  if (deps.ownedMachineRoutes) app.route('/', deps.ownedMachineRoutes);
  else {
    const owner = devTokenOwner(appEnv);
    if (owner && clerkAuth && appEnv.CLERK_JWT_KEY?.trim() && !appEnv.CLERK_SECRET_KEY) {
      registerDevOwnedComputerInventory(app, { db, owner, clerkAuth, noStore: applyNoStoreHeaders, log: logPlatformRouteError });
    }
    app.on(['GET', 'PUT'], '/api/auth/workspace-host', c => c.json({ error: 'Owned computers unavailable' }, 404));
  }

  const prebilling = deps.customerVpsService
    ? createPrebillingProvisioningCoordinator({
        db,
        config: loadPrebillingProvisioningConfig(appEnv),
        customerVpsService: deps.customerVpsService,
        resolveIdentity: (clerkUserId) => selectProvisionIdentityForClerkUser(db, clerkUserId, appEnv),
        onProvisioned: async (provisioned) => ensureProvisionedPlatformUser(db, {
          clerkUserId: provisioned.clerkUserId,
          handle: provisioned.handle,
          displayName: provisioned.displayName,
          email: provisioned.email,
          runtimeId: `vps:${provisioned.machineId}`,
        }),
      })
    : undefined;
  if (prebilling) {
    deps.customerVpsService?.setPrebillingFallbackReconciler?.(
      () => prebilling.reconcilePreparations(),
    );
  }

  app.route('/', createAppSessionRoutes({
    db,
    clerkAuth,
    customerVpsService: deps.customerVpsService,
    resumePrebillingPreparation: prebilling
      ? (input) => prebilling.resumePreparation(input)
      : undefined,
    matrixProvisioner,
    appEnv,
    platformJwtSecret,
    legacyContainerRoutingEnabled,
    logRouteError: logPlatformRouteError,
    applyNoStoreHeaders,
    jsonCustomerVpsError,
    stripeBillingEntitlementsEnabled,
    resolveEffectiveBillingEntitlement,
    selectProvisionIdentityForClerkUser,
    ensureProvisionedPlatformUser,
    resolveAppDomainIdentity,
    getGatewayUrlForHandle,
    freeTier: deps.freeTier,
  }));

  const billingStripe=createAccountDeletionGuardedStripeClient(db, appEnv.STRIPE_SECRET_KEY
    ? createStripeBillingClient({secretKey:appEnv.STRIPE_SECRET_KEY})
    : createUnavailableStripeBillingClient(),appEnv);
  app.use('/billing/webhooks/stripe',createAccountDeletionBillingWebhookGuard({db,stripe:billingStripe,env:appEnv}));
  app.use('/billing/*',async(c,next)=>{
    if(c.req.method!=='POST'||c.req.path==='/billing/webhooks/stripe')return next();
    const owner=await resolveBillingClerkUserId(c);
    if(!owner)return c.json({error:'Unauthorized'},401);
    try{if(!(await getAccountDeletionAdmission(db,owner,appEnv)).newWorkAllowed)return c.json({error:'Billing changes are unavailable while account deletion is pending.'},409);}
    catch(error:unknown){logPlatformRouteError('account-deletion billing admission',error);return c.json({error:'Billing unavailable'},503);}
    await next();
  });
  app.route('/billing', createBillingDetailsRoutes({ db, stripe: billingStripe, env: appEnv, flags: deps.flags, resolveClerkUserId: resolveBillingClerkUserId }));
  app.route('/billing', createBillingOffersRoutes({ env: appEnv, flags: deps.flags, resolveClerkUserId: resolveBillingClerkUserId, freeOfferState: deps.freeTier?.provisioner?.offerState, builderAvailability: deps.builderAvailability }));
  app.route('/billing', createBillingRoutes({
    db,
    stripe:billingStripe,
    env: appEnv,
    flags: deps.flags,
    resolveClerkUserId: resolveBillingClerkUserId,
    captureEvent: captureFunnelEvent,
    ...(deps.ownerPlanSync ? { planSync: deps.ownerPlanSync } : {}),
    redditConversions: createRedditConversionsClient({ env: appEnv }),
    resolveFreePlanEligibility: deps.freeTier?.provisioner?.isEligible,
    builderAvailability: deps.builderAvailability,
    prebilling,
    fundedAiRepository: deps.fundedAiRepository,
    fundedModelProbes: deps.fundedModelProbes,
    ...(deps.orgBillingWebhook ? { orgBillingWebhook: deps.orgBillingWebhook } : {}),
  }));

  // Onboarding journey (spec 092): one server-owned signup-to-ready state every
  // surface renders from. Triggers provisioning through the same building blocks
  // as /api/auth/provision-runtime so billing and identity checks stay identical.
  const provisionRuntimeForJourney = createJourneyProvisioner({
    db,
    appEnv,
    customerVpsService: deps.customerVpsService,
    freeTier: deps.freeTier,
    matrixProvisioner,
    stripeBillingEntitlementsEnabled,
    resolveEffectiveBillingEntitlement,
    selectProvisionIdentityForClerkUser,
    ensureProvisionedPlatformUser,
  });

  const privatePreviewAccess = createPrivatePreviewAccess({
    env: appEnv,
    collaboration: deps.collaboration,
    membershipOverride: deps.privatePreviewMembership,
    logError: logPlatformRouteError,
  });
  const privatePreviewEligibility = privatePreviewAccess.eligibility;
  const journeyAppOrigin = appOrigin(appEnv);
  const resolveJourneyUser = createJourneyUserResolver({
    clerkAuth: clerkAuth ?? undefined,
    syncJwtSecret: platformJwtSecret ?? undefined,
  });
  // One journey configuration for /api/journey and the Guardian API, so both derive the same phase.
  const journeyLoaderConfig = {
    db, appOrigin: journeyAppOrigin, env: appEnv,
    maxProvisionAttempts: Number(appEnv.CUSTOMER_VPS_MAX_PROVISION_ATTEMPTS) || 3,
    settlingWindowMs: Number(appEnv.BILLING_SETTLING_WINDOW_MS) || undefined,
    resolveFreePlanEligibility: deps.freeTier?.provisioner?.isEligible,
  };
  app.route('/', createJourneyRoutes({
    ...journeyLoaderConfig,
    resolveUserId: resolveJourneyUser,
    provisionRuntime: provisionRuntimeForJourney,
    reconcileStaleRuntime: deps.freeTier?.provisioner?.reconcileStaleRuntime,
    resumePrebillingPreparation: prebilling
      ? (input) => prebilling.resumePreparation(input)
      : undefined,
    verifyInternalToken: platformSecret
      ? (handle, token) => timingSafeTokenEquals(token, buildPlatformVerificationToken(handle, platformSecret))
      : undefined,
    resolveHandleOwner: async (handle) => {
      const machine = await getActiveUserMachineByHandle(db, handle);
      return machine?.clerkUserId ?? null;
    },
  }));
  // Central routes answer 503 until GUARDIAN_SERVICE_TOKEN is set; VPS routes use per-handle auth.
  app.route('/', createGuardianInternalRoutes({
    db, serviceToken: appEnv.GUARDIAN_SERVICE_TOKEN, platformSecret, vpsDispatcher: customerVpsProxyDispatcher, substrates,
    loadJourneyState: createJourneyLoader(journeyLoaderConfig),
    verifyInternalToken: platformSecret
      ? (handle, token) => timingSafeTokenEquals(token, buildPlatformVerificationToken(handle, platformSecret))
      : undefined,
    resolveHandleOwner: async (handle) => (await getActiveUserMachineByHandle(db, handle))?.clerkUserId ?? null,
  }));

  if (deps.atsDb) {
    app.route('/', createAtsRoutes({
      db: deps.atsDb,
      ingestSecret: appEnv.ATS_INGEST_SECRET ?? '',
      adminSecret: appEnv.ATS_ADMIN_SECRET ?? '',
      mailSecret: appEnv.ATS_MAIL_INGEST_SECRET ?? '',
      allowedRoleSlugs: ATS_OPEN_ROLE_SLUGS,
      bookingBaseUrl: appEnv.ATS_BOOKING_BASE_URL,
      publicSiteUrl: appEnv.MATRIX_PUBLIC_SITE_URL ?? 'https://matrix-os.com',
    }));
  }

  // Private Preview routes are platform-owned and must never reach a VPS.
  app.route('/', createPrivatePreviewRoutes({
    db,
    service: deps.customerVpsService,
    resolveActor: resolveJourneyUser,
    internalOrganizationId: privatePreviewAccess.internalOrganizationId,
    isMember: privatePreviewAccess.isMember,
    platformSecret,
    logRouteError: logPlatformRouteError,
  }));

  // Collaboration routes must precede personal session routing so recipients
  // without a provisioned computer reach the owner's registered authority.
  deps.collaboration?.register(app);
  if (deps.orgMcpRoutes) app.route('/', deps.orgMcpRoutes);
  if (deps.teamOrgRoutes) app.route('/', deps.teamOrgRoutes);
  if (deps.assignedComputerRoutes) app.route('/', deps.assignedComputerRoutes);
  if (deps.coreRepoRoutes) app.route('/', deps.coreRepoRoutes);

  registerFundedHostConfigRoutes(app, { db, platformSecret, env: appEnv });
  const browserApprovals = registerBrowserChatApprovalRoutes(app, { platformSecret, env: appEnv, lookup: deps.browserApprovalMachineLookup });
  app.shutdownBrowserApprovals = browserApprovals.close;

  // Runtime speech uses its own runtime-bound credential and must never fall
  // through to Clerk session routing or the tenant proxy.
  if (deps.internalSpeechRuntimeRoutes) {
    app.route('/internal/containers/:handle/speech', deps.internalSpeechRuntimeRoutes);
  }

  // Funded AI control routes authenticate with dedicated runtime, relay, or
  // operator credentials. Mount them before Clerk session routing so those
  // service credentials reach their own guards on app-domain hosts.
  if (deps.internalFundedAiRuntimeRoutes) {
    app.route('/internal/containers/:handle/ai', deps.internalFundedAiRuntimeRoutes);
  }
  if (deps.internalFundedAiRelayRoutes) {
    app.route('/internal/ai/funded', deps.internalFundedAiRelayRoutes);
  }
  if (deps.internalFundedAiOperatorRoutes) {
    app.route('/api/operator/ai/funded', deps.internalFundedAiOperatorRoutes);
  }
  registerFreeTierOperatorRoutes(app, { db, platformSecret, env: appEnv, config: deps.freeTier?.config, releaseHolds: deps.freeTier?.capacity?.releaseInviteHolds });
  registerGrowthRoutes(app, { db, env: appEnv, resolveUserId: resolveJourneyUser, capture: capturePlatformEvent,
    flags: deps.growthFlags, legacyPromotion: deps.growthLegacyPromotion, fundedRepository: deps.fundedAiRepository });
  // WS-18 Academy verify pages: off unless MATRIX_ACADEMY_CERTIFICATES=on AND the owner's studio_v2_academy is on.
  app.route('/', createAcademyCertificateRoutes({
    db, platformSecret, installed: () => academyCertificatesInstalled(appEnv),
    academyOn: async (clerkUserId) => (await studioGate.resolved(clerkUserId)).studio_v2_academy,
  }));

  registerSiteRoutesIfConfigured(app, { db, platformSecret, storage: deps.sitesObjectStore,
    edgeSecret: appEnv.SITES_EDGE_SECRET, edgePreviousSecret: appEnv.SITES_EDGE_SECRET_PREVIOUS,
    dispatcher: customerVpsProxyDispatcher, env: appEnv, captureEvent: capturePlatformEvent,
    clerkAuth: clerkAuth ?? undefined, emailReadiness: deriveSiteEmailReadiness(appEnv, { accountDeletionWired: Boolean(deps.accountDeletion?.service) }),
    substrates: deps.substrateRegistry });
  registerDiscoveryPlatformRoutes(app, { db, platformSecret, env: appEnv, dispatcher: customerVpsProxyDispatcher, ...(deps.substrateRegistry ? { substrates: deps.substrateRegistry } : {}) });

  // Sync object uploads authenticate with their own machine credential and
  // allow up to 100 MiB. Mount them before the generic 10 MiB session-proxy
  // guard so the route-specific limits remain authoritative.
  if (deps.internalSyncRoutes) {
    app.route('/internal/containers/:handle/sync', deps.internalSyncRoutes);
  }
  app.route('/', createRabbitTemplateSessionRoutes({ db, platformSecret }));

  // Matrix Store (spec 2786): mounted before session routing and its 10 MiB guard (see store/mount.ts).
  const storeSigner = resolveStoreSigner(process.env);
  app.shutdownStore = mountMatrixStore(app, {
    db, edgeSecret: appEnv.EDGE_ROUTER_SECRET, platformSecret, sitesObjectStore: deps.sitesObjectStore,
    env: appEnv, signer: storeSigner, featureFlags: deps.featureFlags,
    rabbitTemplates: storeRabbitTemplatePolicy(clerkAuth ?? undefined, deps.collaboration, Boolean(deps.teamOrgRoutes), appEnv),
  });

  // Session-based routing:
  // - app.matrix-os.com -> Clerk session -> Matrix OS shell/gateway
  // - code.matrix-os.com -> Clerk session -> code-server on the user's VPS
  // A ten-minute dictation and a document save are larger than the general limit; only their exact paths get more.
  // The credential-less push-action relay gets less: a per-source limit and 1 KiB, before any lookup or buffering.
  app.use('*', createMobileActionRelayAdmission({ edgeSecret: appEnv.EDGE_ROUTER_SECRET }), runtimeProxyBodyLimit(PROXY_BODY_LIMIT), createSessionRoutingMiddleware({
    db,
    docker,
    orchestrator,
    clerkAuth,
    appEnv,
    browserApprovals,
    apiAccessKeys,
    platformSecret,
    platformJwtSecret,
    legacyContainerRoutingEnabled,
    freePlanAvailable: Boolean(deps.freeTier?.provisioner),
    freeSignupOffer: Boolean(deps.freeTier?.provisioner) && deps.freeTier?.config.inviteRequired === false,
    resolveFreeSleepMinutes: deps.freeTier?.provisioner
      ? createFreeTierIdleSleepMinutesResolver({ env: appEnv, flags: deps.flags })
      : undefined,
    proxyTimeoutMs: PROXY_TIMEOUT_MS,
    authShellProxyTimeoutMs: AUTH_SHELL_PROXY_TIMEOUT_MS,
    codeServerPort: CODE_SERVER_PORT,
    wsTokenExpiresInSec: WS_TOKEN_EXPIRES_IN_SEC,
    containerProxyDispatcher,
    customerVpsProxyDispatcher,
    applyNoStoreHeaders,
    getRuntimeEntitlementDecision,
    getRuntimeEntitlementDecisionForUser,
    getGatewayUrlForHandle,
    logRouteError: logPlatformRouteError,
    substrates,
  }));

  const integrationDeletionGuard=createAccountDeletionMutationGuard({db,env:appEnv,resolveOwner:c=>c.get('platformUserId') as string|undefined});
  app.use('/api/integrations/*',(c,next)=>c.req.path==='/api/integrations/webhook/connected'
    || isGmailOAuthCallback(c.req.method,c.req.path) || isGmailPipedreamCallback(c.req.method,c.req.path)
    || (c.req.method==='GET' && c.req.path==='/api/integrations/available') ? next() : integrationDeletionGuard(c,next));
  app.route('/api/integrations', deps.integrationRoutes ?? createUnavailableIntegrationRoutes());
  if (deps.gmailLaunchRoutes) app.route('/auth', deps.gmailLaunchRoutes);
  app.route('/internal/containers/:handle/preview-drive', createPreviewDriveRoutes({
    db, platformSecret, integration: deps.previewDriveIntegration, env: appEnv,
  }));
  registerCustomMcpRoutes(app, {
    db,
    platformSecret,
    customMcpRoutes: deps.customMcpRoutes,
    internalCustomMcpRoutes: deps.internalCustomMcpRoutes,
    internalCustomMcpApprovalRoutes: deps.internalCustomMcpApprovalRoutes,
    privatePreviewEligibility,
  });
  registerInternalIntegrationRoutes(app, {
    db,
    platformSecret,
    internalIntegrationRoutes: deps.internalIntegrationRoutes,
    verifyGmailOwnerSession: createGmailOwnerSessionVerifier(clerkAuth, platformJwtSecret),
    privatePreviewEligibility,
  });
  registerGetStartedBotNameRoutes(app, { db, platformSecret, env: appEnv });
  app.get('/vps/releases', async (c) => {
    if (!platformSecret) {
      return c.json({ error: 'VPS tracking not configured' }, 503);
    }
    const auth = c.req.header('authorization');
    const token = auth?.startsWith('Bearer ') ? auth.slice(7) : undefined;
    if (!timingSafeTokenEquals(token, platformSecret)) {
      return c.json({ error: 'Unauthorized' }, 401);
    }
    const machines = await listUserMachines(db);
    const rows = await Promise.all(machines.map(async (machine) => {
      const probe = machine.status === 'running'
        ? await probeCustomerVpsRelease(machine, platformSecret, { dispatcher: customerVpsProxyDispatcher })
        : { reachable: false, error: 'VPS not running' };
      return {
        machineId: machine.machineId,
        handle: machine.handle,
        status: machine.status,
        publicIPv4: machine.publicIPv4,
        imageVersion: machine.imageVersion,
        lastSeenAt: machine.lastSeenAt,
        provisionedAt: machine.provisionedAt,
        release: probe,
      };
    }));
    return c.json({
      generatedAt: new Date().toISOString(),
      machines: rows,
    });
  });
  if (deps.customerVpsService) {
    // VPS runtimes on their public IPv4; metal previews through the ingress (spec 2712).
    const probeMachineRuntime = createFleetRuntimeProbe({
      db, platformSecret, substrates, dispatcher: customerVpsProxyDispatcher,
    });

    async function probeMachineHealth(machine: { machineId: string; handle: string; publicIPv4: string | null }): Promise<boolean> {
      if (!machine.publicIPv4) return false;
      const token = buildPlatformVerificationToken(machine.handle, platformSecret);
      try {
        const res = await fetch(`https://${machine.publicIPv4}:443/health`, {
          headers: { authorization: `Bearer ${token}` },
          dispatcher: customerVpsProxyDispatcher,
          signal: AbortSignal.timeout(8_000),
        } as RequestInit & { dispatcher: Agent });
        return res.ok;
      } catch (err: unknown) {
        console.warn(`[fleet-probe] health check failed for ${machine.handle}:`, err instanceof Error ? err.message : String(err));
        return false;
      }
    }

    app.route('/vps', createCustomerVpsTlsRoutes({ db, platformSecret }));
    app.route('/vps', createCustomerVpsRoutes({
      service: deps.customerVpsService,
      activateManagedFeatures: deps.activateManagedFeatures,
      activatePreviewRuntimeAccess: deps.activatePreviewRuntimeAccess,
      platformSecret,
      supportPublicKey: appEnv.MATRIX_SUPPORT_SSH_PUBLIC_KEY,
      goldenSnapshotOperatorSecret,
      probeMachineHealth,
      probeMachineRuntime,
      relayPreviewTerminalRun: createPreviewTerminalRunRelay({ db, platformSecret, substrates }),
      recordRuntimeMetrics: platformMetricsRoutes.recordRuntimeMetrics,
      captureEvent: captureFunnelEvent,
      assertPrimaryStorageReady: deps.assertPrimaryStorageReady,
      assertSitesStorageReady: deps.assertSitesStorageReady,
    }));
  }

  app.route('/api/operator', createLaunchReadinessRoutes({
    service: createLaunchReadinessService({
      loadEvidence: createPlatformLaunchEvidenceLoader({ db, env: appEnv }),
    }),
    platformSecret,
  }));

  // Auth middleware for admin API routes below
  app.use('*', async (c, next) => {
    if (c.req.path === '/health') return next();
    if (c.req.path === '/metrics') return next();
    if (c.req.path.endsWith('/self-upgrade') && c.req.method === 'POST') return next();
    if (!platformSecret) {
      return c.json({ error: 'Platform admin not configured' }, 503);
    }
    const auth = c.req.header('authorization');
    if (!bearerTokenEquals(auth, platformSecret)) {
      return c.json({ error: 'Unauthorized' }, 401);
    }
    return next();
  });

  app.route('/', createLegacyContainerRoutes({
    db,
    orchestrator,
    customerVpsService: deps.customerVpsService,
    matrixProvisioner,
    platformSecret,
    adminBodyLimit: ADMIN_BODY_LIMIT,
    logRouteError: logPlatformRouteError,
  }));

  // --- Store API (public, no auth) ---

  app.route('/api/store', createStoreApi(db));
  app.route('/admin/store', createStoreAdminRoutes({ db, signer: storeSigner }));

  // --- Social Feed API (public) ---

  const socialFeedApi = createSocialFeedApi(db);
  posthogShutdowns.push(() => socialFeedApi.shutdownPostHog());
  app.route('/api/social', socialFeedApi);

  // --- Social API (legacy: container-level profiles/messaging) ---

  const social = createSocialApi(db);

  app.get('/social/users', async (c) => {
    return c.json(await social.listUsers());
  });

  app.get('/social/profiles/:handle', async (c) => {
    const profile = await social.getProfile(c.req.param('handle'));
    if (!profile) return c.json({ error: 'Not found' }, 404);
    return c.json(profile);
  });

  app.get('/social/profiles/:handle/ai', async (c) => {
    const profile = await social.getAiProfile(c.req.param('handle'));
    if (!profile) return c.json({ error: 'Not found' }, 404);
    return c.json(profile);
  });

  app.post('/social/send/:handle', bodyLimit({ maxSize: ADMIN_BODY_LIMIT }), async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch (e: unknown) {
      logPlatformRouteError('/social/send/:handle parse', e);
      return c.json({ error: 'Invalid JSON' }, 400);
    }
    const parsed = SocialSendBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Validation error' }, 400);
    }

    const { text, from } = parsed.data;
    try {
      const result = await social.sendMessage(c.req.param('handle'), text, from);
      return c.json(result);
    } catch (e: unknown) {
      logPlatformRouteError('/social/send/:handle', e);
      return c.json({ error: 'Message delivery failed' }, 404);
    }
  });

  // --- Subdomain proxy ---

  app.all('/proxy/:handle/*', bodyLimit({ maxSize: PROXY_BODY_LIMIT }), async (c) => {
    const handle = c.req.param('handle');
    if (!HANDLE_PATTERN.test(handle)) {
      return c.json({ error: 'Invalid handle' }, 400);
    }
    const path = c.req.path.replace(`/proxy/${handle}`, '') || '/';
    const qs = buildForwardedQueryString(c.req.url, APP_ASSET_ROUTE_OMITTED_QUERY_PARAMS);
    const runningMachine = await getRunningUserMachineByHandle(db, handle);
    // Platform-secret callers are not the owner, so they reach an on-demand runtime only while it is routable.
    if (runningMachine && runningMachine.substrate !== 'vps') {
      return proxyLegacyRouteToSubstrate(c, { db, substrates, machine: runningMachine, path, queryString: qs,
        vpsDispatcher: customerVpsProxyDispatcher, logRouteError: logPlatformRouteError });
    }
    if (runningMachine) {
      const targetUrl = buildCustomerVpsProxyUrl(runningMachine, path, qs);
      if (!targetUrl) {
        return c.json({ error: 'VPS unreachable' }, 502);
      }
      try {
        const headers = new Headers();
        const originalHost = c.req.header('host') ?? `${handle}.matrix-os.com`;
        for (const [key, value] of Object.entries(c.req.header())) {
          if (shouldForwardProxyHeader(key, value)) headers.set(key, value);
        }
        headers.set('host', `${handle}.matrix-os.com`);
        headers.set('x-forwarded-host', originalHost);
        headers.set('x-forwarded-proto', 'https');
        headers.set('accept-encoding', 'identity');

        const upstream = await fetch(targetUrl, {
          method: c.req.method,
          headers,
          redirect: 'manual',
          signal: AbortSignal.timeout(30_000),
          body: ['GET', 'HEAD'].includes(c.req.method) ? undefined : await c.req.blob(),
          dispatcher: customerVpsProxyDispatcher,
        } as RequestInit & { dispatcher: Agent });

        return new Response(upstream.body, {
          status: upstream.status,
          headers: sanitizeProxyResponseHeaders(upstream.headers),
        });
      } catch (err: unknown) {
        logPlatformRouteError('/proxy/:handle/* vps', err);
        return c.json({ error: 'VPS unreachable' }, 502);
      }
    }

    if (!legacyContainerRoutingEnabled) {
      return c.json({ error: 'Matrix computer unavailable' }, 404);
    }

    const record = await getContainer(db, handle);
    if (!record) return c.json({ error: 'Unknown handle' }, 404);

    if (record.status === 'stopped') {
      try {
        await orchestrator.start(handle);
      } catch (err: unknown) {
        logPlatformRouteError('/proxy/:handle/* start', err);
        return c.json({ error: 'Failed to wake container' }, 503);
      }
    }

    await updateLastActive(db, handle);

    const targetUrl = `http://matrixos-${handle}:3000${path}`;

    try {
      const headers = new Headers();
      const originalHost = c.req.header('host') ?? '';
      for (const [key, value] of Object.entries(c.req.header())) {
        if (shouldForwardProxyHeader(key, value)) headers.set(key, value);
      }
      headers.set('x-forwarded-host', originalHost);
      headers.set('x-forwarded-proto', 'https');
      headers.set('accept-encoding', 'identity');

      const upstream = await fetch(targetUrl, {
        method: c.req.method,
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(30_000),
        body: ['GET', 'HEAD'].includes(c.req.method) ? undefined : await c.req.blob(),
      });

      return new Response(upstream.body, {
        status: upstream.status,
        headers: sanitizeProxyResponseHeaders(upstream.headers),
      });
    } catch (err: unknown) {
      logPlatformRouteError('/proxy/:handle/*', err);
      return c.json({ error: 'Container unreachable' }, 502);
    }
  });

  app.shutdownPostHog = async () => {
    await Promise.allSettled(posthogShutdowns.map((shutdownPostHog) => shutdownPostHog()));
  };

  return app;
}

// Start server when run directly
if (process.argv[1]?.endsWith('main.ts') || process.argv[1]?.endsWith('main.js')) {
  await startPlatformServer({
    port: PORT,
    platformSecret: PLATFORM_SECRET,
    platformJwtSecret: PLATFORM_JWT_SECRET,
    codeServerPort: CODE_SERVER_PORT,
    containerProxyDispatcher,
    customerVpsProxyDispatcher,
    customerVpsTls,
    createApp,
    checkUnsafeDefaultSecrets,
    checkCustomerVpsPrimaryStorageEnv,
    checkHomeMirrorS3Env,
    checkHostBundleStorageEnv,
    checkPublicSitesEnv,
    collectTenantPublicTelemetryEnv,
    stripeBillingEntitlementsEnabled,
    resolveEffectiveBillingEntitlement,
    getRuntimeEntitlementDecision,
    getRuntimeEntitlementDecisionForUser,
  });
}
