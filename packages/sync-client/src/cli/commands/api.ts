import { defineCommand } from "citty";
import { createMatrixClient, isMatrixClientError, type ClientErrorCode } from "@matrix-os/client";
import { formatCliError, formatCliSuccess } from "../output.js";
import { resolveCliProfile } from "../profiles.js";
import { requireCliAuthToken } from "../auth-state.js";

/** Exit codes of generated API commands (spec 2773 C2). */
export const API_EXIT_CODES = { ok: 0, error: 1, usage: 2, auth: 3, notFound: 4, denied: 5, unavailable: 6 } as const;

export function exitCodeFor(code: ClientErrorCode | string): number {
  switch (code) {
    case "unauthorized": case "not_authenticated": case "auth_expired": return API_EXIT_CODES.auth;
    case "not_found": return API_EXIT_CODES.notFound;
    case "denied": case "undeclared": case "approval_required": return API_EXIT_CODES.denied;
    case "unavailable": case "timeout": case "offline": return API_EXIT_CODES.unavailable;
    case "invalid_request": return API_EXIT_CODES.usage;
    default: return API_EXIT_CODES.error;
  }
}

const profileArgs = {
  profile: { type: "string", required: false },
  dev: { type: "boolean", required: false, default: false },
  gateway: { type: "string", required: false },
  json: { type: "boolean", required: false, default: false },
} as const;

async function clientFor(args: Record<string, unknown>) {
  const profile = await resolveCliProfile(args);
  const token = await requireCliAuthToken(profile);
  return createMatrixClient({ platformUrl: profile.platformUrl, gatewayUrl: profile.gatewayUrl, auth: { kind: "bearer", token } });
}

/** Prints the fixed message of a failure and sets the mapped exit code. */
export function reportApiFailure(error: unknown, json: boolean): void {
  const code = isMatrixClientError(error) ? error.code
    : error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "api_failed";
  const message = isMatrixClientError(error) ? error.message : `Request failed (${code})`;
  console.error(json ? formatCliError(code) : `Error: ${message}`);
  process.exitCode = exitCodeFor(code);
}

export const apiCommand = defineCommand({
  meta: { name: "api", description: "Inspect the Matrix public API of your computer" },
  subCommands: {
    describe: defineCommand({
      meta: { name: "describe", description: "Show the server version, enabled Studio v2 flags and operations" },
      args: profileArgs,
      run: async ({ args }) => {
        const json = args.json === true;
        try {
          const description = await (await clientFor(args)).describe();
          if (json) {
            console.log(formatCliSuccess(description));
            return;
          }
          const on = Object.entries(description.flags).filter(([, value]) => value).map(([name]) => name);
          console.log(`Matrix ${description.server} ${description.version} · API v${description.apiVersion}`);
          console.log(`Flags on (${description.flagSource}): ${on.length ? on.join(", ") : "none"}`);
          console.log(`Operations (${description.operations.length}):`);
          for (const operation of description.operations) console.log(`  ${operation.name}  ${operation.kind}`);
        } catch (error: unknown) {
          reportApiFailure(error, json);
        }
      },
    }),
    openapi: defineCommand({
      meta: { name: "openapi", description: "Print the OpenAPI 3.1 document of your computer" },
      args: profileArgs,
      run: async ({ args }) => {
        const json = args.json === true;
        try {
          const profile = await resolveCliProfile(args);
          const token = await requireCliAuthToken(profile);
          const response = await fetch(`${profile.gatewayUrl.replace(/\/+$/, "")}/api/v1/openapi.json`, {
            headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000),
          });
          if (response.status === 401) throw Object.assign(new Error("unauthorized"), { code: "unauthorized" });
          if (response.status === 503) throw Object.assign(new Error("unavailable"), { code: "unavailable" });
          if (!response.ok) throw Object.assign(new Error("api_failed"), { code: "api_failed" });
          console.log(JSON.stringify(await response.json(), null, 2));
        } catch (error: unknown) {
          if (error instanceof Error && (error.name === "TimeoutError" || error.name === "TypeError")) reportApiFailure(Object.assign(new Error("offline"), { code: "offline" }), json);
          else reportApiFailure(error, json);
        }
      },
    }),
  },
});
