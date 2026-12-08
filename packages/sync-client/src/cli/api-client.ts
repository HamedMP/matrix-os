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
export async function cliApiConnection(args: Record<string, unknown>, options: { session?: boolean; transport?: "cli" | "mcp" } = {}) {
  const envToken = process.env.MATRIX_TOKEN?.trim();
  const profile = await resolveCliProfile(args);
  let auth: ClientAuth;
  let scopes: () => string[] | null = () => null;
  if (envToken !== undefined && !options.session) {
    if (!API_TOKEN_SECRET_PATTERN.test(envToken)) throw new MatrixClientError("unauthorized");
    const tokenAuth = createTokenAuth({ platformUrl: profile.platformUrl, token: envToken });
    auth = { kind: "bearer", token: tokenAuth };
    scopes = tokenAuth.grantedScopes;
    await tokenAuth();
  } else {
    auth = { kind: "bearer", token: await requireCliAuthToken(profile) };
  }
  // Tells the gateway which client sent a call, for its sampled public_api_call event (spec 2773).
  const transport = options.transport ?? "cli";
  const tagged: typeof fetch = (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("x-matrix-transport", transport);
    return fetch(input, { ...init, headers, signal: init?.signal ?? AbortSignal.timeout(60_000) });
  };
  return { client: createMatrixClient({ platformUrl: profile.platformUrl, gatewayUrl: profile.gatewayUrl, auth, fetch: tagged }), scopes };
}
