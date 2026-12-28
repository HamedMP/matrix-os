import {
  createClerkAuth,
  createClerkSessionRevoker,
  resolveClerkVerificationConfig,
  type ClerkAuth,
} from './clerk-auth.js';
import { createClerkPartyPolicy, loadClerkPartiesConfig } from './clerk-parties.js';
import { logEvent } from './structured-log.js';

/** The platform's one Clerk verifier, with the list of pages it takes sign-ins from. */
export async function loadPlatformClerkAuth(env: NodeJS.ProcessEnv = process.env): Promise<ClerkAuth | undefined> {
  const config = resolveClerkVerificationConfig(env);
  if (!config) return undefined;
  const parties = loadClerkPartiesConfig(env);
  logEvent(parties.unusable > 0 ? 'WARNING' : 'INFO', 'auth.clerk_parties_loaded', {
    mode: parties.mode, origins: parties.parties.join(' '), originCount: parties.parties.length, unusable: parties.unusable,
  });
  const { verifyToken } = await import('@clerk/backend');
  return createClerkAuth({
    verifyToken: async (token: string) => {
      const payload = await verifyToken(token, config.verifyTokenOptions);
      return payload as { sub: string; [key: string]: unknown };
    },
    partyPolicy: createClerkPartyPolicy(parties),
    ...(config.sessionRevocationSecret
      ? { revokeSession: createClerkSessionRevoker({ secretKey: config.sessionRevocationSecret }) }
      : {}),
  });
}
