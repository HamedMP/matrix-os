import { CLICKUP_CONNECT_CALLBACK_PATH, TODOIST_CONNECT_CALLBACK_PATH, HUBSPOT_CONNECT_CALLBACK_PATH, STRIPE_CONNECT_CALLBACK_PATH, XERO_CONNECT_CALLBACK_PATH, QUICKBOOKS_CONNECT_CALLBACK_PATH, ZOOM_CONNECT_CALLBACK_PATH, ZOOM_DEAUTHORIZATION_PATH, X_CONNECT_CALLBACK_PATH, AIRTABLE_CALLBACK_PATH, ASANA_CONNECT_CALLBACK_PATH, BOX_CONNECT_CALLBACK_PATH, DISCORD_CONNECT_CALLBACK_PATH, DROPBOX_CONNECT_CALLBACK_PATH, GITHUB_CONNECT_CALLBACK_PATH, GOOGLE_WORKSPACE_CALLBACK_PATH, INTERCOM_CONNECT_CALLBACK_PATH, JIRA_CONNECT_CALLBACK_PATH, LINEAR_CALLBACK_PATH, NOTION_CALLBACK_PATH, SLACK_CONNECT_CALLBACK_PATH, ZENDESK_CONNECT_CALLBACK_PATH, isMatrixOAuthAuthorizePath } from '@matrix-os/contracts';
import { postHogRestChoiceState } from "@matrix-os/contracts/integration-marketplace";

/** Public only because authorization is an expiring, one-use stored consent state. */
export function isGmailOAuthCallback(method: string, path: string): boolean {
  return method === 'GET' && path === '/api/integrations/gmail/oauth/callback';
}

export function isMatrixOAuthCallback(method: string, path: string): boolean {
  return method === 'GET' && (path === GOOGLE_WORKSPACE_CALLBACK_PATH || path === LINEAR_CALLBACK_PATH || path === SLACK_CONNECT_CALLBACK_PATH
    || path === DISCORD_CONNECT_CALLBACK_PATH || path === GITHUB_CONNECT_CALLBACK_PATH || path === NOTION_CALLBACK_PATH || path === JIRA_CONNECT_CALLBACK_PATH || path === DROPBOX_CONNECT_CALLBACK_PATH
    || path === BOX_CONNECT_CALLBACK_PATH || path === ZENDESK_CONNECT_CALLBACK_PATH
    || path === ASANA_CONNECT_CALLBACK_PATH || path === INTERCOM_CONNECT_CALLBACK_PATH || path === AIRTABLE_CALLBACK_PATH
    || path === CLICKUP_CONNECT_CALLBACK_PATH
    || path === TODOIST_CONNECT_CALLBACK_PATH
    || path === HUBSPOT_CONNECT_CALLBACK_PATH
    || path === STRIPE_CONNECT_CALLBACK_PATH
    || path === XERO_CONNECT_CALLBACK_PATH
    || path === QUICKBOOKS_CONNECT_CALLBACK_PATH
    || path === ZOOM_CONNECT_CALLBACK_PATH
    || path === X_CONNECT_CALLBACK_PATH);
}

export function isZoomDeauthorization(method: string, path: string): boolean {
  return method === 'POST' && path === ZOOM_DEAUTHORIZATION_PATH;
}

export function matrixOAuthSignInReturn(method: string, requestUrl: string): string | null {
  const url = new URL(requestUrl);
  if (method !== 'GET' || url.hash || url.username || url.password || !isMatrixOAuthAuthorizePath(url.pathname) || url.searchParams.size !== 1) return null;
  const state = url.searchParams.get('state');
  return state && /^[A-Za-z0-9_-]{43}$/.test(state) ? `${url.pathname}?state=${state}` : null;
}

/** Secret-bound receipt authentication happens inside this exact POST handler. */
export function isGmailPipedreamCallback(method: string, path: string): boolean {
  return method === "POST" && path === "/api/integrations/gmail/pipedream/callback";
}

/** The signed regional consent launch can survive browser sign-in at this exact path. */
export function postHogRestSignInReturn(method: string, rawUrl: string): string | null {
  if (method !== "GET") return null;
  try {
    const url = new URL(rawUrl, "https://app.matrix-os.com");
    const state = postHogRestChoiceState(url);
    return state ? `${url.pathname}?state=${state}` : null;
  } catch (error: unknown) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}
