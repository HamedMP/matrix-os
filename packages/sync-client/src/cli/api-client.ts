import { createMatrixClient, createTokenAuth, MatrixClientError, type ClientAuth } from "@matrix-os/client";
import { API_TOKEN_SECRET_PATTERN } from "@matrix-os/contracts/public-api";
import { resolveCliProfile } from "./profiles.js";
import { requireCliAuthToken } from "./auth-state.js";

/**
 * How generated API commands authenticate (spec 2773 M1): `MATRIX_TOKEN` (an
 * `mtx_` token, from the environment only, never argv) or the CLI profile's
 * session.
 */
export async function cliApiClient(args: Record<string, unknown>, options: { session?: boolean } = {}) {
  return (await cliApiConnection(args, options)).client;
}

/** The client plus, for an `mtx_` token, the scopes it holds (null with a session: all of the owner's). */
export async function cliApiConnection(args: Record<string, unknown>, options: { session?: boolean } = {}) {
  const profile = await resolveCliProfile(args);
  const envToken = process.env.MATRIX_TOKEN?.trim();
  let auth: ClientAuth;
  let scopes: () => string[] | null = () => null;
  if (envToken && !options.session) {
    if (!API_TOKEN_SECRET_PATTERN.test(envToken)) throw new MatrixClientError("unauthorized");
    const tokenAuth = createTokenAuth({ platformUrl: profile.platformUrl, token: envToken });
    auth = { kind: "bearer", token: tokenAuth };
    scopes = tokenAuth.grantedScopes;
    await tokenAuth();
  } else {
    auth = { kind: "bearer", token: await requireCliAuthToken(profile) };
  }
  return { client: createMatrixClient({ platformUrl: profile.platformUrl, gatewayUrl: profile.gatewayUrl, auth }), scopes };
}
