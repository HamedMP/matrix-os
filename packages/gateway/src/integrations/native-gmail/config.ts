import { loadNativeGmailPilotIds } from './policy.js';
import { parseCustomMcpEncryptionKey } from '../custom-mcp/crypto.js';

// Keep the same origin precedence as platform/origins.ts and gmail-browser-handoff.ts.
// Approval URLs require a bare HTTPS origin. Do not strip paths, credentials or control characters.
export function gmailHttpsOrigin(raw = 'https://app.matrix-os.com'): string {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || (raw !== url.origin && raw !== url.origin + '/')) throw new Error('Invalid Gmail origin');
  return url.origin;
}

export function loadNativeGmailConfig(env: NodeJS.ProcessEnv) {
  const retained = [env.GMAIL_OAUTH_CLIENT_ID, env.GMAIL_OAUTH_CLIENT_SECRET,
    env.GMAIL_OAUTH_CALLBACK_URL, env.GMAIL_CREDENTIAL_ENCRYPTION_KEY].some(value => Boolean(value?.trim()));
  if (env.GMAIL_OAUTH_ENABLED !== 'true' && !retained) return null;
  try {
    const clientId = env.GMAIL_OAUTH_CLIENT_ID;
    const clientSecret = env.GMAIL_OAUTH_CLIENT_SECRET;
    const redirectUri = env.GMAIL_OAUTH_CALLBACK_URL;
    const rawKey = env.GMAIL_CREDENTIAL_ENCRYPTION_KEY;
    if (!clientId || clientId.length > 512 || !clientSecret || clientSecret.length > 2048 || !redirectUri || !rawKey) throw new Error();
    const redirect = new URL(redirectUri);
    if (redirect.protocol !== 'https:' || redirectUri !== redirect.origin + '/api/integrations/gmail/oauth/callback') throw new Error();
    // Revocation after a rollback uses no browser redirects, even if the old hosts were retired.
    const enabled = env.GMAIL_OAUTH_ENABLED === 'true';
    const browserOrigin = enabled ? gmailHttpsOrigin(env.MATRIX_APP_ORIGIN ?? env.NEXT_PUBLIC_MATRIX_APP_URL) : undefined;
    if (browserOrigin && redirect.origin !== browserOrigin) {
      const apiOrigin = gmailHttpsOrigin(env.MATRIX_API_ORIGIN ?? env.PLATFORM_PUBLIC_URL ?? 'https://api.matrix-os.com');
      if (redirect.origin !== apiOrigin) throw new Error();
    }
    const encryptionKey = parseCustomMcpEncryptionKey(rawKey);
    const others = [env.PLATFORM_SECRET, env.MCP_CREDENTIAL_ENCRYPTION_KEY, env.PIPEDREAM_CLIENT_SECRET, env.STRIPE_SECRET_KEY, env.ACCOUNT_DELETION_SECRET, clientSecret];
    if (others.some(secret => Boolean(secret) && secret === rawKey)) throw new Error();
    if (env.MCP_CREDENTIAL_ENCRYPTION_KEY
      && encryptionKey.equals(parseCustomMcpEncryptionKey(env.MCP_CREDENTIAL_ENCRYPTION_KEY))) throw new Error();
    const pilotClerkIds = enabled ? loadNativeGmailPilotIds(env.GMAIL_OAUTH_INTERNAL_CLERK_IDS) : Object.freeze([] as string[]);
    return { clientId, clientSecret, browserOrigin, redirectUri, encryptionKey, pilotClerkIds };
  } catch (error) {
    console.error('[native-gmail] Configuration rejected:', error instanceof Error ? error.name : 'Unknown error');
    throw new Error('Gmail OAuth configuration unavailable');
  }
}
