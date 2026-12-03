import { z } from 'zod/v4';
import { timingSafeTokenEquals } from './platform-token.js';
import type { GoogleWorkspaceService, NativeMobileTarget } from '@matrix-os/contracts';
import type { PlatformDB } from './db.js';
import { withAccountDeletionOwnerLock } from './account-deletion/admission.js';
import { PLATFORM_FEATURE_FLAGS, resolveRuntimeSwitch, type PlatformFeatureFlag, type ServerFeatureFlags } from './feature-flags/server-flags.js';
import { appOrigin } from './origins.js';

export const isWorkspaceProviderAccount = (accountId: string) => accountId.startsWith('matrix_google_workspace_');

const clientId = z.string().max(512).regex(/^\d+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/).optional();
const clientSecret = z.string().min(1).max(4096).regex(/^[^\s\x00-\x1f\x7f]+$/).optional();
const config = z.strictObject({ clientId, clientSecret, calendarClientId: clientId, calendarClientSecret: clientSecret,
  docsClientId: clientId, docsClientSecret: clientSecret, sheetsClientId: clientId, sheetsClientSecret: clientSecret,
  contactsClientId: clientId, contactsClientSecret: clientSecret,
  slidesClientId: clientId, slidesClientSecret: clientSecret,
  redirectUri: z.url(), encryptionKey: z.string().min(43).max(64) }).refine(value =>
  !!value.clientId === !!value.clientSecret && !!value.calendarClientId === !!value.calendarClientSecret
  && !!value.docsClientId === !!value.docsClientSecret && !!value.sheetsClientId === !!value.sheetsClientSecret
  && !!value.contactsClientId === !!value.contactsClientSecret && !!value.slidesClientId === !!value.slidesClientSecret);

export function loadGoogleWorkspaceConfig(env: NodeJS.ProcessEnv) {
  const credentials = {
    clientId: env.GOOGLE_DRIVE_OAUTH_CLIENT_ID || undefined,
    clientSecret: env.GOOGLE_DRIVE_OAUTH_CLIENT_SECRET || undefined,
    calendarClientId: env.GOOGLE_CALENDAR_OAUTH_CLIENT_ID || undefined,
    calendarClientSecret: env.GOOGLE_CALENDAR_OAUTH_CLIENT_SECRET || undefined,
    docsClientId: env.GOOGLE_DOCS_OAUTH_CLIENT_ID || undefined,
    docsClientSecret: env.GOOGLE_DOCS_OAUTH_CLIENT_SECRET || undefined,
    sheetsClientId: env.GOOGLE_SHEETS_OAUTH_CLIENT_ID || undefined,
    sheetsClientSecret: env.GOOGLE_SHEETS_OAUTH_CLIENT_SECRET || undefined,
    contactsClientId: env.GOOGLE_CONTACTS_OAUTH_CLIENT_ID || undefined,
    contactsClientSecret: env.GOOGLE_CONTACTS_OAUTH_CLIENT_SECRET || undefined,
    slidesClientId: env.GOOGLE_SLIDES_OAUTH_CLIENT_ID || undefined,
    slidesClientSecret: env.GOOGLE_SLIDES_OAUTH_CLIENT_SECRET || undefined,
  };
  if (!Object.values(credentials).some(Boolean)) return undefined;
  // Google revocation invalidates every grant across the project's OAuth clients.
  const projects = [credentials.clientId, credentials.calendarClientId, credentials.docsClientId,
    credentials.sheetsClientId, credentials.contactsClientId, credentials.slidesClientId, env.GMAIL_OAUTH_CLIENT_ID]
    .flatMap(id => id ? [id.split('-', 1)[0]] : []);
  const value = config.safeParse({ ...credentials,
    redirectUri: env.GOOGLE_WORKSPACE_OAUTH_CALLBACK_URL, encryptionKey: env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}/api/integrations/google-workspace/oauth/callback`
    || [env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.MCP_CREDENTIAL_ENCRYPTION_KEY, env.PIPEDREAM_CLIENT_SECRET,
    env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET, credentials.clientSecret, credentials.calendarClientSecret,
    credentials.docsClientSecret, credentials.sheetsClientSecret, credentials.contactsClientSecret, credentials.slidesClientSecret]
    .some(secret => secret && timingSafeTokenEquals(env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, secret))
    || projects.some((project, index) => projects.indexOf(project) !== index)) {
    throw new Error('Workspace integration configuration unavailable');
  }
  return value.data;
}

type WorkspaceConfig = NonNullable<ReturnType<typeof loadGoogleWorkspaceConfig>>;
export interface PlatformGoogleWorkspace {
  execute(owner: string, connection: { id: string; user_id: string; service: string; pipedream_account_id: string }, input: {
    actionId: string; params?: Record<string, unknown>;
  }): Promise<{ data: unknown }>;
  legacyRetired(owner: string, service: string): Promise<boolean>;
  revoke(owner: string, service: GoogleWorkspaceService, id: string): Promise<boolean>;
}
export interface GatewayGoogleWorkspaceModule {
  createConfiguredGoogleWorkspace(options: WorkspaceConfig & {
    db: unknown; nativeMobileTarget?: NativeMobileTarget; maintenance: boolean;
    isEnabled(owner: string, service: GoogleWorkspaceService): Promise<boolean>;
    isLegacyRetired(owner: string, service: GoogleWorkspaceService): Promise<boolean>;
    admit<T>(owner: string, work: () => Promise<T>): Promise<T>;
  }): Promise<{ runtime: PlatformGoogleWorkspace; close(): Promise<void> }>;
}

export async function createPlatformGoogleWorkspace(options: {
  config: WorkspaceConfig; module: GatewayGoogleWorkspaceModule; db: PlatformDB;
  users: { getUserById(id: string): Promise<{ clerk_id: string } | null> };
  env: NodeJS.ProcessEnv; flags: ServerFeatureFlags; nativeMobileTarget?: NativeMobileTarget; maintenance: boolean;
}) {
  const { config, module, db, users, env, flags, nativeMobileTarget, maintenance } = options;
  const installed = {
    google_drive: config.clientId ? {
      consent: PLATFORM_FEATURE_FLAGS.googleDriveOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.googleDrivePipedreamRetired,
    } : undefined,
    google_calendar: config.calendarClientId ? {
      consent: PLATFORM_FEATURE_FLAGS.googleCalendarOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.googleCalendarPipedreamRetired,
    } : undefined,
    google_docs: config.docsClientId ? {
      consent: PLATFORM_FEATURE_FLAGS.googleDocsOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.googleDocsPipedreamRetired,
    } : undefined,
    google_contacts: config.contactsClientId ? {
      consent: PLATFORM_FEATURE_FLAGS.googleContactsOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.googleContactsPipedreamRetired,
    } : undefined,
    google_sheets: config.sheetsClientId ? {
      consent: PLATFORM_FEATURE_FLAGS.googleSheetsOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.googleSheetsPipedreamRetired,
    } : undefined,
    google_slides: config.slidesClientId ? {
      consent: PLATFORM_FEATURE_FLAGS.googleSlidesOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.googleSlidesPipedreamRetired,
    } : undefined,
  };
  const flagForOwner = async (id: string, flag: PlatformFeatureFlag | undefined) => {
    if (!flag) return false;
    const owner = await users.getUserById(id);
    if (!owner) return false;
    return resolveRuntimeSwitch(flags, { flag, whenUnknown: false, whenUnconfigured: false }, { distinctId: owner.clerk_id });
  };
  return module.createConfiguredGoogleWorkspace({ ...config, db: users, nativeMobileTarget, maintenance,
    isEnabled: (id, service) => flagForOwner(id, installed[service]?.consent),
    isLegacyRetired: (id, service) => flagForOwner(id, installed[service]?.retirePipedream),
    admit: async (id, work) => {
      const owner = await users.getUserById(id);
      if (!owner) throw new Error('Integration owner unavailable');
      return withAccountDeletionOwnerLock(db, owner.clerk_id, async (_trx, admission) => {
        if (!admission.newWorkAllowed) throw new Error('Integration owner unavailable');
        return work();
      }, env);
    },
  });
}
