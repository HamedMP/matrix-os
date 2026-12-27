import { z } from 'zod/v4';
import { timingSafeTokenEquals } from './platform-token.js';
import type { NativeMobileTarget } from '@matrix-os/contracts';
import type { PlatformDB } from './db.js';
import { withAccountDeletionOwnerLock } from './account-deletion/admission.js';
import { PLATFORM_FEATURE_FLAGS, resolveRuntimeSwitch, type ServerFeatureFlags } from './feature-flags/server-flags.js';
import { appOrigin } from './origins.js';

export const isWorkspaceProviderAccount = (accountId: string) => accountId.startsWith('matrix_google_workspace_');

const config = z.strictObject({ clientId: z.string().max(512).regex(/^\d+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/),
  clientSecret: z.string().min(1).max(4096).regex(/^[^\s\x00-\x1f\x7f]+$/), redirectUri: z.url(), encryptionKey: z.string().min(43).max(64) });
export function loadGoogleWorkspaceConfig(env: NodeJS.ProcessEnv) {
  if (![env.GOOGLE_DRIVE_OAUTH_CLIENT_ID, env.GOOGLE_DRIVE_OAUTH_CLIENT_SECRET].some(Boolean)) return undefined;
  const value = config.safeParse({ clientId: env.GOOGLE_DRIVE_OAUTH_CLIENT_ID, clientSecret: env.GOOGLE_DRIVE_OAUTH_CLIENT_SECRET,
    redirectUri: env.GOOGLE_WORKSPACE_OAUTH_CALLBACK_URL, encryptionKey: env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY });
  if (!value.success || value.data.redirectUri !== `${appOrigin(env)}/api/integrations/google-workspace/oauth/callback`
    || [env.GMAIL_CREDENTIAL_ENCRYPTION_KEY, env.MCP_CREDENTIAL_ENCRYPTION_KEY, env.PIPEDREAM_CLIENT_SECRET,
    env.PLATFORM_SECRET, env.PLATFORM_JWT_SECRET, env.GOOGLE_DRIVE_OAUTH_CLIENT_SECRET]
    .some(secret => secret && timingSafeTokenEquals(env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY, secret))
    || (env.GMAIL_OAUTH_CLIENT_ID && value.data.clientId.split('-', 1)[0] === env.GMAIL_OAUTH_CLIENT_ID.split('-', 1)[0])) {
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
  revoke(owner: string, service: 'google_drive' | 'google_calendar', id: string): Promise<boolean>;
}
export interface GatewayGoogleWorkspaceModule {
  createConfiguredGoogleWorkspace(options: WorkspaceConfig & {
    db: unknown; nativeMobileTarget?: NativeMobileTarget; maintenance: boolean;
    isEnabled(owner: string, service: 'google_drive' | 'google_calendar'): Promise<boolean>;
    isLegacyRetired(owner: string, service: 'google_drive' | 'google_calendar'): Promise<boolean>;
    admit<T>(owner: string, work: () => Promise<T>): Promise<T>;
  }): Promise<{ runtime: PlatformGoogleWorkspace; close(): Promise<void> }>;
}

export async function createPlatformGoogleWorkspace(options: {
  config: WorkspaceConfig; module: GatewayGoogleWorkspaceModule; db: PlatformDB;
  users: { getUserById(id: string): Promise<{ clerk_id: string } | null> };
  env: NodeJS.ProcessEnv; flags: ServerFeatureFlags; nativeMobileTarget?: NativeMobileTarget; maintenance: boolean;
}) {
  const { config, module, db, users, env, flags, nativeMobileTarget, maintenance } = options;
  return module.createConfiguredGoogleWorkspace({ ...config, db: users, nativeMobileTarget, maintenance,
    isEnabled: async (id, service) => {
      const owner = await users.getUserById(id);
      if (!owner || service !== 'google_drive') return false;
      return resolveRuntimeSwitch(flags, { flag: PLATFORM_FEATURE_FLAGS.googleDriveOAuth, whenUnknown: false, whenUnconfigured: false },
        { distinctId: owner.clerk_id });
    },
    isLegacyRetired: async (id, service) => {
      const owner = await users.getUserById(id);
      if (!owner || service !== 'google_drive') return false;
      return resolveRuntimeSwitch(flags, { flag: PLATFORM_FEATURE_FLAGS.googleDrivePipedreamRetired, whenUnknown: false, whenUnconfigured: false },
        { distinctId: owner.clerk_id });
    },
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
