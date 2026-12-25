import { Hono, type Context } from "hono";
import { AppIdentitySchema } from "@matrix-os/contracts";
import {
  APP_OS_SCOPES, AppOsGrantRequestSchema, AppOsScopeSchema, appOsFailure, appOsScopeSatisfied,
  type AppOsCallReply, type AppOsGrantList, type AppOsGrantRequest, type AppOsScope,
} from "@matrix-os/contracts/app-os";
import type { AppFileAdmission } from "../app-files/admission.js";
import { APP_OS_IMPLIED_SCOPES, isAppInstallation } from "./authorize.js";
import { GrantRefusedError, GrantsFullError, GrantsUnavailableError, type AppOsGrantStore } from "./grant-store.js";
import type { AppOsOwnerResolver } from "./owner.js";
import { appOsBodyLimit, appOsPrincipal, readAppOsBody, requireAppOsOwner, requireAppOsSlot } from "./routes.js";
import { createInstallationLocator } from "./installations.js";
import { describeInstalledApp, installedAppName } from "./trust.js";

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
  routes.use("*", requireAppOsOwner(options.resolveOwner), requireAppOsSlot(options.admission));

  async function answer(context: Context, work: () => Promise<AppOsCallReply | Response>): Promise<Response> {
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
    }
  }

  routes.get("/", context => answer(context, async () => {
    const apps: AppOsGrantList["apps"] = [];
    const locate = createInstallationLocator(homePath);
    for (const { identity, binding, scopes } of await grants.list()) {
      // Installed is enough: an approval stays visible while its app is, for
      // example, hidden, or while its name is also another app's slug.
      const location = await locate({ app: identity, binding });
      if (location.state === "gone" || location.state === "no_manifest") continue;
      apps.push({ app: identity, name: "appDir" in location ? await installedAppName(location.appDir, identity) : identity, scopes });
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
      if (!await isAppInstallation(grants, installed.app, installation)) throw new GrantRefusedError(appOsFailure("conflict"));
      if (!installed.eligible) throw new GrantRefusedError(appOsFailure("denied"));
      const implied: AppOsScope[] = Object.values(APP_OS_IMPLIED_SCOPES);
      if (!implied.includes(scope) && !appOsScopeSatisfied(installed.app.declared, scope)) {
        throw new GrantRefusedError(appOsFailure("undeclared", scope));
      }
      return installed.app;
    }, scope, appOsPrincipal(context).userId);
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
    // The stored name comes first. Only a name nothing is stored under can be another name of an installed app.
    const stored = (await grants.list()).some(({ identity }) => identity === app.data);
    const installed = stored ? null : await describeInstalledApp(homePath, app.data);
    await grants.revoke(installed?.app.identity ?? app.data, scope.data, appOsPrincipal(context).userId);
    return { ok: true, result: null };
  }));
  return routes;
}
