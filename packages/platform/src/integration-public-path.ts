/** Public only because authorization is an expiring, one-use stored consent state. */
export function isGmailOAuthCallback(method: string, path: string): boolean {
  return method === 'GET' && path === '/api/integrations/gmail/oauth/callback';
}

export function isGoogleWorkspaceOAuthCallback(method: string, path: string): boolean {
  return method === 'GET' && path === '/api/integrations/google-workspace/oauth/callback';
}

export function googleWorkspaceOAuthSignInReturn(method: string, requestUrl: string): string | null {
  const url = new URL(requestUrl);
  if (method !== 'GET' || url.hash || url.username || url.password || url.pathname !== '/api/integrations/google-workspace/oauth/authorize' || url.searchParams.size !== 1) return null;
  const state = url.searchParams.get('state');
  return state && /^[A-Za-z0-9_-]{43}$/.test(state) ? `${url.pathname}?state=${state}` : null;
}

/** Secret-bound receipt authentication happens inside this exact POST handler. */
export function isGmailPipedreamCallback(method: string, path: string): boolean {
  return method === "POST" && path === "/api/integrations/gmail/pipedream/callback";
}
