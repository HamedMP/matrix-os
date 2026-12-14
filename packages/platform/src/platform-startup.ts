import { assignedComputerRoutes } from "./assigned-computer-startup.js";
import { registerGrowthWorkers } from './growth/register.js';
import { startPlatformExternalActionSweep } from './public-api/external-action-log.js';
import { registerMcpServerOperations, type McpBrokerServer, type RevisionedMcpDiagnostics } from './public-api/mcp-servers.js';
import { claimPlatformOperationHandlers } from './public-api/operation-handlers.js';
import { startStudioRail } from './studio-rail/startup.js';
import { startStudioUi } from './studio-ui/startup.js';
import { startStudioSpaces } from './studio-spaces/startup.js';
import { startStudioAttention, startStudioAttentionSweep } from './studio-attention/startup.js';
import { startComputerIdentities } from './computer-identities/startup.js';
import { createGoogleQualifiedPlatformRuntime } from './google-qualified-startup.js';
import { loadNativeMobileTarget, type NativeMobileTarget } from '@matrix-os/contracts';
import type { ManagedGoogleRouteResolveRequest, GoogleQualifiedFundedRoute } from '@matrix-os/contracts';
import { loadGmailPipedreamAttemptConfig } from "./gmail-pipedream-attempt-config.js";
import { createConfiguredPlatformGmail, initializeOwnedIntegrationDb, requiresPlatformGmailRuntime } from './native-gmail-startup.js';
import { parseIsolatedChatEnvelope } from "@matrix-os/contracts";
import { z } from 'zod/v4';
import { createAccountDeletionMutationGuard } from './account-deletion/integration-admission.js';
import { createConfiguredAccountDeletionRuntime } from './account-deletion/wiring.js';
import type { AccountDeletionAdapterOptions } from './account-deletion/adapters.js';
import { serve } from '@hono/node-server';
import { configureEdgeRequestDeadlines } from '@matrix-os/contracts/http-request-deadlines';
import {
  createPostHogErrorTracker,
  installPostHogProcessErrorTracking,
  type MatrixTelemetryEvent,
} from '@matrix-os/observability';
import { Hono, type Context } from 'hono';
import type { Server } from 'node:http';
import type Dockerode from 'dockerode';
import type { Agent } from 'undici';
import {
  createWorkerHealthApp, platformRole, refuseAllWebSocketUpgrades,
  shouldEnableMetalBackgroundWorkers, shouldEnablePlatformBackgroundWorkers,
} from './platform-worker-mode.js';
import { resolvePlatformObjectStorage } from './object-storage-config.js';
import { resolveSitesObjectStorage } from './sites/storage-config.js';
import { createPlatformStartupWorkerCleanup, runPlatformStartupWithCleanup } from './platform-startup-cleanup.js';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  createPlatformDb,
  getContainer,
  getRunningUserMachineByHandle,
  listContainers,
  listPlatformUsersByClerkIds,
  updateContainerStatus,
  type PlatformDB,
} from './db.js';
import { createAtsDb, resolveAtsDatabaseUrl, type AtsDB } from './ats-db.js';
import { startAtsBackgroundWorker } from './ats-background-worker.js';
import { startGooglePurchaseWorker } from './billing/google-purchases.js';
import { createFreeOwnerBillingRuntime } from './free-tier/free-owner-billing.js';
import type { Orchestrator } from './orchestrator.js';
import type { ClerkAuth } from './clerk-auth.js';
import {
  createClerkAuth,
  createClerkSessionRevoker,
  resolveClerkVerificationConfig,
} from './clerk-auth.js';
import type { MatrixProvisioner } from './matrix-provisioning.js';
import type { CustomerVpsService } from './customer-vps.js';
import type { CustomerVpsServiceDeps } from './customer-vps-types.js';
import { createCustomerVpsStartupDependencies } from './customer-vps-startup-deps.js';
import { createConfiguredPreviewPairRuntime } from './preview-pair/startup.js';
import type { PreviewPairRoutesDeps } from './preview-pair/routes.js';
import type { GoldenSnapshotService } from './golden-snapshot-service.js';
import type { GoldenSnapshotRuntimeConfig } from './golden-snapshot-schema.js';
import type { CustomerVpsObjectStore } from './customer-vps-r2.js';
import type { EntitlementAccessDecision } from './profile-routing.js';
import type { BillingEntitlement } from './billing.js';
import type { PlatformApp } from './platform-app-types.js';
import { shutdownPlatformApp } from './shutdown-platform-app.js';
import { createPlatformSubstrateRegistry } from './substrates/platform-substrates.js';
import type { SubstrateRegistry } from './substrates/registry.js';
import { createConfiguredMetalRuntime } from './substrates/metal-runtime.js';
import { builderRetryThroughService } from './substrates/metal-paid-builder.js';
import { loadConfiguredFreeTier } from './free-tier/config.js';
import { createServerFeatureFlags } from './feature-flags/server-flags.js';
import { createFreeTierRuntime, type FreeTierRuntime } from './free-tier/provision-free-runtime.js';
import { createOwnerTelemetryRuntime } from './owner-telemetry-runtime.js';
import { closeUpstreamDispatchers } from './substrates/upstream-transport.js';
import {
  PlatformStartupConfigError,
  loadPlatformRuntimeConfig,
} from './runtime-mode.js';
import { resolvePlatformIntegrationConfig } from './integration-config.js';
import { createInternalCustomMcpApprovalRouteOptions } from './custom-mcp-approval-route-options.js';
import { createPreviewDriveIntegration } from './preview-drive-integration.js';
import { createPreviewDriveStore } from './preview-drive-store.js';
import type { PreviewDriveIntegration } from './preview-drive-routes.js';
import { createCustomMcpProjection } from './custom-mcp-projection.js';
import { createPlatformCoreMcp, type GatewayCoreConnectedAppsModule, type GatewayCoreToolsModule } from './mcp-usage/startup.js';
import type { ExternalCoreMcp } from './mcp-core-tools.js';
import { createPlatformOrgMcp } from './org-mcp/startup.js';
import { createOrgMcpPresetGate } from './org-mcp/preset-gate.js';
import { BOKIO_PRESET } from './bokio-integration.js';
import { createCoreRepoMachineAuthenticator, createPlatformCoreRepo } from './core-repo/startup.js';
import { createJourneyUserResolver } from './journey-routes.js';
import { listActivePrivatePreviewsForOwner } from './database/private-previews.js';
import { createPrivatePreviewAccess } from './private-preview-wiring.js';
import {
  createGranolaPresetBroker,
  type ManagedMcpPresetBroker,
} from './granola-preset-broker.js';
import { MATRIX_OAUTH_CLIENT_METADATA, MATRIX_OAUTH_CLIENT_METADATA_URL } from './oauth-client-metadata.js';
import { createManagedOAuthPresetBroker } from './managed-oauth-preset-broker.js';
import { createManagedPresetRouter } from './managed-preset-router.js';
import { BokioOAuthManager, type BokioCredentialStore, type BokioCredentialCrypto } from './bokio-oauth.js';
import { createBokioPresetBroker } from './bokio-preset-broker.js';
import { createManagedPresetLifecycle } from './managed-preset-lifecycle.js';
import { logPlatformRouteError } from './platform-route-utils.js';
import { CustomerVpsError } from './customer-vps-errors.js';
import {
  runCustomerVpsReconciliationPass,
  startCustomerVpsReconciliationWorker,
  type CustomerVpsReconciliationWorker,
} from './customer-vps-reconciliation-worker.js';
import { createPrivatePreviewSweep } from './private-preview-sweep.js';
import { createFundedHostActivationRoutes, fundedPlatformOrigin } from './funded-host-activation.js';
import { createManagedFeatureActivator, createManagedFeatureReconciliationPass, createManagedFeatureResumeTrigger, type ManagedFeatureActivator, type ManagedFeatureResumeTrigger } from './managed-feature-activation.js';
import { registerPlatformWebSocketUpgradeHandler } from './platform-websocket-upgrade.js';
import type { createCustomerVpsTlsPolicy } from './customer-vps-tls.js';
import { loadCustomerVpsPins } from './database/user-machine-tls.js';
import { createAiFundedPolicyRepository, type AiFundedPolicyRepository } from './ai-funded-policy-repository.js';
import { cleanupExpiredReservations } from './ai-funded-reservation-cleanup.js';
import { createAiFundedReservationCleanupWorker } from './ai-funded-reservation-cleanup-worker.js';
import { createFundedPricingReviewStore } from './funded-pricing-review-store.js';
import { fundedPricingReviewRuntimeConfig } from './funded-pricing-review-runtime.js';
import { startFundedPricingReviewJob } from './funded-pricing-review-job.js';
import { readOfficialFundedPreviewPricing } from './funded-pricing-review-job-sources.js';
import { createFundedPricingReviewLinear } from './funded-pricing-review-linear.js';
import {
  createAiFundedOperatorRoutes,
  createAiFundedRelayRoutes,
  createAiFundedRuntimeRoutes,
  loadAiFundedControlPlaneConfig,
} from './ai-funded-policy-routes.js';
import { loadAiCreditCheckoutConfig } from './ai-credit-checkout.js';
import { createFundedModelProbeService, loadFundedModelProbeLimits, type FundedModelProbeService } from './ai-funded-model-probes.js';
import {
  createAiFundedUpstreamPreferenceRepository,
  loadAiFundedUpstreamPreferenceConfig,
  type AiFundedUpstreamPreferenceRepository,
} from './ai-funded-upstream-preference.js';
import {
  createR2CapabilityGate,
  createStorageGatedHetznerClient,
  type R2CapabilityGate,
} from './r2-capability.js';
import { bootstrapPlatformCollaboration } from './collaboration/bootstrap.js';
import { createTeamOrg } from './team/wiring.js';
import { createOrgAcademy, registerOrgAcademyOperations } from './academy/org-academy.js';
import { createClerkStepUpResolver } from './team/step-up.js';
import { orgBillingStripeOption } from './org-billing/stripe-mode.js';
import { bootstrapPlatformSlack } from './slack-startup.js';
import { startSlackDevCallbackServer } from './slack-dev-callback-startup.js';
import type { PlatformCollaborationComposition } from './collaboration/wiring.js';
import { createOwnerCustomMcpRouteOptions, getCustomMcpProjectionMachine, resolveCustomMcpUserIdForMachine } from './custom-mcp-route-registration.js';
import { createSpeechRuntimeRoutes } from './speech/routes.js';
import {
  PlatformSpeechConfigError,
  loadPlatformSpeechConfig,
} from './speech/config.js';
import { createConfiguredPlatformSpeechService } from './speech/wiring.js';
import { loadPreviewRuntimeAccessConfig } from './preview-runtime-access.js';
import { createPreviewRuntimeAccessActivator, type PreviewRuntimeAccessActivator } from './preview-runtime-activation.js';
import { createConfiguredWhatsAppRuntime } from './whatsapp/startup.js';
import { createAccountDeletionIntegrationWebhookAdmission } from './account-deletion/integration-webhook.js';
import { appOrigin } from './origins.js';
import { createComputeNetworkRuntime } from './compute-nodes/network-runtime.js';
import { lifecycleSwitchOpen } from './lifecycle/feature-gate.js';
import { createOwnedMachinesRuntime, type OwnedMachinesRuntime } from './owned-machines/runtime.js';
import { loadOwnedMachinesConfig } from './owned-machines/config.js';
import { selectProvisionIdentityForClerkUser } from './provisioning-identity.js';
import { createPreviewPairRuntimeOnlyService } from './preview-pair/candidate-runtime.js';
import { createPlatformGoogleCollectionAdmission, type InternalGoogleCollectionAdmission } from './google-collection-admission.js';
import { startGuardianPurgeTimer } from './guardian/purge-timer.js';

interface GatewayPlatformUser {
  id: string;
  clerk_id: string;
  handle: string;
  pipedream_external_id?: string | null;
}

interface GatewayConnectedService {
  id: string;
  service: string;
  account_label: string;
  account_email: string | null;
  status: string;
  pipedream_account_id: string;
}

export function parseGoldenSnapshotReconciliationInterval(raw: string | undefined): number | undefined {
  const value = Number(raw ?? 15_000);
  if (!Number.isSafeInteger(value) || value < 1_000 || value > 3_600_000) return undefined;
  return value;
}

interface GatewayPlatformDb extends BokioCredentialStore {
  listCustomMcpDiagnostics(userId: string): Promise<Map<string, RevisionedMcpDiagnostics>>;
  recordCustomMcpDiagnostics(userId: string, id: string, data: RevisionedMcpDiagnostics): Promise<void>;
  migrate(): Promise<void>;
  destroy(): Promise<void>;
  sweepCustomMcpApprovals(now: Date): Promise<number>;
  getUserByClerkId(clerkId: string): Promise<GatewayPlatformUser | null>;
  getUserById(id: string): Promise<GatewayPlatformUser | null>;
  listConnectedServices(userId: string): Promise<GatewayConnectedService[]>;
  touchServiceUsage(connectionId: string): Promise<void>;
  ensureUser(input: {
    clerkId: string;
    handle: string;
    displayName: string;
    email: string;
    containerId: string;
    pipedreamExternalId?: string;
  }): Promise<GatewayPlatformUser>;
}

interface GatewayCustomMcpModules {
  broker: {
    CustomMcpBroker: new (options: Record<string, unknown>) => {
      sweepPending(): Promise<number>;
      shutdown(): Promise<void>;
      list(userId: string): Promise<McpBrokerServer[]>;
      discover(userId: string, serverId: string): Promise<McpBrokerServer>;
      getPreset(userId: string, presetId: string): Promise<any>;
      ensurePreset(input: { userId: string; presetId: string; name: string; url: string }): Promise<any>;
      activatePreset(input: { userId: string; presetId: string; allowedTools: readonly string[]; requiredTools?: readonly string[]; expectedRevision?: number }): Promise<any>;
      callSelectedTool(input: { userId: string; serverId: string; toolName: string; arguments?: Record<string, unknown>; approvalGranted: boolean }): Promise<unknown>;
      callManagedPresetTool(input: { userId: string; serverId: string; presetId: string; toolName: string; arguments?: Record<string, unknown> }): Promise<unknown>;
      remove(userId: string, serverId: string): Promise<void>;
      removeForAccountDeletion(userId: string, serverId: string): Promise<void>;
    };
  };
  oauth: {
    CustomMcpOAuthManager: new (options: Record<string, unknown>) => {
      start(userId: string, serverId: string, options?: { scopes?: readonly string[] }): Promise<string>;
      complete(state: string, code: string): Promise<{ serverId: string }>;
      resolveAuthorization(userId: string, row: unknown): Promise<string | undefined>;
      revoke(credential: unknown): Promise<void>;
    };
  };
  crypto: BokioCredentialCrypto & { parseCustomMcpEncryptionKey(value?: string): Buffer };
  routes: {
    createCustomMcpRoutes(options: Record<string, unknown>): Hono;
  };
  approvalRoutes: {
    createCustomMcpApprovalRoutes(options: Record<string, unknown>): Hono;
  };
  catalogPresets: {
    RegisteredMcpOAuthClients: { fromEnv(env: NodeJS.ProcessEnv): unknown };
  };
  coreTools: GatewayCoreToolsModule;
}

interface GatewayPlatformDbModule {
  createPlatformDb(databaseUrl: string): GatewayPlatformDb;
}

interface GatewayPipedreamConfig {
  clientId: string;
  clientSecret: string;
  projectId: string;
  environment?: string;
}

interface GatewayPipedreamModule {
  createPipedreamClient(config: GatewayPipedreamConfig): Promise<NonNullable<AccountDeletionAdapterOptions['pipedream']>>;
}

interface GatewayIntegrationRoutesModule {
  createGoogleCollectionAdmissionForPlatform(input: { db: GatewayPlatformDb; machineTokenForHandle(handle: string, context: Context): string }): InternalGoogleCollectionAdmission;
  authorizeInternalJevLabels(c: Context): Promise<boolean>;
  createIntegrationRoutes(opts: {
    nativeMobileTarget?: NativeMobileTarget;
    db: GatewayPlatformDb;
    pipedream: unknown;
    nativeGmail?: unknown;
    pipedreamGmailAttempts?: ReturnType<typeof loadGmailPipedreamAttemptConfig>;
    nativeGmailCleanup?: unknown;
    nativeGmailEligible?: (userId: string) => Promise<boolean>;
    webhookSecret: string;
    resolveUserId: (c: Context) => Promise<string | null>;
    authorizeJevLabelCall?: (c: Context) => Promise<boolean>;
    mcpPresetBroker?: unknown;
    verifiedConnectedWebhook?: ReturnType<typeof createAccountDeletionIntegrationWebhookAdmission>;
    googleCollection?: InternalGoogleCollectionAdmission;
    resolveManagedRoute?: (selector: ManagedGoogleRouteResolveRequest, signal: AbortSignal) => Promise<GoogleQualifiedFundedRoute>;
  }): Hono;
  executeIntegrationAction(opts: {
    pipedream: unknown; externalUserId: string;
    connection: { pipedream_account_id: string };
    def: any; actionDef: any; serviceId: string; actionId: string;
    params: Record<string, unknown>;
  }): Promise<{ data: unknown; summary?: string }>;
}

interface GatewayIntegrationRegistryModule {
  getService(serviceId: string): any;
  getAction(serviceId: string, actionId: string): any;
}

type GatewayR2Client = import("./r2-client.js").R2Client;

interface GatewayR2ClientModule {
  createR2Client(config: import('./r2-client.js').R2ClientConfig): Promise<GatewayR2Client>;
}

type CreatePlatformApp = (deps: {
  flags?: import('./feature-flags/server-flags.js').ServerFeatureFlags;
  accountDeletion?: import('./account-deletion/wiring.js').AccountDeletionRuntime;
  studioFlags?: import('./feature-flags/server-flags.js').ServerFeatureFlags;
  startApiTokenRevocationWorker?: boolean;
  db: PlatformDB;
  atsDb?: AtsDB;
  docker?: Dockerode;
  orchestrator: Orchestrator;
  clerkAuth?: ClerkAuth;
  matrixProvisioner?: MatrixProvisioner;
  integrationRoutes?: Hono<any>;
  gmailLaunchRoutes?: Hono<any>;
  internalIntegrationRoutes?: Hono<any>;
  previewDriveIntegration?: PreviewDriveIntegration;
  customMcpRoutes?: Hono<any>;
  internalCustomMcpRoutes?: Hono<any>;
  internalCustomMcpApprovalRoutes?: Hono<any>;
  externalCoreMcp?: ExternalCoreMcp;
  orgMcpRoutes?: Hono<any>;
  teamOrgRoutes?: Hono<any>;
  orgBillingWebhook?: Parameters<typeof import('./billing-routes.js').createBillingRoutes>[0]['orgBillingWebhook'];
  assignedComputerRoutes?: Hono<any>;
  coreRepoRoutes?: Hono<any>;
  internalSyncRoutes?: Hono<any>;
  internalFundedAiRuntimeRoutes?: Hono<any>;
  internalFundedAiRelayRoutes?: Hono<any>;
  internalFundedAiOperatorRoutes?: Hono<any>;
  internalSpeechRuntimeRoutes?: Hono<any>;
  whatsappRoutes?: Hono<any>;
  fundedAiRepository?: AiFundedPolicyRepository;
  fundedModelProbes?: FundedModelProbeService;
  collaboration?: PlatformCollaborationComposition;
  slackRoutes?: Hono<any>;
  customerVpsService?: CustomerVpsService;
  previewPairs?: PreviewPairRoutesDeps;
  activateManagedFeatures?: ManagedFeatureActivator;
  activatePreviewRuntimeAccess?: PreviewRuntimeAccessActivator;
  goldenSnapshotService?: GoldenSnapshotService;
  goldenSnapshotConfig?: GoldenSnapshotRuntimeConfig;
  customerVpsObjectStore?: CustomerVpsObjectStore;
  hostBundleObjectStore?: CustomerVpsObjectStore;
  sitesObjectStore?: CustomerVpsObjectStore;
  assertPrimaryStorageReady?: (options?: { force?: boolean }) => Promise<void>;
  assertSitesStorageReady?: (options?: { force?: boolean }) => Promise<void>;
  substrateRegistry?: SubstrateRegistry;
  freeTier?: FreeTierRuntime;
  builderAvailability?: import('./lifecycle/builder-availability.js').BuilderAvailabilityReader;
  ownerPlanSync?: Pick<import('./owner-plan-identity.js').OwnerPlanSync, 'schedule'>;
  computeNetworkRoutes?: Hono;
  ownedMachineRoutes?: Hono;
  ownedSlotActions?: OwnedMachinesRuntime['slotActions'];
  growthFlags?: import('./feature-flags/server-flags.js').ServerFeatureFlags;
  featureFlags?: import('./feature-flags/server-flags.js').ServerFeatureFlags;
  growthLegacyPromotion?: import('./ai-funded-policy-routes.js').AiFundedPromotionalGrantConfig;
  env?: NodeJS.ProcessEnv;
}) => PlatformApp;

export interface StartPlatformServerOptions {
  port: number;
  platformSecret: string;
  platformJwtSecret: string;
  codeServerPort: number;
  containerProxyDispatcher: Agent;
  customerVpsProxyDispatcher: Agent;
  customerVpsTls: ReturnType<typeof createCustomerVpsTlsPolicy>;
  createApp: CreatePlatformApp;
  checkUnsafeDefaultSecrets(): string[];
  checkCustomerVpsPrimaryStorageEnv(): string[];
  checkPublicSitesEnv(): string[];
  checkHomeMirrorS3Env(): string[];
  checkHostBundleStorageEnv(): string[];
  collectTenantPublicTelemetryEnv(): string[];
  stripeBillingEntitlementsEnabled(env: NodeJS.ProcessEnv): boolean;
  resolveEffectiveBillingEntitlement(
    db: PlatformDB,
    clerkUserId: string,
    now?: Date,
    runtimeSlot?: string,
    env?: NodeJS.ProcessEnv,
  ): Promise<BillingEntitlement | null>;
  getRuntimeEntitlementDecision(env?: NodeJS.ProcessEnv): EntitlementAccessDecision;
  getRuntimeEntitlementDecisionForUser(
    db: PlatformDB,
    clerkUserId: string,
    env: NodeJS.ProcessEnv,
    runtimeSlot?: string,
    provisioningClass?: string,
  ): Promise<EntitlementAccessDecision>;
}

async function importRuntimeModule<T>(specifier: string): Promise<T> {
  return import(specifier) as Promise<T>;
}

async function loadPlatformClerkAuth(): Promise<ClerkAuth | undefined> {
  const config = resolveClerkVerificationConfig(process.env);
  if (!config) return undefined;
  const { verifyToken } = await import('@clerk/backend');
  return createClerkAuth({
    verifyToken: async (token: string) => {
      const payload = await verifyToken(token, config.verifyTokenOptions);
      return payload as { sub: string; [key: string]: unknown };
    },
    ...(config.sessionRevocationSecret
      ? { revokeSession: createClerkSessionRevoker({ secretKey: config.sessionRevocationSecret }) }
      : {}),
  });
}

async function startPlatformServerWithCleanup(
  opts: StartPlatformServerOptions,
  registerCustomMcpStartupCleanup: (cleanup: () => Promise<void>) => void,
): Promise<void> {
  const nativeMobileTarget = loadNativeMobileTarget(process.env);
  const {
    port,
    platformSecret,
    platformJwtSecret,
    codeServerPort,
    containerProxyDispatcher,
    customerVpsTls,
    customerVpsProxyDispatcher,
    createApp: createPlatformApp,
    checkUnsafeDefaultSecrets,
    checkCustomerVpsPrimaryStorageEnv,
    checkPublicSitesEnv,
    checkHomeMirrorS3Env,
    checkHostBundleStorageEnv,
    collectTenantPublicTelemetryEnv,
    stripeBillingEntitlementsEnabled,
    resolveEffectiveBillingEntitlement,
    getRuntimeEntitlementDecision,
    getRuntimeEntitlementDecisionForUser,
  } = opts;

  let runtimeConfig;
  try {
    runtimeConfig = loadPlatformRuntimeConfig();
  } catch (err: unknown) {
    if (err instanceof PlatformStartupConfigError) {
      console.error(`[platform] ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
  if (runtimeConfig.slackDevCallbackOrigin) {
    await startSlackDevCallbackServer({
      env: process.env,
      origin: runtimeConfig.slackDevCallbackOrigin,
      port,
      databaseUrl: runtimeConfig.platformDatabaseUrl,
      clerkAuth: await loadPlatformClerkAuth(),
      platformSecret,
      customerVpsProxyDispatcher,
      containerProxyDispatcher,
      registerStartupCleanup: registerCustomMcpStartupCleanup,
    });
    return;
  }

  if (checkUnsafeDefaultSecrets().length > 0) {
    process.exit(1);
  }
  if (checkCustomerVpsPrimaryStorageEnv().length > 0) {
    process.exit(1);
  }
  if (checkPublicSitesEnv().length > 0) {
    process.exit(1);
  }
  const backgroundWorkersEnabled = shouldEnablePlatformBackgroundWorkers(process.env);
  // Metal passes run wherever workers run, including a metal-scoped worker.
  const metalWorkersEnabled = shouldEnableMetalBackgroundWorkers(process.env);
  let speechConfig;
  try {
    speechConfig = loadPlatformSpeechConfig(process.env);
    if (speechConfig.enabled && platformSecret.length < 32) throw new PlatformSpeechConfigError();
  } catch (err: unknown) {
    if (err instanceof PlatformSpeechConfigError) {
      console.error(`[platform] ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
  checkHomeMirrorS3Env();
  const hostBundleStorageProblems = checkHostBundleStorageEnv();
  if (hostBundleStorageProblems.length > 0) {
    process.exit(1);
  }

  const atsDatabaseUrl = resolveAtsDatabaseUrl(process.env);
  const db = createPlatformDb(runtimeConfig.platformDatabaseUrl);
  customerVpsTls.bind((host) => loadCustomerVpsPins(db, host));
  let primaryDbClosing: Promise<void> | undefined;
  const closePrimaryDb = () => primaryDbClosing ??= db.destroy();
  registerCustomMcpStartupCleanup(closePrimaryDb);
  await db.ready;
  const releasePlatformOperations = claimPlatformOperationHandlers();
  registerCustomMcpStartupCleanup(releasePlatformOperations);
  startStudioRail(db);
  startStudioUi(db);
  startStudioSpaces(db);
  const studioAttention = startStudioAttention(db);
  startComputerIdentities(db);
  const fundedAiConfig = loadAiFundedControlPlaneConfig({
    ...process.env,
    PLATFORM_SECRET: platformSecret,
  });
  const previewRuntimeAccess = loadPreviewRuntimeAccessConfig({ ...process.env, PLATFORM_SECRET: platformSecret });
  const cloudflareBinding = previewRuntimeAccess.enabled ? previewRuntimeAccess.cloudflareBinding : undefined;
  const pricingRegistryEnabled = process.env.MATRIX_FUNDED_AI_PRICING_REGISTRY_ENABLED === 'true';
  if (cloudflareBinding && (!fundedAiConfig.enabled || !pricingRegistryEnabled)) {
    throw new Error('Cloudflare funded Preview requires the funded control plane and pricing registry');
  }
  const googleQualifiedRuntime = await createGoogleQualifiedPlatformRuntime({ env: process.env, funded: fundedAiConfig,
    connectionString: runtimeConfig.platformDatabaseUrl });
  if (googleQualifiedRuntime) registerCustomMcpStartupCleanup(() => googleQualifiedRuntime.close());
  let internalFundedAiRuntimeRoutes: Hono | undefined;
  let internalFundedAiRelayRoutes: Hono | undefined;
  let internalFundedAiOperatorRoutes: Hono | undefined;
  const speechService = createConfiguredPlatformSpeechService({ db, config: speechConfig, previewRuntimeAccess });
  const internalSpeechRuntimeRoutes = platformSecret.length >= 32
    ? createSpeechRuntimeRoutes({ db, platformSecret,
      ...(previewRuntimeAccess.enabled ? { previewRuntimeSecret: previewRuntimeAccess.runtimeSecret } : {}),
      service: speechService })
    : undefined;
  // Read once at startup: free signup and free funded admission share it.
  const appEnv = process.env;
  const serverFlags = createServerFeatureFlags({ env: appEnv });
  registerCustomMcpStartupCleanup(() => serverFlags.shutdown());
  const freeTierConfig = loadConfiguredFreeTier(appEnv);
  // ENG-520: free plan events and owner plan identity (PostHog person properties, Clerk public metadata).
  // The PostHog client is created on first capture; shutdown drains pending syncs and flushes it.
  const ownerTelemetry = createOwnerTelemetryRuntime({ db, env: appEnv });
  let fundedAiRepository: AiFundedPolicyRepository | undefined;
  let fundedModelProbes: FundedModelProbeService | undefined;
  let fundedUpstreamPreferences: AiFundedUpstreamPreferenceRepository | undefined;
  let pricingJob: ReturnType<typeof startFundedPricingReviewJob> | undefined;
  const pricingJobConfig = fundedPricingReviewRuntimeConfig(process.env, fundedAiConfig.enabled, backgroundWorkersEnabled);
  if (fundedAiConfig.enabled) {
    const pricingStore = createFundedPricingReviewStore(db);
    if (pricingJobConfig) {
      pricingJob = startFundedPricingReviewJob({
        store: pricingStore, linear: createFundedPricingReviewLinear(pricingJobConfig.linear), mode: pricingJobConfig.mode,
        ...(cloudflareBinding ? { readOfficial: readOfficialFundedPreviewPricing } : {}),
      });
      registerCustomMcpStartupCleanup(async () => { await pricingJob?.shutdown(); });
    }
    const upstreamPreferenceConfig = loadAiFundedUpstreamPreferenceConfig(process.env);
    fundedAiRepository = createAiFundedPolicyRepository({
      db,
      credentialHashSecret: fundedAiConfig.credentialHashSecret,
      credentialTtlMs: fundedAiConfig.credentialTtlMs,
      issueCooldownMs: fundedAiConfig.issueCooldownMs,
      policyFreshnessMs: fundedAiConfig.policyFreshnessMs,
      freeFunding: freeTierConfig?.dailyFundedSpendMicrousd === undefined
        ? {} : { dailyFundedSpendMicrousd: freeTierConfig.dailyFundedSpendMicrousd },
      onFreeAllowanceRefused: ownerTelemetry.allowanceExhaustion.refused,
      verifyUpstream: input => fundedUpstreamPreferences?.verifyUpstream(input) ?? Promise.resolve(false),
    });
    const probeLimits = loadFundedModelProbeLimits(process.env);
    fundedModelProbes = createFundedModelProbeService({
      db,
      credentials: fundedAiRepository,
      relayBaseUrl: process.env.MATRIX_FUNDED_AI_RELAY_URL,
      relayControlToken: fundedAiConfig.relayControlToken,
      ...(upstreamPreferenceConfig.enabled
        ? { bedrockModelIds: upstreamPreferenceConfig.bedrockModelIds }
        : {}),
      ...probeLimits,
      cloudflarePreviewEnabled: cloudflareBinding !== undefined,
      ...(pricingRegistryEnabled ? { readPricingReview: async (modelId: string, signal: AbortSignal) => {
        signal.throwIfAborted();
        const review = await pricingStore.readCurrent(modelId);
        signal.throwIfAborted();
        return review;
      } } : {}),
    });
    if (upstreamPreferenceConfig.enabled) {
      fundedUpstreamPreferences = createAiFundedUpstreamPreferenceRepository({
        db,
        config: upstreamPreferenceConfig,
        featureFlags: serverFlags,
        selectionSecret: process.env.AI_FUNDED_UPSTREAM_SELECTION_SECRET ?? "",
        readCachedBedrock: modelId => {
          const deadlineAtMs = Date.now() + 1_500;
          return fundedModelProbes!.readCached!(modelId, {
            upstream: "aws_bedrock",
            signal: AbortSignal.timeout(1_500),
            deadlineAtMs,
          });
        },
      });
    }
    internalFundedAiRuntimeRoutes = createAiFundedRuntimeRoutes({
      db,
      platformSecret: fundedAiConfig.platformSecret,
      ...(previewRuntimeAccess.enabled ? { previewRuntimeSecret: previewRuntimeAccess.runtimeSecret } : {}),
      repository: fundedAiRepository,
      topUpEnabled: loadAiCreditCheckoutConfig(process.env).enabled,
      promotionalGrant: fundedAiConfig.promotionalGrant,
      routeProbes: fundedModelProbes,
      cloudflareBinding,
      ...(googleQualifiedRuntime ? { qualified: googleQualifiedRuntime.service } : {}),
      isolatedChat: parseIsolatedChatEnvelope(process.env.MATRIX_ISOLATED_CHAT_ENVELOPE),
      upstreamPreferences: fundedUpstreamPreferences,
    });
    internalFundedAiRelayRoutes = createAiFundedRelayRoutes({
      ...(googleQualifiedRuntime ? { qualified: googleQualifiedRuntime.service } : {}),
      relayControlToken: fundedAiConfig.relayControlToken,
      repository: fundedAiRepository,
      listPricingReviews: pricingStore.list,
      ...(pricingRegistryEnabled ? { invalidatePricingRoute: fundedModelProbes.invalidateAfterUpstreamFailure } : {}),
      upstreamPreferences: fundedUpstreamPreferences,
    });
    internalFundedAiOperatorRoutes = createAiFundedOperatorRoutes({
      db,
      operatorSecret: fundedAiConfig.platformSecret,
      repository: fundedAiRepository,
      promotionalGrant: fundedAiConfig.promotionalGrant,
    });
    console.log('[platform] Funded AI control plane enabled; relay activation remains disabled');
  }
  const atsDb = atsDatabaseUrl ? createAtsDb(atsDatabaseUrl) : undefined;
  await atsDb?.ready;

  let docker: Dockerode | undefined;
  let orchestrator: Orchestrator;
  if (runtimeConfig.legacyContainerOrchestrationEnabled) {
    const [
      { default: DockerodeCtor },
      { createOrchestrator },
      { createLifecycleManager },
      { createStatsCollector },
    ] = await Promise.all([
      import('dockerode'),
      import('./orchestrator.js'),
      import('./lifecycle.js'),
      import('./stats-collector.js'),
    ]);
    docker = new DockerodeCtor();
    orchestrator = createOrchestrator({
      db,
      docker,
      image: process.env.PLATFORM_IMAGE,
      dataDir: process.env.PLATFORM_DATA_DIR,
      platformSecret,
      publicTelemetryEnv: collectTenantPublicTelemetryEnv(),
      postgresUrl: process.env.POSTGRES_URL,
    });

    const maxRunning = Number(process.env.MAX_RUNNING_CONTAINERS) || 20;
    const lifecycle = createLifecycleManager({ db, orchestrator, maxRunning });
    if (backgroundWorkersEnabled) lifecycle.start();

    const statsCollector = createStatsCollector({
      docker,
      listRunning: () => listContainers(db, 'running'),
      onResolvedContainerId: async (handle, containerId) => {
        await updateContainerStatus(db, handle, 'running', containerId);
      },
    });
    if (backgroundWorkersEnabled) statsCollector.start();
  } else {
    const { createDisabledOrchestrator } = await import('./orchestrator.js');
    orchestrator = createDisabledOrchestrator({
      db,
      image: process.env.PLATFORM_IMAGE ?? 'customer-vps',
    });
    console.log('[platform] Cloud Run mode enabled; legacy Docker container orchestration is disabled');
  }

  const clerkAuth = await loadPlatformClerkAuth();

  const collaboration = await bootstrapPlatformCollaboration({
    env: process.env,
    db,
    platformSecret,
    platformJwtSecret,
    clerkAuth,
    customerVpsProxyDispatcher,
  });
  const privatePreviewAccess = createPrivatePreviewAccess({
    env: process.env, collaboration, logError: logPlatformRouteError,
  });
  // Spec 2691 layer 5: org governance of Matrix Core MCP (call-time policy + Organization → Connections routes).
  const platformOrganizations = 'organizations' in collaboration ? collaboration.organizations : undefined;
  const resolveSessionActor = createJourneyUserResolver({ clerkAuth, syncJwtSecret: platformJwtSecret });
  const orgMcp = await createPlatformOrgMcp({ db: db.kysely as never,
    organizations: platformOrganizations,
    connectionsAvailable: process.env.CUSTOM_MCP_ENABLED === 'true',
    resolveActor: resolveSessionActor });
  const teamOrg = await createTeamOrg({ env: process.env, flags: serverFlags, db: db.kysely as never, startTimers: backgroundWorkersEnabled, organizations: platformOrganizations, resolveActor: resolveSessionActor, ...(clerkAuth ? { resolveStepUp: createClerkStepUpResolver(clerkAuth) } : {}), ...orgBillingStripeOption(process.env), resolveMemberProfiles: async (actorIds) => new Map((await listPlatformUsersByClerkIds(db, actorIds)).map((user) => [user.clerkId, { displayName: user.displayName, emailAddress: user.email }])) });
  // WS-18 Academy for teams (academy.org.* operations, behind studio_v2_academy_teams).
  registerOrgAcademyOperations(createOrgAcademy(db.kysely as never));
  if (teamOrg.orgBilling && platformOrganizations) {
    const billing = teamOrg.orgBilling;
    platformOrganizations.setDeletionBlocker((organizationId) => billing.deletionBlocker(organizationId));
  }
  const slack = await bootstrapPlatformSlack({
    env: process.env, db, platformSecret, platformJwtSecret,
    clerkAuth, collaboration, customerVpsProxyDispatcher,
    startCleanup: backgroundWorkersEnabled, featureFlags: serverFlags,
  });

  let matrixProvisioner: MatrixProvisioner | undefined;
  const homeserverUrl = process.env.MATRIX_HOMESERVER_URL;
  const registrationToken = process.env.MATRIX_REGISTRATION_TOKEN;
  if (homeserverUrl && !registrationToken) {
    console.error('[platform] MATRIX_REGISTRATION_TOKEN is required when MATRIX_HOMESERVER_URL is set');
    process.exit(1);
  }
  if (homeserverUrl) {
    const { createMatrixProvisioner } = await import('./matrix-provisioning.js');
    matrixProvisioner = createMatrixProvisioner({
      db,
      homeserverUrl,
      registrationToken: registrationToken!,
    });
    console.log(`[matrix] Provisioner enabled (${homeserverUrl})`);
  }

  let deletionPipedream: AccountDeletionAdapterOptions['pipedream'];
  let deletionNativeGmail: AccountDeletionAdapterOptions['nativeGmail'];
  let deletionCustomMcp: AccountDeletionAdapterOptions['customMcp'];
  let integrationRoutes: Hono | undefined;
  let gmailLaunchRoutes: Hono | undefined;
  let integrationShutdown: (() => Promise<void>) | undefined;
  let internalIntegrationRoutes: Hono | undefined;
  let previewDriveIntegration: PreviewDriveIntegration | undefined;
  let previewDriveSweepInterval: NodeJS.Timeout | undefined;
  let customMcpRoutes: Hono | undefined;
  let internalCustomMcpRoutes: Hono | undefined;
  let internalCustomMcpApprovalRoutes: Hono | undefined;
  let externalCoreMcp: ExternalCoreMcp | undefined;
  // Spec 2691: Connect Apps reach Matrix Core through the same platform-owned Pipedream client.
  let coreConnectedAppDeps: { db: unknown; pipedream: unknown } | undefined;
  let customMcpSweepInterval: NodeJS.Timeout | undefined;
  let customMcpShutdown: (() => Promise<void>) | undefined;
  let managedMcpPresetBroker: ManagedMcpPresetBroker | undefined;
  const managedMcpPresetProxy = {
    listConnections: (userId: string) => managedMcpPresetBroker?.listConnections(userId) ?? Promise.resolve([]),
    listAvailableActions: (userId: string, serviceId: string) =>
      managedMcpPresetBroker?.listAvailableActions(userId, serviceId) ?? Promise.resolve(null),
    listAvailableActionParams: (userId: string, serviceId: string) =>
      managedMcpPresetBroker?.listAvailableActionParams(userId, serviceId) ?? Promise.resolve(null),
    connect: (userId: string, service: any) => {
      if (!managedMcpPresetBroker) throw new Error('Managed MCP preset broker unavailable');
      return managedMcpPresetBroker.connect(userId, service);
    },
    call: (input: { userId: string; service: any; actionId: string; params?: Record<string, unknown> }) => {
      if (!managedMcpPresetBroker) throw new Error('Managed MCP preset broker unavailable');
      return managedMcpPresetBroker.call(input);
    },
    disconnect: (userId: string, connectionId: string) => managedMcpPresetBroker?.disconnect(userId, connectionId) ?? Promise.resolve(false),
  };
  const pipedreamGmailAttempts = loadGmailPipedreamAttemptConfig(process.env);
  const integrationConfig = resolvePlatformIntegrationConfig(process.env, runtimeConfig.platformDatabaseUrl);
  if ((requiresPlatformGmailRuntime(process.env) || pipedreamGmailAttempts) && !integrationConfig) throw new Error('Gmail integration runtime unavailable');
  if (integrationConfig) {
    const [
      { createIntegrationRoutes, executeIntegrationAction, authorizeInternalJevLabels, createGoogleCollectionAdmissionForPlatform },
      { createPipedreamClient },
      { createPlatformDb: createGatewayPlatformDb },
      { getService, getAction },
    ] = await Promise.all([
      importRuntimeModule<GatewayIntegrationRoutesModule>('../../gateway/dist/integrations/routes.js'),
      importRuntimeModule<GatewayPipedreamModule>('../../gateway/dist/integrations/pipedream.js'),
      importRuntimeModule<GatewayPlatformDbModule>('../../gateway/dist/platform-db.js'),
      importRuntimeModule<GatewayIntegrationRegistryModule>('../../gateway/dist/integrations/registry.js'),
    ]);

    const trustedPlatformDb = await initializeOwnedIntegrationDb({
      create: () => createGatewayPlatformDb(integrationConfig.platformDatabaseUrl),
      registerClose: close => { integrationShutdown = close; registerCustomMcpStartupCleanup(close); },
    });
    const legacyPipedream = await createPipedreamClient({
      clientId: integrationConfig.pipedreamClientId,
      clientSecret: integrationConfig.pipedreamClientSecret,
      projectId: integrationConfig.pipedreamProjectId,
      environment: integrationConfig.pipedreamEnvironment,
    });
    const gmail = await createConfiguredPlatformGmail({ db, integrationDb: trustedPlatformDb, legacy: legacyPipedream,
      env: { ...process.env, MATRIX_NATIVE_MOBILE_TARGET: nativeMobileTarget },
      resolveUserId: async c => resolveIntegrationUserId(c.get('platformUserId') as string | undefined, c.get('platformHandle') as string | undefined) });
    gmailLaunchRoutes = gmail.launchRoutes;
    const pipedream = gmail.client;
    deletionPipedream = legacyPipedream;
    deletionNativeGmail = gmail.cleanup;
    coreConnectedAppDeps = { db: trustedPlatformDb, pipedream: legacyPipedream };
    const verifiedConnectedWebhook=process.env.ACCOUNT_DELETION_SECRET===undefined?undefined:
      createAccountDeletionIntegrationWebhookAdmission({db,pipedream,env:process.env});
    const webhookSecret = integrationConfig.pipedreamWebhookSecret;
    const resolveIntegrationUserId = async (clerkUserId: string | undefined, handle: string | undefined) => {
      if (!clerkUserId) return null;
      const existing = await trustedPlatformDb!.getUserByClerkId(clerkUserId);
      if (existing) return existing.id;
      if (!handle) return null;

      const owner =
        (await getRunningUserMachineByHandle(db, handle)) ??
        (await getContainer(db, handle));
      if (!owner || owner.clerkUserId !== clerkUserId) {
        return null;
      }

      const user = await trustedPlatformDb!.ensureUser({
        clerkId: clerkUserId,
        handle,
        displayName: handle,
        email: `${handle}@matrix-os.local`,
        containerId: `platform:${clerkUserId}`,
      });
      return user.id;
    };

    integrationRoutes = createIntegrationRoutes({
      nativeMobileTarget,
      db: trustedPlatformDb,
      pipedream,
      nativeGmail: gmail.oauth,
      pipedreamGmailAttempts,
      nativeGmailCleanup: gmail.cleanup,
      nativeGmailEligible: gmail.isEligible,
      webhookSecret,
      verifiedConnectedWebhook,
      resolveUserId: async (c) => {
        const clerkUserId = c.get('platformUserId') as string | undefined;
        const handle = c.get('platformHandle') as string | undefined;
        return await resolveIntegrationUserId(clerkUserId, handle);
      },
      ...(process.env.CUSTOM_MCP_ENABLED === 'true' ? { mcpPresetBroker: managedMcpPresetProxy } : {}),
    });
    internalIntegrationRoutes = createIntegrationRoutes({
      nativeMobileTarget,
      ...(googleQualifiedRuntime ? { resolveManagedRoute: googleQualifiedRuntime.resolveManagedRoute } : {}),
      db: trustedPlatformDb,
      googleCollection: createPlatformGoogleCollectionAdmission({ integrationDb: trustedPlatformDb, platformSecret,
        createAdmission: createGoogleCollectionAdmissionForPlatform }),
      pipedream,
      nativeGmail: gmail.oauth,
      pipedreamGmailAttempts,
      nativeGmailCleanup: gmail.cleanup,
      nativeGmailEligible: gmail.isEligible,
      webhookSecret,
      verifiedConnectedWebhook,
      authorizeJevLabelCall: authorizeInternalJevLabels,
      resolveUserId: async (c) => {
        const clerkUserId = c.get('internalContainerClerkUserId') as string | undefined;
        const handle = c.get('internalContainerHandle') as string | undefined;
        return await resolveIntegrationUserId(clerkUserId, handle);
      },
      ...(process.env.CUSTOM_MCP_ENABLED === 'true' ? { mcpPresetBroker: managedMcpPresetProxy } : {}),
    });
    previewDriveIntegration = createPreviewDriveIntegration({
      db: trustedPlatformDb, pipedream,
      resolveUserId: actorId => resolveIntegrationUserId(actorId, undefined),
      getService, getAction, executeAction: executeIntegrationAction,
    });
  }

  // Authorizations are durable across Cloud Run instances; recurring cleanup
  // keeps the control-plane table bounded even after a Preview disappears.
  const previewDriveStore = createPreviewDriveStore(db);
  previewDriveSweepInterval = setInterval(() => {
    void previewDriveStore.sweep().catch(error => {
      console.warn('[preview-drive] Grant cleanup failed', error instanceof Error ? error.name : typeof error);
    });
  }, 5 * 60_000);
  previewDriveSweepInterval.unref();
  const studioAttentionSweepInterval = startStudioAttentionSweep(studioAttention);
  const guardianPurgeInterval = backgroundWorkersEnabled ? startGuardianPurgeTimer(db) : undefined;

  if (process.env.CUSTOM_MCP_ENABLED === 'true') {
    const oauthClientId = process.env.MCP_OAUTH_CLIENT_ID;
    const oauthRedirectUri = process.env.MCP_OAUTH_CALLBACK_URL;
    const encryptionKeyRaw = process.env.MCP_CREDENTIAL_ENCRYPTION_KEY;
    if (!oauthRedirectUri || !platformSecret) {
      throw new Error(
        'Custom MCP requires MCP_OAUTH_CALLBACK_URL and PLATFORM_SECRET',
      );
    }
    if (!encryptionKeyRaw || [
      platformSecret,
      process.env.PIPEDREAM_CLIENT_SECRET,
      process.env.STRIPE_SECRET_KEY,
      process.env.UPGRADE_TOKEN,
      process.env.PLATFORM_JWT_SECRET,
    ].some((secret) => Boolean(secret) && secret === encryptionKeyRaw)) {
      throw new Error('MCP_CREDENTIAL_ENCRYPTION_KEY is required and must not reuse another platform secret');
    }
    const [brokerModule, oauthModule, cryptoModule, routesModule, approvalRoutesModule, dbModule, catalogPresetsModule, coreToolsModule] = await Promise.all([
      importRuntimeModule<GatewayCustomMcpModules['broker']>('../../gateway/dist/integrations/custom-mcp/broker.js'),
      importRuntimeModule<GatewayCustomMcpModules['oauth']>('../../gateway/dist/integrations/custom-mcp/oauth.js'),
      importRuntimeModule<GatewayCustomMcpModules['crypto']>('../../gateway/dist/integrations/custom-mcp/crypto.js'),
      importRuntimeModule<GatewayCustomMcpModules['routes']>('../../gateway/dist/integrations/custom-mcp/routes.js'),
      importRuntimeModule<GatewayCustomMcpModules['approvalRoutes']>('../../gateway/dist/integrations/custom-mcp/approval-routes.js'),
      importRuntimeModule<GatewayPlatformDbModule>('../../gateway/dist/platform-db.js'),
      importRuntimeModule<GatewayCustomMcpModules['catalogPresets']>('../../gateway/dist/integrations/custom-mcp/catalog-presets.js'),
      importRuntimeModule<GatewayCustomMcpModules['coreTools']>('../../gateway/dist/integrations/custom-mcp/core-tools.js'),
    ]);
    const connectedAppsModule = coreConnectedAppDeps
      ? await importRuntimeModule<GatewayCoreConnectedAppsModule>('../../gateway/dist/integrations/custom-mcp/core-connected-apps.js')
      : undefined;
    const encryptionKey = cryptoModule.parseCustomMcpEncryptionKey(encryptionKeyRaw);
    // Spec 2691: Matrix-owned vendor apps are parsed once; a missing pair hides that preset.
    const registeredMcpOAuthClients = catalogPresetsModule.RegisteredMcpOAuthClients.fromEnv(process.env);
    const customDb = dbModule.createPlatformDb(runtimeConfig.platformDatabaseUrl);
    let customDbClosed = false;
    const closeCustomMcpDb = async () => {
      if (customDbClosed) return;
      customDbClosed = true;
      await customDb.destroy();
    };
    // Register the owned pool before the first fallible operation so the
    // outer startup guard can release it even when migration fails.
    customMcpShutdown = closeCustomMcpDb;
    registerCustomMcpStartupCleanup(closeCustomMcpDb);
    await customDb.migrate();

    const resolveCustomMcpUserId = (clerkUserId: string | undefined, handle: string | undefined) =>
      resolveCustomMcpUserIdForMachine(db, customDb, clerkUserId, handle);
    const projection = createCustomMcpProjection({
      getUser: (userId) => customDb.getUserById(userId),
      getMachine: (user) => getCustomMcpProjectionMachine(db, user),
      listPrivatePreviews: (clerkUserId) => listActivePrivatePreviewsForOwner(db, clerkUserId),
      isEligible: privatePreviewAccess.eligibility,
      platformSecret,
      dispatcher: customerVpsProxyDispatcher,
      logError: logPlatformRouteError,
    });
    const oauthManager = new oauthModule.CustomMcpOAuthManager({
      db: customDb,
      encryptionKey,
      clientId: oauthClientId,
      redirectUri: oauthRedirectUri,
      registeredClients: registeredMcpOAuthClients,
      ...(MATRIX_OAUTH_CLIENT_METADATA.redirect_uris.includes(oauthRedirectUri) ? { clientMetadataUrl: MATRIX_OAUTH_CLIENT_METADATA_URL } : {}),
    });
    const bokioOAuth = new BokioOAuthManager({ db: customDb, encryptionKey, credentialCrypto: cryptoModule,
      clientId: process.env.BOKIO_CLIENT_ID, clientSecret: process.env.BOKIO_CLIENT_SECRET,
      redirectUri: process.env.BOKIO_OAUTH_REDIRECT_URI ?? oauthRedirectUri });
    const bokioBroker = createBokioPresetBroker({ db: customDb, oauth: bokioOAuth });
    const managedLifecycle = createManagedPresetLifecycle({ db: customDb, oauth: oauthManager,
      bokioOAuth, bokioBroker, activatePreset: input => broker.activatePreset(input), decodeState: state => cryptoModule.decryptCustomMcpOAuthState<{ kind?: unknown; userId?: unknown }>(state, encryptionKey) });
    const broker = new brokerModule.CustomMcpBroker({
      db: customDb,
      encryptionKey,
      projection,
      resolveOAuthAuthorization: (userId: string, row: unknown) => oauthManager.resolveAuthorization(userId, row),
      revokeOAuth: (credential: unknown) => oauthManager.revoke(credential),
      removeManagedPreset: managedLifecycle.removeManagedPreset,
    });
    // Matrix Core MCP (spec 2691): one tool service over this broker; usage rows go to platform Postgres.
    const coreMcp = await createPlatformCoreMcp({ db: db.kysely as never, coreModule: coreToolsModule, broker,
      approvals: customDb, maintenance: backgroundWorkersEnabled, orgPolicy: orgMcp.policy,
      ...(connectedAppsModule && coreConnectedAppDeps ? { connectedApps: { module: connectedAppsModule, ...coreConnectedAppDeps } } : {}) });
    let customMcpClosed = false;
    customMcpShutdown = async () => {
      if (customMcpClosed) return;
      customMcpClosed = true;
      try {
        await broker.shutdown();
        await projection.drain();
        // After the broker settles in-flight calls, so their usage rows are drained too.
        await coreMcp.shutdown();
      } finally {
        await closeCustomMcpDb();
      }
    };
    registerCustomMcpStartupCleanup(customMcpShutdown);
    // Spec 2773 A5: connected MCP servers' status and retry on the public API.
    registerMcpServerOperations({
      resolveUserId: async (clerkUserId) => (await customDb.getUserByClerkId(clerkUserId))?.id ?? null,
      list: (userId) => broker.list(userId),
      discover: (userId, serverId) => broker.discover(userId, serverId),
      listDiagnostics: (userId) => customDb.listCustomMcpDiagnostics(userId),
      recordDiagnostics: (userId, id, data) => customDb.recordCustomMcpDiagnostics(userId, id, data),
    });
    deletionCustomMcp = { remove: (userId,serverId) => broker.removeForAccountDeletion(userId,serverId) };
    // Spec 2691: org policy also governs preset calls made through Integrations, which bypass the Core tool service.
    const orgPresetGate = createOrgMcpPresetGate({ policy: orgMcp.policy,
      resolveActorId: async userId => (await customDb.getUserById(userId))?.clerk_id });
    const governedBroker = orgPresetGate.governBroker(broker);
    const granolaBroker = createGranolaPresetBroker({ broker: governedBroker, oauth: oauthManager });
    const managedOAuthBroker = createManagedOAuthPresetBroker({ broker: governedBroker, oauth: oauthManager });
    managedMcpPresetBroker = createManagedPresetRouter({
      granola: granolaBroker, posthog_oauth: managedOAuthBroker, loops: managedOAuthBroker, lemlist: managedOAuthBroker,
      bokio: orgPresetGate.governPresetBroker(bokioBroker, BOKIO_PRESET.url),
    });
    const managedOAuthFlow = managedLifecycle.oauth;
    const publicCustomMcpRoutes = routesModule.createCustomMcpRoutes({
      broker,
      oauth: managedOAuthFlow,
      catalog: registeredMcpOAuthClients,
      // Spec 2691: owner-session decisions for external `/mcp` writes (never on the internal router).
      ownerApprovals: customDb,
      coreServiceSlugs: coreMcp.serviceSlugs,
      ...createOwnerCustomMcpRouteOptions(db, customDb),
    });
    customMcpRoutes=new Hono();
    customMcpRoutes.use('/oauth/callback',createAccountDeletionMutationGuard({db,env:process.env,isMutation:()=>true,
      resolveOwner:async c=>{
        const state=z.string().min(32).max(512).parse(c.req.query('state'));
        const decoded=z.object({userId:z.string().min(1).max(128)}).parse(cryptoModule.decryptCustomMcpOAuthState(state,encryptionKey));
        return (await customDb.getUserById(decoded.userId))?.clerk_id;
      }}));
    customMcpRoutes.route('/',publicCustomMcpRoutes);
    internalCustomMcpRoutes = routesModule.createCustomMcpRoutes({
      broker,
      oauth: managedOAuthFlow,
      catalog: registeredMcpOAuthClients,
      allowToolCalls: true,
      core: coreMcp.core,
      resolveActorId: (c: Context) => c.get('internalContainerClerkUserId') as string | null,
      resolveUserId: async (c: Context) => resolveCustomMcpUserId(
        c.get('internalContainerClerkUserId') as string | undefined,
        c.get('internalContainerHandle') as string | undefined,
      ),
    });
    externalCoreMcp = { core: coreMcp.core as ExternalCoreMcp['core'],
      resolveUserId: async (clerkUserId: string) => (await customDb.getUserByClerkId(clerkUserId))?.id ?? null };
    internalCustomMcpApprovalRoutes = approvalRoutesModule.createCustomMcpApprovalRoutes(createInternalCustomMcpApprovalRouteOptions({
      db: customDb,
      broker,
      platformSecret,
      resolveUserId: resolveCustomMcpUserId,
    }));
    const sweepPending = () => Promise.all([
      broker.sweepPending(), customDb.sweepCustomMcpApprovals(new Date()),
    ]).catch((error: unknown) => {
      console.error('[custom-mcp] pending sweep failed:', error instanceof Error ? error.message : String(error));
    });
    void sweepPending();
    customMcpSweepInterval = setInterval(sweepPending, 60 * 60 * 1_000);
    customMcpSweepInterval.unref();
  }

  let internalSyncRoutes: Hono | undefined;
  let customerVpsObjectStore: CustomerVpsObjectStore | undefined;
  let hostBundleObjectStore: CustomerVpsObjectStore | undefined;
  let sitesObjectStore: GatewayR2Client | undefined;
  // The primary R2 client, typed with deleteObject for Matrix Core tarball retention.
  let coreRepoObjectStore: GatewayR2Client | undefined;
  let primaryStorageGate: R2CapabilityGate | undefined;
  let sitesStorageGate: R2CapabilityGate | undefined;
  const storageConfig = resolvePlatformObjectStorage(process.env);
  let createR2Client: GatewayR2ClientModule['createR2Client'] | undefined;
  if (storageConfig.primary && platformSecret) {
    const r2ClientModule = await importRuntimeModule<GatewayR2ClientModule>('./r2-client.js');
    createR2Client = r2ClientModule.createR2Client;
    const r2 = await createR2Client(storageConfig.primary);
    customerVpsObjectStore = r2;
    hostBundleObjectStore = r2;
    coreRepoObjectStore = r2;
    primaryStorageGate = createR2CapabilityGate({ storage: r2 });
  }
  if (platformSecret) {
    // Mounted even without owner sync storage, so a guest's restore gate gets a
    // storage answer instead of falling through to session routing's 401.
    const { createConfiguredInternalSyncRoutes } = await import('./internal-sync-routes.js');
    internalSyncRoutes = createConfiguredInternalSyncRoutes({
      db,
      r2: coreRepoObjectStore ?? null,
      platformSecret,
      r2PrefixRoot: process.env.R2_PREFIX_ROOT ?? 'matrixos-sync',
      env: process.env,
    });
  }

  if (storageConfig.bundles) {
    createR2Client ??= (
      await importRuntimeModule<GatewayR2ClientModule>('./r2-client.js')
    ).createR2Client;
    hostBundleObjectStore = await createR2Client(storageConfig.bundles);
  }

  // Dedicated public asset credentials never fall back to the owner sync store.
  const sitesStorageConfig = resolveSitesObjectStorage(process.env);
  if (sitesStorageConfig) {
    createR2Client ??= (await importRuntimeModule<GatewayR2ClientModule>('./r2-client.js')).createR2Client;
    sitesObjectStore = await createR2Client(sitesStorageConfig);
    sitesStorageGate = createR2CapabilityGate({ storage: sitesObjectStore });
    registerCustomMcpStartupCleanup(async () => { sitesObjectStore?.destroy(); });
  }

  // Spec 2691 layer 6: Matrix Core repo sync (GitHub App + webhook) and the pinned-tarball routes VPSes install from.
  const coreRepo = await createPlatformCoreRepo({ env: process.env, db: db.kysely as never, store: coreRepoObjectStore,
    organizations: platformOrganizations, authenticateMachine: createCoreRepoMachineAuthenticator(db, platformSecret),
    resolveActor: resolveSessionActor, backgroundWorkers: backgroundWorkersEnabled });
  registerCustomMcpStartupCleanup(coreRepo.shutdown);

  // Runtime-only candidates reuse registration/status without provider clients,
  // paid lifecycle workers, or a second machine/organization source of truth.
  let customerVpsDependencies: CustomerVpsServiceDeps | undefined;
  let customerVpsService: CustomerVpsService | undefined = createPreviewPairRuntimeOnlyService({ db, env: process.env });
  let activateManagedFeatures: ManagedFeatureActivator | undefined;
  // Bound below when the activator is built, before any wake source starts (the HTTP server
  // and the metal sleeper both start later). With customer VPS off there is no activator and
  // the hook stays a no-op.
  let activateResumedRuntime: ManagedFeatureResumeTrigger | undefined;
  // Built before the activator, which reaches metal runtimes through their host ingress.
  // Spec 2707: owned machines are reached through tunnels named by env-only settings, so their
  // substrate is known here; the enrollment routes below get the hosted VPS base when it exists.
  const ownedFallbackBase = {
    publicUrl: appOrigin(), platformInternalUrl: appOrigin(), platformSecret,
    fundedAiEnabled: false, fundedAiRelayUrl: '', platformSpeechEnabled: false,
  };
  const ownedSubstrateConfig = loadOwnedMachinesConfig(process.env, ownedFallbackBase);
  const ownedConfig = ownedSubstrateConfig.status === 'ready' ? ownedSubstrateConfig.config : null;
  const substrateRegistry = createPlatformSubstrateRegistry(db, process.env, {
    onMetalResumed: (ref, info) => {
      activateResumedRuntime?.(ref);
      if (info) ownerTelemetry.lifecycle.woke({ machineId: ref.machineId, ...info });
    },
    ...(ownedConfig ? {
      owned: { hostSuffix: ownedConfig.hostSuffix, hostPrefix: ownedConfig.hostPrefix, access: ownedConfig.access },
    } : {}),
  });
  let activatePreviewRuntimeAccess: PreviewRuntimeAccessActivator | undefined;
  let goldenSnapshotService: GoldenSnapshotService | undefined;
  let goldenSnapshotConfig: GoldenSnapshotRuntimeConfig | undefined;
  let customerVpsReconciliationWorker: CustomerVpsReconciliationWorker | undefined;
  let managedFeatureReconciliationWorker: CustomerVpsReconciliationWorker | undefined;
  let goldenSnapshotInterval: ReturnType<typeof setInterval> | undefined;
  let goldenSnapshotPromise: Promise<void> | undefined;
  let goldenSnapshotStopped = false;
  registerCustomMcpStartupCleanup(createPlatformStartupWorkerCleanup(() => [
    customerVpsReconciliationWorker,
    managedFeatureReconciliationWorker,
    activateResumedRuntime,
    {
      stop() { goldenSnapshotStopped = true; if (goldenSnapshotInterval) clearInterval(goldenSnapshotInterval); },
      drain: () => goldenSnapshotPromise ?? Promise.resolve(),
    },
  ]));
  let billingRuntimeCaptureEvent: ((
    event: 'matrix_vps_suspended' | 'matrix_vps_resumed',
    options: { properties: Record<string, string | number | boolean | undefined> },
  ) => void) | undefined;
  let ownedMachines: OwnedMachinesRuntime | null = null;
  // Hosted-VPS settings enrich owned machines when present; owned machines do not require them.
  let ownedBase: Parameters<typeof createOwnedMachinesRuntime>[0]['base'] | undefined;
  if (runtimeConfig.customerVpsEnabled) {
    const [
      { createCustomerVpsService },
      { loadCustomerVpsConfig },
      { createHetznerClient },
      { loadCustomerVpsCloudInitTemplate },
    ] = await Promise.all([
      import('./customer-vps.js'),
      import('./customer-vps-config.js'),
      import('./customer-vps-hetzner.js'),
      import('./customer-vps-cloud-init.js'),
    ]);
    const customerVpsConfig = loadCustomerVpsConfig();
    ownedBase = {
      publicUrl: appOrigin(),
      platformInternalUrl: new URL(customerVpsConfig.platformRegisterUrl).origin,
      platformSecret: customerVpsConfig.platformSecret,
      fundedAiEnabled: customerVpsConfig.fundedAiEnabled,
      fundedAiRelayUrl: customerVpsConfig.fundedAiRelayUrl,
      platformSpeechEnabled: customerVpsConfig.platformSpeechEnabled,
    };
    const cloudInitTemplate = await loadCustomerVpsCloudInitTemplate();
    const baseHetzner = createHetznerClient(customerVpsConfig);
    const hetzner = createStorageGatedHetznerClient(baseHetzner, async () => {
      if (!primaryStorageGate) throw new Error('Primary storage unavailable');
      await primaryStorageGate.assertReady();
    });
    if (previewRuntimeAccess.enabled && fundedAiRepository && speechConfig.enabled) {
      activatePreviewRuntimeAccess = createPreviewRuntimeAccessActivator({
        db, repository: fundedAiRepository, config: previewRuntimeAccess,
        hostControlSecret: customerVpsConfig.platformSecret,
        platformOrigin: appOrigin(),
        speechPlatformOrigin: new URL(customerVpsConfig.platformRegisterUrl).origin,
        relayOrigin: customerVpsConfig.fundedAiRelayUrl,
        fetchDispatcher: customerVpsProxyDispatcher,
        // Metal previews have no public IPv4; reach them through the host ingress (spec 2712).
        substrates: substrateRegistry,
      });
    }
    customerVpsDependencies = createCustomerVpsStartupDependencies({
      db,
      config: customerVpsConfig,
      hetzner,
      objectStore: customerVpsObjectStore,
      substrates: substrateRegistry,
      cloudInitTemplate,
      fetchDispatcher: customerVpsProxyDispatcher,
      resolveBillingEntitlement: stripeBillingEntitlementsEnabled(process.env)
        ? (billingDb, clerkUserId, runtimeSlot) => resolveEffectiveBillingEntitlement(
            billingDb,
            clerkUserId,
            new Date(),
            runtimeSlot,
            process.env,
          )
        : undefined,
      ...(activatePreviewRuntimeAccess ? { activatePreviewRuntimeAccess } : {}),
      onRegistered: (machine, at) => ownerTelemetry.lifecycle.registered(machine, at),
    });
    customerVpsService = createCustomerVpsService(customerVpsDependencies);
    // Production configures guests against app.matrix-os.com; only a preview
    // platform uses its own origin, which must pair with the reviewed preview relay.
    const fundedOrigin = fundedPlatformOrigin(process.env);
    activateManagedFeatures = createManagedFeatureActivator({ db, platformSecret: customerVpsConfig.platformSecret,
      relayOrigin: customerVpsConfig.fundedAiRelayUrl, platformOrigin: fundedOrigin, fundedAiEnabled: customerVpsConfig.fundedAiEnabled,
      speechEnabled: customerVpsConfig.platformSpeechEnabled, activateSpeech: target => customerVpsService!.activateSpeech(target),
      fetchDispatcher: customerVpsProxyDispatcher, substrates: substrateRegistry });
    activateResumedRuntime = createManagedFeatureResumeTrigger(activateManagedFeatures);
    if ((customerVpsConfig.fundedAiEnabled || previewRuntimeAccess.enabled) && internalFundedAiRuntimeRoutes) {
      internalFundedAiRuntimeRoutes.route('/', createFundedHostActivationRoutes({ db,
        platformSecret: customerVpsConfig.platformSecret,
        ...(previewRuntimeAccess.enabled ? { previewRuntimeSecret: previewRuntimeAccess.runtimeSecret } : {}),
        relayOrigin: customerVpsConfig.fundedAiRelayUrl, platformOrigin: fundedOrigin }));
    }
    const reconcileManagedFeatures = createManagedFeatureReconciliationPass(activateManagedFeatures);
    if (backgroundWorkersEnabled) {
      managedFeatureReconciliationWorker = startCustomerVpsReconciliationWorker({ intervalMs: 60_000, runPass: reconcileManagedFeatures });
    }
    goldenSnapshotConfig = customerVpsConfig.goldenSnapshots;
    {
      const [
        { createGoldenSnapshotService },
        {
          claimGoldenSnapshotBuildBatch,
          listCallbackWaitGoldenSnapshotBuildIds,
          enforceGoldenSnapshotRetention,
          listPendingGoldenSnapshotCleanup,
          listRevokedGoldenSnapshotBaseGenerations,
          listRunnableGoldenSnapshotBuildIds,
          listUnresolvedGoldenSnapshotBuildIds,
          reconcileRevokedGoldenSnapshotBaseGeneration,
        },
      ] = await Promise.all([
        import('./golden-snapshot-service.js'),
        import('./golden-snapshot-repository.js'),
      ]);
      const builderTemplate = await readFile(
        process.env.GOLDEN_SNAPSHOT_BUILDER_CLOUD_INIT_PATH
          ?? 'distro/customer-vps/golden-snapshot-builder-cloud-init.yaml',
        'utf8',
      );
      goldenSnapshotService = createGoldenSnapshotService({
        db,
        config: goldenSnapshotConfig,
        hetzner,
        builderCloudInitTemplate: builderTemplate,
        bundleBaseUrl: process.env.MATRIX_HOST_BUNDLE_BASE_URL ?? process.env.PLATFORM_PUBLIC_URL ?? `http://localhost:${port}`,
        callbackBaseUrl: process.env.PLATFORM_PUBLIC_URL ?? `http://localhost:${port}`,
        tokenFactory: () => randomBytes(32).toString('base64url'),
      });
      const runGoldenSnapshotWorker = async () => {
        if (goldenSnapshotStopped || goldenSnapshotPromise || !goldenSnapshotService || !goldenSnapshotConfig) return;
        goldenSnapshotPromise = (async () => {
          try {
            const workerNow = new Date().toISOString();
            let quotaPressure = false;
            let revocationBudget = goldenSnapshotConfig.reconciliationBatchSize;
            const revokedBaseGenerations = await listRevokedGoldenSnapshotBaseGenerations(
              db, goldenSnapshotConfig.reconciliationBatchSize,
            );
            for (const baseGeneration of revokedBaseGenerations) {
              if (revocationBudget <= 0) break;
              try {
                const reconciled = await reconcileRevokedGoldenSnapshotBaseGeneration(
                  db, baseGeneration, workerNow, revocationBudget,
                );
                revocationBudget -= reconciled.processed;
              } catch (err: unknown) {
                console.error(`[golden-snapshot] revoked generation reconciliation failed: ${err instanceof Error ? err.name : typeof err}`);
              }
            }
            if (goldenSnapshotConfig.buildsEnabled) {
              await claimGoldenSnapshotBuildBatch(
                db,
                workerNow,
                new Date(new Date(workerNow).getTime() + goldenSnapshotConfig.buildLeaseMs).toISOString(),
                goldenSnapshotConfig.maxBuildAttempts,
                goldenSnapshotConfig.reconciliationBatchSize,
                goldenSnapshotConfig.maxConcurrentBuilds,
              );
              const runnable = await listRunnableGoldenSnapshotBuildIds(
                db, new Date().toISOString(), goldenSnapshotConfig.reconciliationBatchSize,
              );
              for (const buildId of runnable) {
                try {
                  await goldenSnapshotService!.runBuildStep(buildId);
                } catch (err: unknown) {
                  if (err instanceof CustomerVpsError && err.code === 'snapshot_quota_exceeded') {
                    quotaPressure = true;
                  }
                  console.error(`[golden-snapshot] worker step failed: ${err instanceof Error ? err.name : typeof err}`);
                }
              }
              const callbackWaits = await listCallbackWaitGoldenSnapshotBuildIds(
                db, goldenSnapshotConfig.reconciliationBatchSize,
              );
              for (const buildId of callbackWaits) {
                try {
                  await goldenSnapshotService!.runBuildStep(buildId);
                } catch (err: unknown) {
                  console.error(`[golden-snapshot] callback wait failed: ${err instanceof Error ? err.name : typeof err}`);
                }
              }
            }
            const unresolvedBuilds = await listUnresolvedGoldenSnapshotBuildIds(
              db, goldenSnapshotConfig.reconciliationBatchSize,
            );
            for (const buildId of unresolvedBuilds) {
              try {
                await goldenSnapshotService!.runOrphanReconciliationStep(buildId);
              } catch (err: unknown) {
                console.error(`[golden-snapshot] orphan reconciliation failed: ${err instanceof Error ? err.name : typeof err}`);
              }
            }
            const cleanup = await listPendingGoldenSnapshotCleanup(
              db, new Date().toISOString(), goldenSnapshotConfig.reconciliationBatchSize,
            );
            for (const item of cleanup) {
              try {
                await goldenSnapshotService!.runCleanupStep(item.cleanupId);
              } catch (err: unknown) {
                console.error(`[golden-snapshot] cleanup step failed: ${err instanceof Error ? err.name : typeof err}`);
              }
            }
            const retention = await enforceGoldenSnapshotRetention(db, {
              retentionLimit: goldenSnapshotConfig.retentionLimit,
              rollbackVersionsPerChannel: 2,
              freshnessMaxAgeMs: goldenSnapshotConfig.freshnessMaxAgeMs,
              testModeTtlMs: goldenSnapshotConfig.testModeTtlMs,
              now: new Date().toISOString(),
              quotaPressure,
            });
            if (retention.retiredSnapshotIds.length > 0 || retention.blocked) {
              console.log(
                `[golden-snapshot] retention retired=${retention.retiredSnapshotIds.length} blocked=${retention.blocked}`,
              );
            }
          } catch (err: unknown) {
            logPlatformRouteError('golden snapshot reconciliation', err);
          }
        })().finally(() => {
          goldenSnapshotPromise = undefined;
        });
        await goldenSnapshotPromise;
      };
      const intervalMs = parseGoldenSnapshotReconciliationInterval(
        process.env.GOLDEN_SNAPSHOT_RECONCILIATION_INTERVAL_MS,
      );
      if (backgroundWorkersEnabled && intervalMs !== undefined) {
        void runGoldenSnapshotWorker();
        goldenSnapshotInterval = setInterval(runGoldenSnapshotWorker, intervalMs);
        goldenSnapshotInterval.unref();
      }
    }
    const reconciliationIntervalMs = Number(process.env.CUSTOMER_VPS_RECONCILIATION_INTERVAL_MS ?? 60_000);
    if (backgroundWorkersEnabled && reconciliationIntervalMs > 0) {
      const service = customerVpsService;
      const sweepPrivatePreviews = createPrivatePreviewSweep({
        db,
        service,
        internalOrganizationId: privatePreviewAccess.internalOrganizationId,
        lookupMembership: privatePreviewAccess.lookupMembership,
        logError: logPlatformRouteError,
      });
      customerVpsReconciliationWorker = startCustomerVpsReconciliationWorker({
        intervalMs: reconciliationIntervalMs,
        runPass: () => runCustomerVpsReconciliationPass({
          db,
          customerVpsService: service,
          platformSecret: customerVpsConfig.platformSecret,
          customerVpsProxyDispatcher,
          getBillingRuntimeCaptureEvent: () => billingRuntimeCaptureEvent,
          sweepPrivatePreviews,
        }),
      });
    }
  }

  const previewPairRuntime = await createConfiguredPreviewPairRuntime({ env: process.env, db, clerkAuth,
    customerVps: customerVpsDependencies, objectStore: customerVpsObjectStore, dispatcher: customerVpsProxyDispatcher,
    funding: { config: previewRuntimeAccess, repository: fundedAiRepository,
      relayOrigin: customerVpsDependencies?.config.fundedAiRelayUrl ?? "" }, registerCleanup: registerCustomMcpStartupCleanup });
  const fundedReservationCleanupWorker = backgroundWorkersEnabled
    ? createAiFundedReservationCleanupWorker({
        cleanupExpiredReservations: (input) => cleanupExpiredReservations({
          db,
          now: () => new Date(),
        }, input),
      })
    : undefined;
  registerCustomMcpStartupCleanup(async () => {
    await fundedReservationCleanupWorker?.shutdown();
    await customMcpShutdown?.();
  });

  const stopExternalActionSweep = backgroundWorkersEnabled ? startPlatformExternalActionSweep(db) : undefined;
  if (stopExternalActionSweep) registerCustomMcpStartupCleanup(stopExternalActionSweep);
  const stopGooglePurchaseWorker = startGooglePurchaseWorker(db, appEnv, backgroundWorkersEnabled);
  registerCustomMcpStartupCleanup(stopGooglePurchaseWorker);
  const whatsappRuntime = createConfiguredWhatsAppRuntime({ db, env: appEnv, clerkAuth, featureFlags: serverFlags });
  registerCustomMcpStartupCleanup(async () => { await whatsappRuntime?.shutdown(); });
  const legacyContainerRoutingEnabled =
    appEnv.MATRIX_LEGACY_CONTAINER_ROUTING_ENABLED === 'true' && !customerVpsService;
  const accountDeletion = await createConfiguredAccountDeletionRuntime({
    db, env: appEnv, customerVpsService, backgroundWorkersEnabled, pipedream: deletionPipedream, nativeGmail: deletionNativeGmail, customMcp: deletionCustomMcp,
  });
  registerCustomMcpStartupCleanup(async () => {
    accountDeletion?.stop();
    await accountDeletion?.drain();
    accountDeletion?.close();
  });
  const atsBackgroundWorker = atsDb && backgroundWorkersEnabled ? startAtsBackgroundWorker(atsDb, appEnv) : undefined;
  registerCustomMcpStartupCleanup(async () => { await atsBackgroundWorker?.shutdown(); });
  // Metal provisioning (spec 2691): free signup's provisioner, the stale-row and teardown maintenance pass,
  // and the idle sleeper (MATRIX_FREE_TIER_SLEEP_ENABLED) that suspends idle free runtimes and wakes them for scheduled work.
  const metalRuntime = createConfiguredMetalRuntime({
    db, env: appEnv, backgroundWorkersEnabled: metalWorkersEnabled, substrates: substrateRegistry, platformSecret,
    flags: serverFlags,
    lifecycle: ownerTelemetry.lifecycle.metal,
    onSlept: (machine, reason) => ownerTelemetry.telemetry.slept({ clerkUserId: machine.clerkUserId, machineId: machine.machineId, reason }),
    customerVps: customerVpsDependencies
      ? { config: customerVpsDependencies.config, cloudInitTemplate: customerVpsDependencies.cloudInitTemplate }
      : undefined,
    // Waiting Builders are built through the paid path, which checks the owner's entitlement again.
    ...(customerVpsDependencies && customerVpsService ? { buildWaitingBuilder: builderRetryThroughService(customerVpsService) } : {}),
  });
  registerCustomMcpStartupCleanup(async () => { await metalRuntime?.shutdown(); });
  // `preview-vps` previews on metal (spec 2712); without metal they answer metal_unavailable.
  customerVpsService?.setMetalPreviewProvisioner?.(metalRuntime?.provisioner);
  // A Studio v2 Builder is a VM on metal (spec 2792 LC-3); without metal it answers unavailable, never Hetzner.
  customerVpsService?.setPaidMetalBuilder?.(metalRuntime?.paidBuilder);
  // ENG-520 launch guard: expire free owners' open paid Checkout sessions; cancel and refund late subscriptions.
  const freeOwnerBilling = createFreeOwnerBillingRuntime({ db, env: appEnv, backgroundWorkersEnabled });
  registerCustomMcpStartupCleanup(freeOwnerBilling.stop);
  // The metal build attempt ceiling decides when a failed free build stops holding a free place (ENG-735).
  const freeTierRuntimeConfig = freeTierConfig && customerVpsDependencies
    ? { ...freeTierConfig, maxProvisionAttempts: customerVpsDependencies.config.maxProvisionAttempts } : freeTierConfig;
  const freeTier = createFreeTierRuntime({ db, env: appEnv, config: freeTierRuntimeConfig, metal: metalRuntime?.provisioner, flags: serverFlags,
    telemetry: ownerTelemetry.telemetry, planSync: ownerTelemetry.planSync,
    ...(freeOwnerBilling.afterAdmitted ? { afterAdmitted: freeOwnerBilling.afterAdmitted } : {}) });
  ownedMachines = createOwnedMachinesRuntime({
    db, env: process.env, clerkAuth, platformJwtSecret: process.env.PLATFORM_JWT_SECRET ?? '',
    base: ownedBase ?? ownedFallbackBase,
    backgroundWorkersEnabled,
    featureFlags: serverFlags,
    resolveHandle: async (clerkUserId) =>
      (await selectProvisionIdentityForClerkUser(db, clerkUserId, process.env))?.handle ?? null,
    log: logPlatformRouteError,
  });
  registerCustomMcpStartupCleanup(async () => { await ownedMachines?.shutdown(); });
  const computeNetwork = await createComputeNetworkRuntime({
    db, env: appEnv, clerkAuth, backgroundWorkersEnabled,
    canIssue: () => lifecycleSwitchOpen({ env: appEnv, flags: serverFlags }),
  });
  registerCustomMcpStartupCleanup(async () => { await computeNetwork?.shutdown(); });
  const app = createPlatformApp({
    flags: serverFlags,
    accountDeletion,
    studioFlags: serverFlags,
    startApiTokenRevocationWorker: backgroundWorkersEnabled,
    db,
    atsDb,
    docker,
    orchestrator,
    clerkAuth,
    matrixProvisioner,
    integrationRoutes,
    gmailLaunchRoutes,
    internalIntegrationRoutes,
    previewDriveIntegration,
    customMcpRoutes,
    internalCustomMcpRoutes,
    internalCustomMcpApprovalRoutes,
    externalCoreMcp,
    orgMcpRoutes: orgMcp.routes,
    teamOrgRoutes: teamOrg.routes,
    orgBillingWebhook: teamOrg.orgBillingWebhook,
    assignedComputerRoutes: assignedComputerRoutes({ db, env: appEnv, organizations: platformOrganizations, platformSecret, personal: customerVpsService, dispatcher: customerVpsProxyDispatcher }),
    coreRepoRoutes: coreRepo.routes,
    internalSyncRoutes,
    internalFundedAiRuntimeRoutes,
    internalFundedAiRelayRoutes,
    internalFundedAiOperatorRoutes,
    internalSpeechRuntimeRoutes,
    whatsappRoutes: whatsappRuntime?.routes,
    fundedAiRepository,
    fundedModelProbes,
    collaboration,
    slackRoutes: slack.routes,
    customerVpsService,
    previewPairs: previewPairRuntime?.routes,
    activateManagedFeatures,
    activatePreviewRuntimeAccess,
    goldenSnapshotService,
    goldenSnapshotConfig,
    customerVpsObjectStore,
    hostBundleObjectStore,
    sitesObjectStore,
    assertPrimaryStorageReady: primaryStorageGate?.assertReady,
    assertSitesStorageReady: sitesStorageGate?.assertReady,
    substrateRegistry,
    freeTier,
    builderAvailability: metalRuntime?.paidBuilder.availability,
    ownerPlanSync: ownerTelemetry.planSync,
    computeNetworkRoutes: computeNetwork?.routes,
    ownedMachineRoutes: ownedMachines?.routes,
    ownedSlotActions: ownedMachines?.slotActions,
    growthFlags: serverFlags,
    featureFlags: serverFlags,
    growthLegacyPromotion: fundedAiConfig.enabled ? fundedAiConfig.promotionalGrant : undefined,
    env: appEnv,
  });
  const growthWorkers = registerGrowthWorkers({
    db, env: appEnv, flags: serverFlags, enabled: backgroundWorkersEnabled,
    fundedRepository: fundedAiRepository, capture: app.capturePlatformEvent,
  });
  if (growthWorkers) registerCustomMcpStartupCleanup(() => growthWorkers.stop());
  if (app.shutdownApiTokenRevocations) registerCustomMcpStartupCleanup(app.shutdownApiTokenRevocations);
  const processPosthogErrorTracker = createPostHogErrorTracker({
    service: 'matrix-platform',
  });
  billingRuntimeCaptureEvent = (event, options) => {
    app.capturePlatformEvent(event as MatrixTelemetryEvent, options.properties);
  };
  const posthogProcessErrors = installPostHogProcessErrorTracking({
    tracker: processPosthogErrorTracker,
    service: 'matrix-platform',
  });

  // A worker-role replica runs the background workers and serves only a
  // health check: none of the platform's routes are reachable on it.
  const role = platformRole(process.env);
  const fetchHandler = role === 'worker' ? createWorkerHealthApp().fetch : app.fetch;
  const server = serve({ fetch: fetchHandler, hostname: process.env.MATRIX_BIND_HOST, port }, () => {
    console.log(`Platform listening on :${port} (${role})`);
  });
  configureEdgeRequestDeadlines(server);
  if (backgroundWorkersEnabled) { whatsappRuntime?.start(); previewPairRuntime?.start(); }

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[platform] Received ${signal}, shutting down`);
    accountDeletion?.stop();
    customerVpsReconciliationWorker?.stop();
    previewPairRuntime?.stop();
    // Stop and drain owned-machine tunnel work before the database closes.
    const computeNetworkDrained = computeNetwork?.shutdown();
    const ownedMachinesDrained = ownedMachines?.shutdown();
    const growthWorkersDrained = growthWorkers?.stop();
    managedFeatureReconciliationWorker?.stop();
    activateResumedRuntime?.stop();
    metalRuntime?.stop();
    if (goldenSnapshotInterval) clearInterval(goldenSnapshotInterval);
    if (customMcpSweepInterval) clearInterval(customMcpSweepInterval);
    if (previewDriveSweepInterval) clearInterval(previewDriveSweepInterval);
    clearInterval(studioAttentionSweepInterval);
    if (guardianPurgeInterval) clearInterval(guardianPurgeInterval);
    const shutdownTimer = setTimeout(() => {
      console.error('[platform] Graceful shutdown timed out');
      process.exit(1);
    }, 10_000);
    shutdownTimer.unref();

    (server as Server).close((err?: Error) => {
      let exitCode = 0;
      if (err) {
        exitCode = 1;
        console.error('[platform] HTTP server close failed:', err.message);
      }
      (async () => {
        // Started first so a rejected step below cannot skip draining the metal maintenance pass.
        const metalShutdown = metalRuntime?.shutdown().catch((metalErr: unknown) => {
          exitCode = 1;
          console.error('[platform] Metal runtime shutdown failed:', metalErr instanceof Error ? metalErr.name : 'unknown');
        });
        await accountDeletion?.drain();
        accountDeletion?.close();
        await atsBackgroundWorker?.shutdown();
        await customerVpsReconciliationWorker?.drain();
        await previewPairRuntime?.close();
        await managedFeatureReconciliationWorker?.drain();
        await activateResumedRuntime?.drain();
        await computeNetworkDrained;
        await ownedMachinesDrained;
        await growthWorkersDrained;
        if (goldenSnapshotPromise) await goldenSnapshotPromise;
        // Drain the metal maintenance pass (DB writes, hostd deletes) and sleeper tick before the pool closes.
        await metalShutdown;
        await app.shutdownApiTokenRevocations?.();
        await Promise.allSettled([
          stopGooglePurchaseWorker(),
          stopExternalActionSweep?.(),
          freeOwnerBilling.stop(),
          collaboration?.shutdown(),
          slack.close(),
          whatsappRuntime?.shutdown(),
          fundedReservationCleanupWorker?.shutdown(),
          pricingJob?.shutdown(),
          Promise.resolve(speechService.shutdown()),
          containerProxyDispatcher.close(),
          customerVpsProxyDispatcher.close(),
          closeUpstreamDispatchers(),
          customMcpShutdown?.(),
          coreRepo.shutdown(),
          teamOrg.shutdown(),
          serverFlags.shutdown(),
        ]);
        await integrationShutdown?.();
        posthogProcessErrors.dispose();
        await shutdownPlatformApp(app, googleQualifiedRuntime);
        await processPosthogErrorTracker.shutdown();
        // Pending plan syncs and free runtime checks read the database: settle them before it closes.
        await ownerTelemetry.shutdown();
        sitesObjectStore?.destroy();
        await releasePlatformOperations();
        await Promise.all([closePrimaryDb(), atsDb?.destroy()]);
      })()
        .catch((destroyErr: unknown) => {
          exitCode = 1;
          console.error(
            '[platform] Shutdown cleanup failed:',
            destroyErr instanceof Error ? destroyErr.message : String(destroyErr),
          );
        })
        .finally(() => {
          clearTimeout(shutdownTimer);
          process.exit(exitCode);
        });
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);

  if (role === 'worker') {
    refuseAllWebSocketUpgrades(server as Server);
  } else {
    registerPlatformWebSocketUpgradeHandler({
      customerVpsTls,
      server: server as Server,
      app,
      db,
      docker,
      clerkAuth,
      env: appEnv,
      platformSecret,
      platformJwtSecret,
      legacyContainerRoutingEnabled,
      codeServerPort,
      getRuntimeEntitlementDecision,
      getRuntimeEntitlementDecisionForUser,
      collaborationDirect: collaboration?.direct,
      substrates: substrateRegistry,
    });
  }
}

export async function startPlatformServer(opts: StartPlatformServerOptions): Promise<void> {
  await runPlatformStartupWithCleanup(registerCleanup =>
    startPlatformServerWithCleanup(opts, registerCleanup));
}
