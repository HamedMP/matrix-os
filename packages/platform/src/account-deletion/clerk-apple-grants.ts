import { z } from 'zod/v4';
import { IdentityRequestError } from './failure.js';

const refusalSchema = z.object({ errors: z.array(z.object({ code: z.string() })).min(1) });
/**
 * Clerk has nothing usable to revoke. Production answers oauth_missing_refresh_token for an account made with
 * native Sign in with Apple; the credential the app captured at sign-in is then the grant to revoke.
 */
const NO_GRANT = ['oauth_missing_access_token', 'oauth_missing_refresh_token'];
/** Documented at https://clerk.com/docs/errors/backend-api. Anything else is logged as "other". */
const KNOWN_REFUSALS = [...NO_GRANT, 'oauth_token_retrieval_error',
  'external_account_missing_refresh_token', 'external_account_not_found', 'oauth_token_provider_not_enabled'];

export interface ClerkAppleGrants {
  tokens: unknown;
  /** Clerk holds no usable Apple grant, as opposed to one it failed to hand over. */
  none: boolean;
}

async function refusalCode(response: Response): Promise<string | undefined> {
  try { return refusalSchema.safeParse(await response.json()).data?.errors[0]?.code; }
  catch (error: unknown) { if (error instanceof SyntaxError) return undefined; throw error; }
}
/**
 * Clerk documents errors, not only an empty list, for a user whose Apple token it cannot return: none was
 * stored (native sign-in sends an identity token, not an OAuth grant) or it can no longer be refreshed.
 * Retrying repairs neither, and Apple TN3194 requires deletion to continue without revocation credentials.
 * Conflicts, rate limits, auth failures, outages and non-Clerk bodies stay retryable errors.
 */
export async function readClerkAppleGrants(response: Response): Promise<ClerkAppleGrants> {
  if (response.ok) {
    const tokens: unknown = await response.json();
    return { tokens, none: Array.isArray(tokens) && !tokens.length };
  }
  const code = [400, 404, 422].includes(response.status) ? await refusalCode(response) : undefined;
  if (code === undefined) throw new IdentityRequestError(response.status);
  console.warn('[account-deletion] Apple grant unavailable', `status=${response.status}`,
    `code=${KNOWN_REFUSALS.includes(code) ? code : 'other'}`);
  return { tokens: [], none: NO_GRANT.includes(code) };
}
