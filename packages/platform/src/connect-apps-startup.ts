import type { ManagedGoogleRouteResolveRequest, GoogleQualifiedFundedRoute, NativeMobileTarget } from '@matrix-os/contracts';
import type { Context, Hono } from 'hono';
import type { AccountDeletionAdapterOptions } from './account-deletion/adapters.js';
import { createAccountDeletionIntegrationWebhookAdmission } from './account-deletion/integration-webhook.js';
import type { FigmaCredentialStore } from './figma-oauth.js';
import { getContainer, getRunningUserMachineByHandle, type PlatformDB } from './db.js';
import type { ServerFeatureFlags } from './feature-flags/server-flags.js';
import { createPlatformGoogleCollectionAdmission, type InternalGoogleCollectionAdmission } from './google-collection-admission.js';
import {
  createPlatformGoogleWorkspace, loadDiscordConnectConfig, loadGitHubConnectConfig, loadGoogleWorkspaceConfig,
  loadAsanaConnectConfig, loadBoxConnectConfig, loadDropboxConnectConfig, loadJiraConnectConfig, loadLinearConfig, loadNotionConfig, loadSlackConnectConfig, loadZendeskConnectConfig, type GatewayGoogleWorkspaceModule,
} from './google-workspace-startup.js';
import { loadGmailPipedreamAttemptConfig } from './gmail-pipedream-attempt-config.js';
import { createConfiguredLegacyIntegration, resolvePlatformIntegrationConfig } from './integration-config.js';
import type { GatewayCoreConnectedAppsModule } from './mcp-usage/startup.js';
import {
  createConfiguredPlatformGmail, createLegacyGmailRetirement, initializeOwnedIntegrationDb, requiresPlatformGmailRuntime,
} from './native-gmail-startup.js';
import { createPreviewDriveIntegration } from './preview-drive-integration.js';
import type { PreviewDriveIntegration } from './preview-drive-routes.js';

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

interface GatewayPlatformDb extends FigmaCredentialStore {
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

export interface GatewayPlatformDbModule {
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
    pipedream?: unknown;
    nativeGmailTransport?: unknown;
    isLegacyGmailRetired?: (userId: string) => Promise<boolean>;
    nativeGmail?: unknown;
    googleWorkspace?: unknown;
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

export async function importRuntimeModule<T>(specifier: string): Promise<T> {
  return import(specifier) as Promise<T>;
}

interface ConnectAppsRuntime {
  integrationRoutes?: Hono;
  internalIntegrationRoutes?: Hono;
  gmailLaunchRoutes?: Hono;
  previewDriveIntegration?: PreviewDriveIntegration;
  coreConnectedAppDeps?: Parameters<GatewayCoreConnectedAppsModule['createCoreConnectedApps']>[0];
  integrationShutdown?: () => Promise<void>;
  deletionNativeGmail?: AccountDeletionAdapterOptions['nativeGmail'];
  deletionPipedream?: AccountDeletionAdapterOptions['pipedream'];
  deletionWorkspace?: AccountDeletionAdapterOptions['googleWorkspace'];
}

export async function bootstrapConnectApps(input: {
  db: PlatformDB;
  env: NodeJS.ProcessEnv;
  platformDatabaseUrl: string;
  nativeMobileTarget?: NativeMobileTarget;
  backgroundWorkersEnabled: boolean;
  platformSecret: string;
  serverFlags: ServerFeatureFlags;
  registerStartupCleanup: (cleanup: () => Promise<void>) => void;
  managedMcpPresetProxy: unknown;
  resolveManagedRoute?: Parameters<GatewayIntegrationRoutesModule['createIntegrationRoutes']>[0]['resolveManagedRoute'];
  loadModule?: typeof importRuntimeModule;
}): Promise<ConnectAppsRuntime> {
  const {
    db, env, platformDatabaseUrl, nativeMobileTarget, backgroundWorkersEnabled,
    platformSecret, serverFlags, registerStartupCleanup, managedMcpPresetProxy, resolveManagedRoute, loadModule = importRuntimeModule,
  } = input;
  const pipedreamGmailAttempts = loadGmailPipedreamAttemptConfig(env);
  const integrationConfig = resolvePlatformIntegrationConfig(env, platformDatabaseUrl);
  if (pipedreamGmailAttempts && !integrationConfig) throw new Error('Gmail integration receipts unavailable');
  const googleDrive = loadGoogleWorkspaceConfig(env);
  const linear = loadLinearConfig(env);
  const slackConnect = loadSlackConnectConfig(env);
  const discordConnect = loadDiscordConnectConfig(env);
  const githubConnect = loadGitHubConnectConfig(env);
  const notion = loadNotionConfig(env);
  const jira = loadJiraConnectConfig(env);
  const dropbox = loadDropboxConnectConfig(env);
  const box = loadBoxConnectConfig(env);
  const zendesk = loadZendeskConnectConfig(env);
  const asana = loadAsanaConnectConfig(env);
  const workspaceConfig = googleDrive || linear || slackConnect || discordConnect || githubConnect || notion || jira || dropbox || box || zendesk || asana
    ? { googleDrive, linear, slack: slackConnect, discord: discordConnect, github: githubConnect, notion, jira, dropbox, box, zendesk, asana } : undefined;
  if (!integrationConfig && !requiresPlatformGmailRuntime(env) && !workspaceConfig && env.CUSTOM_MCP_ENABLED !== 'true') return {};

  const [
    { createIntegrationRoutes, executeIntegrationAction, authorizeInternalJevLabels, createGoogleCollectionAdmissionForPlatform },
    legacyPipedream,
    { createPlatformDb: createGatewayPlatformDb },
    { getService, getAction },
  ] = await Promise.all([
    loadModule<GatewayIntegrationRoutesModule>('../../gateway/dist/integrations/routes.js'),
    createConfiguredLegacyIntegration(integrationConfig,
      () => loadModule<GatewayPipedreamModule>('../../gateway/dist/integrations/pipedream.js')),
    loadModule<GatewayPlatformDbModule>('../../gateway/dist/platform-db.js'),
    loadModule<GatewayIntegrationRegistryModule>('../../gateway/dist/integrations/registry.js'),
  ]);

  let workspace: Awaited<ReturnType<typeof createPlatformGoogleWorkspace>> | undefined;
  let integrationShutdown: (() => Promise<void>) | undefined;
  const trustedPlatformDb = await initializeOwnedIntegrationDb({
    create: () => createGatewayPlatformDb(integrationConfig?.platformDatabaseUrl ?? platformDatabaseUrl),
    registerClose: close => {
      let closing: Promise<void> | undefined;
      integrationShutdown = () => closing ??= (async () => {
        try { await workspace?.close(); }
        finally { await close(); }
      })();
      registerStartupCleanup(integrationShutdown);
    },
  });
  const gmail = await createConfiguredPlatformGmail({ db, integrationDb: trustedPlatformDb, legacy: legacyPipedream,
    env: { ...env, MATRIX_NATIVE_MOBILE_TARGET: nativeMobileTarget },
    resolveUserId: async c => resolveIntegrationUserId(c.get('platformUserId') as string | undefined, c.get('platformHandle') as string | undefined) });
  const isLegacyGmailRetired = createLegacyGmailRetirement({ flags: serverFlags, gmail, users: trustedPlatformDb });
  workspace = workspaceConfig ? await createPlatformGoogleWorkspace({
    config: workspaceConfig,
    module: await loadModule<GatewayGoogleWorkspaceModule>('../../gateway/dist/integrations/google-workspace/startup.js'),
    db, users: trustedPlatformDb, env: env, flags: serverFlags, nativeMobileTarget,
    maintenance: backgroundWorkersEnabled,
  }) : undefined;
  const googleWorkspace = workspace?.runtime;
  const coreConnectedAppDeps = legacyPipedream || googleWorkspace ? {
    db: trustedPlatformDb, pipedream: legacyPipedream, googleWorkspace, isLegacyGmailRetired,
  } : undefined;
  const verifiedConnectedWebhook = legacyPipedream && env.ACCOUNT_DELETION_SECRET !== undefined
    ? createAccountDeletionIntegrationWebhookAdmission({ db, pipedream: legacyPipedream, env: env }) : undefined;
  const webhookSecret = integrationConfig?.pipedreamWebhookSecret ?? '';
  const resolveIntegrationUserId = async (clerkUserId: string | undefined, handle: string | undefined) => {
    if (!clerkUserId) return null;
    const existing = await trustedPlatformDb.getUserByClerkId(clerkUserId);
    if (existing) return existing.id;
    if (!handle) return null;

    const owner =
      (await getRunningUserMachineByHandle(db, handle)) ??
      (await getContainer(db, handle));
    if (!owner || owner.clerkUserId !== clerkUserId) {
      return null;
    }

    const user = await trustedPlatformDb.ensureUser({
      clerkId: clerkUserId,
      handle,
      displayName: handle,
      email: `${handle}@matrix-os.local`,
      containerId: `platform:${clerkUserId}`,
    });
    return user.id;
  };

  const integrationRoutes = createIntegrationRoutes({
    nativeMobileTarget,
    db: trustedPlatformDb,
    pipedream: legacyPipedream,
    nativeGmailTransport: gmail.nativeGmailTransport,
    isLegacyGmailRetired,
    nativeGmail: gmail.oauth,
    googleWorkspace,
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
    ...(env.CUSTOM_MCP_ENABLED === 'true' ? { mcpPresetBroker: managedMcpPresetProxy } : {}),
  });
  const internalIntegrationRoutes = createIntegrationRoutes({
    nativeMobileTarget,
    resolveManagedRoute,
    db: trustedPlatformDb,
    googleCollection: createPlatformGoogleCollectionAdmission({ integrationDb: trustedPlatformDb, platformSecret,
      createAdmission: createGoogleCollectionAdmissionForPlatform }),
    pipedream: legacyPipedream,
    nativeGmailTransport: gmail.nativeGmailTransport,
    isLegacyGmailRetired,
    nativeGmail: gmail.oauth,
    googleWorkspace,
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
    ...(env.CUSTOM_MCP_ENABLED === 'true' ? { mcpPresetBroker: managedMcpPresetProxy } : {}),
  });
  const previewDriveIntegration = legacyPipedream || googleWorkspace ? createPreviewDriveIntegration({
    db: trustedPlatformDb, pipedream: legacyPipedream, googleWorkspace,
    resolveUserId: actorId => resolveIntegrationUserId(actorId, undefined),
    getService, getAction, executeAction: executeIntegrationAction,
  }) : undefined;

  return {
    integrationRoutes, internalIntegrationRoutes, previewDriveIntegration, coreConnectedAppDeps, integrationShutdown,
    gmailLaunchRoutes: gmail.launchRoutes, deletionNativeGmail: gmail.cleanup,
    deletionPipedream: legacyPipedream, deletionWorkspace: googleWorkspace,
  };
}
