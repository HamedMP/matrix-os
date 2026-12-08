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
  const profile = await resolveCliProfile(args);
  const envToken = process.env.MATRIX_TOKEN?.trim();
  let auth: ClientAuth;
  if (envToken && !options.session) {
    if (!API_TOKEN_SECRET_PATTERN.test(envToken)) throw new MatrixClientError("unauthorized");
    auth = { kind: "bearer", token: createTokenAuth({ platformUrl: profile.platformUrl, token: envToken }) };
  } else {
    auth = { kind: "bearer", token: await requireCliAuthToken(profile) };
  }
  return createMatrixClient({ platformUrl: profile.platformUrl, gatewayUrl: profile.gatewayUrl, auth });
}
