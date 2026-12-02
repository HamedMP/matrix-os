import { Hono, type Context } from "hono";
import { AppIdentitySchema } from "@matrix-os/contracts";
import {
  APP_OS_SCOPES, AppOsGrantRequestSchema, AppOsScopeSchema, appOsFailure, appOsScopeSatisfied,
  type AppOsCallReply, type AppOsGrantList, type AppOsGrantRequest, type AppOsScope,
} from "@matrix-os/contracts/app-os";
import { timingSafeStringEquals } from "../security/timing-safe.js";
import type { AppFileAdmission } from "../app-files/admission.js";
import { APP_OS_IMPLIED_SCOPES } from "./authorize.js";
import { GrantRefusedError, GrantsFullError, GrantsUnavailableError, type AppOsGrantStore } from "./grant-store.js";
import type { AppOsOwnerResolver } from "./owner.js";
import { appOsBodyLimit, readAppOsBody, requireAppOsOwner } from "./routes.js";
import { appInstallation, describeInstalledApp } from "./trust.js";

const MAX_GRANT_BODY_BYTES = 4 * 1024;

export interface AppOsGrantRouteOptions {
  homePath: string;
  grants: AppOsGrantStore;
  resolveOwner: AppOsOwnerResolver;
  admission: AppFileAdmission;
}

/** The owner's approvals, for hosts only. Success is `{ ok: true, result }`, like a call. */
export function createAppOsGrantRoutes(options: AppOsGrantRouteOptions): Hono {
  const { homePath, grants } = options;
  const routes = new Hono();
  routes.use("*", requireAppOsOwner(options.resolveOwner));

  async function answer(context: Context, work: () => Promise<AppOsCallReply | Response>): Promise<Response> {
    const leave = options.admission.enter();
    if (!leave) return context.json(appOsFailure("busy"));
    try {
      const reply = await work();
      return reply instanceof Response ? reply : context.json(reply);
    } catch (error: unknown) {
      if (error instanceof GrantRefusedError) return context.json(error.failure);
      if (error instanceof GrantsFullError) return context.json(appOsFailure("too_large"));
      if (!(error instanceof GrantsUnavailableError)) {
        console.warn("[app-os] grant request failed", error instanceof Error ? error.name : "UnknownError");
      }
      return context.json(appOsFailure("unavailable"));
    } finally { leave(); }
  }

  routes.get("/", context => answer(context, async () => {
    const apps: AppOsGrantList["apps"] = [];
    for (const { identity } of await grants.list()) {
      // Installed is enough: an approval stays visible while its app is, for example, hidden.
      const installed = await describeInstalledApp(homePath, identity);
      if (!installed || installed.app.identity !== identity) continue;
      const scopes = await grants.scopes(installed.app);
      if (scopes.length > 0) apps.push({ app: identity, name: installed.app.name, scopes });
    }
    return { ok: true, result: { apps } satisfies AppOsGrantList };
  }));

  routes.post("/", appOsBodyLimit(MAX_GRANT_BODY_BYTES), context => answer(context, async () => {
    const body = await readAppOsBody<AppOsGrantRequest>(context, AppOsGrantRequestSchema);
    if ("response" in body) return body.response;
    const { app, scope, installation } = body.data;
    if (APP_OS_SCOPES[scope].tier !== "risky") return appOsFailure("invalid_request");
    // Runs inside the store's write, so the app checked here is the app stored.
    await grants.grant(async () => {
      const installed = await describeInstalledApp(homePath, app);
      if (!installed) throw new GrantRefusedError(appOsFailure("denied"));
      if (!timingSafeStringEquals(installation, appInstallation(installed.app))) throw new GrantRefusedError(appOsFailure("conflict"));
      if (!installed.eligible) throw new GrantRefusedError(appOsFailure("denied"));
      const implied: AppOsScope[] = Object.values(APP_OS_IMPLIED_SCOPES);
      if (!implied.includes(scope) && !appOsScopeSatisfied(installed.app.declared, scope)) {
        throw new GrantRefusedError(appOsFailure("undeclared", scope));
      }
      return installed.app;
    }, scope);
    return { ok: true, result: null };
  }));

  // A nested identity such as `tools/lite` may arrive encoded or, after a proxy, decoded.
  // The scope is cut off here: not every Hono router matches a segment after `{.+}`.
  routes.delete("/:target{.+}", appOsBodyLimit(MAX_GRANT_BODY_BYTES), context => answer(context, async () => {
    const target = context.req.param("target") ?? "";
    const cut = target.lastIndexOf("/");
    const app = AppIdentitySchema.safeParse(target.slice(0, Math.max(cut, 0)));
    const scope = AppOsScopeSchema.safeParse(target.slice(cut + 1));
    if (!app.success || !scope.success) return appOsFailure("invalid_request");
    // An uninstalled app resolves to nothing; its stored identity is revoked as given.
    const installed = await describeInstalledApp(homePath, app.data);
    await grants.revoke(app.data, scope.data);
    if (installed && installed.app.identity !== app.data) await grants.revoke(installed.app.identity, scope.data);
    return { ok: true, result: null };
  }));
  return routes;
}
