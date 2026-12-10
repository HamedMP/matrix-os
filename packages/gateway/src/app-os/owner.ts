import {
  getOptionalRequestPrincipal, isInteractiveOwnerPrincipal, isRequestPrincipalError, mapRequestPrincipalError,
  readPrincipalRuntimeConfig, DELEGATED_RUN_PRINCIPAL_CONTEXT_KEY, type RequestPrincipal,
} from "../request-principal.js";
import { createShellOriginCheck, type ShellOriginContext } from "./shell-origin.js";

export type AppOsOwnerResult = { ok: true; principal: RequestPrincipal } | { ok: false; status: 401 | 403 | 500 };
export type AppOsOwnerResolver = (
  context: Parameters<typeof getOptionalRequestPrincipal>[0] & ShellOriginContext,
) => AppOsOwnerResult;

/**
 * Who may use the App OS routes: the owner's own session, platform-verified or
 * JWT. A self-hosted or development gateway has no platform session, so there
 * the configured owner counts too. Run-scoped agent bearers never do, and no
 * request that a page other than Matrix's shell started.
 */
export function createAppOsOwnerResolver(env: NodeJS.ProcessEnv = process.env): AppOsOwnerResolver {
  const config = readPrincipalRuntimeConfig(env);
  const fromShell = createShellOriginCheck(env);
  const ownerIds = [env.MATRIX_USER_ID, env.MATRIX_CLERK_USER_ID].filter((id): id is string => Boolean(id));
  const ownerWithoutPlatform = env.MATRIX_SELF_HOSTED === "1" || (config.isLocalDevelopment && !config.isProduction);

  return (context) => {
    let principal: RequestPrincipal | null;
    try { principal = getOptionalRequestPrincipal(context, config); }
    catch (error: unknown) {
      if (!isRequestPrincipalError(error)) throw error;
      const mapped = mapRequestPrincipalError(error);
      if (mapped.log) console.error("[app-os] request principal misconfigured:", error.name);
      return { ok: false, status: mapped.status };
    }
    if (!principal) return { ok: false, status: 401 };
    // The development default exists only while no owner is configured.
    const isOwner = ownerIds.includes(principal.userId) || (principal.source === "dev-default" && ownerIds.length === 0);
    const isSession = isInteractiveOwnerPrincipal(context, principal) || (ownerWithoutPlatform
      && (principal.source === "configured-container" || principal.source === "dev-default")
      && context.get(DELEGATED_RUN_PRINCIPAL_CONTEXT_KEY as never) !== true);
    if (!isOwner || !isSession) return { ok: false, status: 403 };
    if (fromShell(context, principal)) return { ok: true, principal };
    // The page chose its Origin, so that is not logged.
    console.warn("[app-os] refused a request from a page that is not the shell");
    return { ok: false, status: 403 };
  };
}
