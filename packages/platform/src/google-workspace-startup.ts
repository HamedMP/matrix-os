import type { NativeMobileTarget, WorkspaceOAuthService } from '@matrix-os/contracts';
import type { PlatformDB } from './db.js';
import { withAccountDeletionOwnerLock } from './account-deletion/admission.js';
import { PLATFORM_FEATURE_FLAGS, resolveRuntimeSwitch, type PlatformFeatureFlag, type ServerFeatureFlags } from './feature-flags/server-flags.js';
import type { WorkspaceProviderConfigs } from './workspace-oauth-config.js';

export { isWorkspaceAccountId as isWorkspaceProviderAccount } from '@matrix-os/contracts';
export {
  loadGoogleWorkspaceConfig,
  loadLinearConfig,
  loadSlackConnectConfig,
  loadDiscordConnectConfig,
  loadGitHubConnectConfig,
  loadNotionConfig,
  loadJiraConnectConfig,
  loadDropboxConnectConfig,
  loadBoxConnectConfig,
  loadZendeskConnectConfig,
  loadAsanaConnectConfig,
  loadIntercomConnectConfig,
  loadAirtableConfig,
  loadClickUpConnectConfig,
  loadTodoistConnectConfig,
  loadHubSpotConnectConfig,
  loadStripeConnectConfig,
  loadXeroConnectConfig,
  loadQuickBooksConnectConfig,
  loadZoomConnectConfig,
  loadXConnectConfig,
  loadPlatformWorkspaceConfig,
} from './workspace-oauth-config.js';

export interface PlatformGoogleWorkspace {
  execute(owner: string, connection: { id: string; user_id: string; service: string; pipedream_account_id: string }, input: {
    actionId: string; params?: Record<string, unknown>;
  }): Promise<{ data: unknown }>;
  legacyRetired(owner: string, service: string): Promise<boolean>;
  recoverLinearIssue?(owner: string): Promise<void>;
  revoke(owner: string, service: WorkspaceOAuthService, id: string): Promise<boolean>;
}
export interface GatewayGoogleWorkspaceModule {
  createConfiguredGoogleWorkspace(options: WorkspaceProviderConfigs & {
    db: unknown; nativeMobileTarget?: NativeMobileTarget; maintenance: boolean;
    isEnabled(owner: string, service: WorkspaceOAuthService): Promise<boolean>;
    isLegacyRetired(owner: string, service: WorkspaceOAuthService): Promise<boolean>;
    admit<T>(owner: string, work: () => Promise<T>): Promise<T>;
  }): Promise<{ runtime: PlatformGoogleWorkspace; close(): Promise<void> }>;
}

export async function createPlatformGoogleWorkspace(options: {
  config: WorkspaceProviderConfigs; module: GatewayGoogleWorkspaceModule; db: PlatformDB;
  users: { getUserById(id: string): Promise<{ clerk_id: string } | null> };
  env: NodeJS.ProcessEnv; flags: ServerFeatureFlags; nativeMobileTarget?: NativeMobileTarget; maintenance: boolean;
}) {
  const { config, module, db, users, env, flags, nativeMobileTarget, maintenance } = options;
  const installed = {
    google_drive: config.googleDrive?.clientId ? {
      consent: PLATFORM_FEATURE_FLAGS.googleDriveOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.googleDrivePipedreamRetired,
    } : undefined,
    google_calendar: config.googleDrive?.calendarClientId ? {
      consent: PLATFORM_FEATURE_FLAGS.googleCalendarOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.googleCalendarPipedreamRetired,
    } : undefined,
    google_docs: config.googleDrive?.docsClientId ? {
      consent: PLATFORM_FEATURE_FLAGS.googleDocsOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.googleDocsPipedreamRetired,
    } : undefined,
    google_contacts: config.googleDrive?.contactsClientId ? {
      consent: PLATFORM_FEATURE_FLAGS.googleContactsOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.googleContactsPipedreamRetired,
    } : undefined,
    google_slides: config.googleDrive?.slidesClientId ? {
      consent: PLATFORM_FEATURE_FLAGS.googleSlidesOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.googleSlidesPipedreamRetired,
    } : undefined,
    google_sheets: config.googleDrive?.sheetsClientId ? {
      consent: PLATFORM_FEATURE_FLAGS.googleSheetsOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.googleSheetsPipedreamRetired,
    } : undefined,
    linear: config.linear ? {
      consent: PLATFORM_FEATURE_FLAGS.linearOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.linearPipedreamRetired,
    } : undefined,
    slack: config.slack ? {
      consent: PLATFORM_FEATURE_FLAGS.slackConnectOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.slackConnectPipedreamRetired,
    } : undefined,
    discord: config.discord ? {
      consent: PLATFORM_FEATURE_FLAGS.discordConnectOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.discordConnectPipedreamRetired,
    } : undefined,
    github: config.github ? {
      consent: PLATFORM_FEATURE_FLAGS.gitHubConnectOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.gitHubConnectPipedreamRetired,
    } : undefined,
    box: config.box ? {
      consent: PLATFORM_FEATURE_FLAGS.boxConnectOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.boxConnectPipedreamRetired,
    } : undefined,
    clickup: config.clickup ? {
      consent: PLATFORM_FEATURE_FLAGS.clickupConnectOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.clickupConnectPipedreamRetired,
    } : undefined,
    todoist: config.todoist ? {
      consent: PLATFORM_FEATURE_FLAGS.todoistConnectOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.todoistConnectPipedreamRetired,
    } : undefined,
    hubspot: config.hubspot ? {
      consent: PLATFORM_FEATURE_FLAGS.hubspotConnectOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.hubspotConnectPipedreamRetired,
    } : undefined,
    stripe: config.stripe ? {
      consent: PLATFORM_FEATURE_FLAGS.stripeConnectOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.stripeConnectPipedreamRetired,
    } : undefined,
    xero_accounting_api: config.xero ? {
      consent: PLATFORM_FEATURE_FLAGS.xeroConnectOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.xeroConnectPipedreamRetired,
    } : undefined,
    quickbooks: config.quickbooks ? {
      consent: PLATFORM_FEATURE_FLAGS.quickbooksConnectOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.quickbooksConnectPipedreamRetired,
    } : undefined,
    zoom: config.zoom ? {
      consent: PLATFORM_FEATURE_FLAGS.zoomConnectOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.zoomConnectPipedreamRetired,
    } : undefined,
    twitter: config.twitter ? {
      consent: PLATFORM_FEATURE_FLAGS.xConnectOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.xConnectPipedreamRetired,
    } : undefined,
    airtable: config.airtable ? {
      consent: PLATFORM_FEATURE_FLAGS.airtableOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.airtablePipedreamRetired,
    } : undefined,
    intercom: config.intercom ? {
      consent: PLATFORM_FEATURE_FLAGS.intercomConnectOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.intercomConnectPipedreamRetired,
    } : undefined,
    asana: config.asana ? {
      consent: PLATFORM_FEATURE_FLAGS.asanaConnectOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.asanaConnectPipedreamRetired,
    } : undefined,
    zendesk: config.zendesk ? {
      consent: PLATFORM_FEATURE_FLAGS.zendeskConnectOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.zendeskConnectPipedreamRetired,
    } : undefined,
    dropbox: config.dropbox ? {
      consent: PLATFORM_FEATURE_FLAGS.dropboxConnectOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.dropboxConnectPipedreamRetired,
    } : undefined,
    jira: config.jira ? {
      consent: PLATFORM_FEATURE_FLAGS.jiraConnectOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.jiraConnectPipedreamRetired,
    } : undefined,
    notion: config.notion ? {
      consent: PLATFORM_FEATURE_FLAGS.notionOAuth,
      retirePipedream: PLATFORM_FEATURE_FLAGS.notionPipedreamRetired,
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
