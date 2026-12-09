import { createMatrixClient, createTokenAuth, MatrixClientError, type ClientAuth } from "@matrix-os/client";
import { API_TOKEN_SECRET_PATTERN } from "@matrix-os/contracts/public-api";
import { resolveCliProfile } from "./profiles.js";
import { requireCliAuthToken } from "./auth-state.js";

type CliApiOptions = { session?: boolean; gateway?: boolean; transport?: "cli" | "mcp" };
export const computerArg = { type: "string", required: false, description: "Runtime slot from matrix computers ls" } as const;

export class ComputerRequiredError extends MatrixClientError {
  constructor() {
    super("invalid_request");
    this.message = "More than one computer is authorized. Choose one with --computer <slot>.";
  }
}

/**
 * How generated API commands authenticate (spec 2773 M1): `MATRIX_TOKEN` (an
 * `mtx_` token, from the environment only, never argv) or the CLI profile's
 * session.
 */
export async function cliApiClient(args: Record<string, unknown>, options: CliApiOptions = {}) {
  return (await cliApiConnection(args, options)).client;
}

/** The client plus, for an `mtx_` token, the scopes it holds (null with a session: all of the owner's). */
export async function cliApiConnection(args: Record<string, unknown>, options: CliApiOptions = {}) {
  const envToken = process.env.MATRIX_TOKEN?.trim();
  const profile = await resolveCliProfile(args);
  let auth: Extract<ClientAuth, { kind: "bearer" }>;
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
  const platformUrl = profile.platformUrl;
  let gatewayUrl = profile.gatewayUrl;
  if (options.gateway && (typeof args.computer === "string" || (envToken !== undefined && !options.session))) {
    const inventory = createMatrixClient({ platformUrl, auth, fetch: tagged });
    try {
      if (typeof args.computer === "string") {
        gatewayUrl = new URL((await inventory.computers.get(args.computer)).gatewayPath, platformUrl).href;
      } else {
        const { items, nextCursor } = await inventory.computers.list({ limit: 2 });
        if (items.length > 1 || nextCursor) throw new ComputerRequiredError();
        if (!items[0]) throw new MatrixClientError("not_found");
        gatewayUrl = new URL(items[0].gatewayPath, platformUrl).href;
      }
    } finally { inventory.dispose(); }
  }
  return {
    client: createMatrixClient({ platformUrl, gatewayUrl, auth, fetch: tagged }), scopes, gatewayUrl,
    bearer: async () => typeof auth.token === "string" ? auth.token : auth.token(),
  };
}
