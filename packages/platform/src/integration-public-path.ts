import { postHogRestChoiceState } from "@matrix-os/contracts/integration-marketplace";

/** Public only because authorization is an expiring, one-use stored consent state. */
export function isGmailOAuthCallback(method: string, path: string): boolean {
  return method === 'GET' && path === '/api/integrations/gmail/oauth/callback';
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
