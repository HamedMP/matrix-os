import {
  APP_OS_OPERATIONS, APP_OS_SCOPES, APP_OS_VERSION, appOsFailure, appOsScopeSatisfied, isAppOsOperationName, isAppOsRiskyScope,
  requiredAppOsScope, type AppOsDescription, type AppOsFailure, type AppOsOperationName, type AppOsOperationState, type AppOsRiskyScope,
  type AppOsScope,
} from "@matrix-os/contracts/app-os";
import { timingSafeStringEquals } from "../security/timing-safe.js";
import { GrantsUnavailableError, type AppOsGrantStore } from "./grant-store.js";
import { resolveEligibleApp, type AppOsApp } from "./trust.js";

export interface AppOsReadDeps {
  homePath: string;
  grants: Pick<AppOsGrantStore, "scopes" | "installation">;
}
export interface AppOsAuthorizeDeps extends AppOsReadDeps { grants: AppOsReadDeps["grants"] & Pick<AppOsGrantStore, "recheck"> }
/**
 * Whether a host's `installation` names exactly this resolved app. A missing
 * one never does. The app is resolved first: an ID is renewed before the next
 * app can be in its directory, so an old one is never compared with that app.
 */
export async function isAppInstallation(
  grants: Pick<AppOsGrantStore, "installation">, app: AppOsApp, installation: string | undefined,
): Promise<boolean> {
  return timingSafeStringEquals(installation, await grants.installation(app));
}
/** `input` is the validated request input. */
export type AppOsAuthorization = { ok: true; app: AppOsApp; scope: AppOsScope; input: unknown };

/**
 * Only hosts call `kernel.submit`, to admit `generate()` and `navigate()`. Those
 * predate scopes, so for it alone an eligible app counts as having declared theirs.
 */
export const APP_OS_IMPLIED_SCOPES: Readonly<Partial<Record<AppOsOperationName, AppOsScope>>> = Object.freeze({ "kernel.submit": "agents.run" });

function declares(app: AppOsApp, scope: AppOsScope): boolean {
  return appOsScopeSatisfied(app.declared, scope);
}

/** Whether the owner approved a declared scope. Ordinary scopes need no approval. */
async function approved(deps: AppOsReadDeps, app: AppOsApp, scope: AppOsRiskyScope): Promise<boolean> {
  return appOsScopeSatisfied(await deps.grants.scopes(app), scope);
}

/**
 * Decides one request from current disk state: input, eligibility,
 * installation, declaration, then approval. The app is resolved once, and every
 * step, the returned `app` included, is about that one installation.
 *
 * `installation` is the one the host noted before it loaded the app document. A
 * call takes it from its body and a socket from its URL. Another one answers
 * `conflict`. A stream calls this again while it is open, always with its
 * socket's installation, so it ends once the app is replaced.
 */
export async function authorizeAppOs(
  deps: AppOsAuthorizeDeps, app: string, operation: string, input: unknown, installation: string,
): Promise<AppOsAuthorization | AppOsFailure> {
  if (!isAppOsOperationName(operation)) return appOsFailure("not_found");
  const parsed = APP_OS_OPERATIONS[operation].input.safeParse(input);
  if (!parsed.success) return appOsFailure("invalid_request");
  const scope = requiredAppOsScope(operation, parsed.data);
  // Human-only scopes (spec 2773 A5; models/scopes.als) are never an app's, whatever it declares.
  if (APP_OS_SCOPES[scope].humanOnly) return appOsFailure("denied");
  try {
    const resolved = await resolveEligibleApp(deps.homePath, app);
    if (!resolved) {
      // Its manifest may be gone; the check decides.
      void deps.grants.recheck();
      return appOsFailure("denied");
    }
    if (!await isAppInstallation(deps.grants, resolved, installation)) return appOsFailure("conflict");
    if (APP_OS_IMPLIED_SCOPES[operation] !== scope && !declares(resolved, scope)) return appOsFailure("undeclared", scope);
    if (isAppOsRiskyScope(scope) && !await approved(deps, resolved, scope)) {
      return appOsFailure("approval_required", scope, installation);
    }
    return { ok: true, app: resolved, scope, input: parsed.data };
  } catch (error: unknown) {
    if (!(error instanceof GrantsUnavailableError)) {
      console.warn("[app-os] authorization failed", error instanceof Error ? error.name : "UnknownError");
    }
    return appOsFailure("unavailable");
  }
}

/**
 * Whether the owner approved `apps.write` for an app that declares it, and the
 * request comes from a window of that same installation. The app file route
 * asks this in addition to its own `files` check. Throws
 * `GrantsUnavailableError` when the approvals cannot be read.
 */
export async function appsWriteAllowed(deps: AppOsReadDeps, app: string, installation: string | undefined): Promise<boolean> {
  const resolved = await resolveEligibleApp(deps.homePath, app);
  return resolved !== null && await isAppInstallation(deps.grants, resolved, installation)
    && declares(resolved, "apps.write") && approved(deps, resolved, "apps.write");
}

/**
 * Every operation's state for one app, and the installation and name of an eligible one.
 * This is the host's view: it includes the operations only hosts call, which
 * the app-facing client leaves out. `served` says whether this gateway can run
 * an operation now. It is asked only about operations the app declares.
 */
export async function describeAppOs(
  deps: AppOsReadDeps, app: string, served: (operation: AppOsOperationName) => Promise<boolean>,
): Promise<AppOsDescription> {
  const found = await resolveEligibleApp(deps.homePath, app);
  const readable = async <T>(read: Promise<T>): Promise<T | null> => {
    try { return await read; }
    catch (error: unknown) {
      if (error instanceof GrantsUnavailableError) return null;
      throw error;
    }
  };
  const id = found && await readable(deps.grants.installation(found));
  // Read after its ID: an ID that was renewed meanwhile never comes with the name of the app before it.
  const resolved = found && await resolveEligibleApp(deps.homePath, app);
  // Without an ID the app can call nothing.
  const installation = resolved?.binding === found?.binding ? id : null;
  const held = resolved && await readable(deps.grants.scopes(resolved));
  const state = async (name: AppOsOperationName): Promise<AppOsOperationState> => {
    if (!resolved) return "denied";
    const { scope } = APP_OS_OPERATIONS[name];
    if (scope !== null && APP_OS_SCOPES[scope].humanOnly) return "denied";
    // Its input names the scope, so it is usable once there is a risky one to ask for.
    if (scope === null) {
      if (!resolved.declared.some(declared => APP_OS_SCOPES[declared].tier === "risky")) return "undeclared";
      return installation && held && await served(name) ? "available" : "unavailable";
    }
    if (APP_OS_IMPLIED_SCOPES[name] !== scope && !declares(resolved, scope)) return "undeclared";
    if (!installation || !await served(name)) return "unavailable";
    if (APP_OS_SCOPES[scope].tier === "ordinary") return "available";
    if (!held) return "unavailable";
    return appOsScopeSatisfied(held, scope) ? "available" : "needs_approval";
  };
  return {
    version: APP_OS_VERSION,
    operations: await Promise.all(Object.keys(APP_OS_OPERATIONS).filter(isAppOsOperationName)
      .map(async name => ({ name, state: await state(name) }))),
    ...(resolved && installation ? { installation, name: resolved.name } : {}),
  };
}
