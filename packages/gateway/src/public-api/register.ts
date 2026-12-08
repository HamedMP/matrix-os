import type { Hono } from "hono";
import { createAppOsDispatch, type AppOsDispatchDeps } from "../app-os/dispatch.js";
import { createAppOsOwnerResolver } from "../app-os/owner.js";
import { bindPublicApi } from "./define-route.js";
import { createFeatureGate, type FeatureGate } from "./feature-gate.js";
import { PUBLIC_API_PREFIX, createPublicApiRoutes, type PublicApiHandle } from "./routes.js";
import { createSystemDescriber } from "./system.js";
import { registerViewOperations } from "../views/operations.js";
import { registerThemeOperations } from "../themes/operations.js";
import type { Kysely } from "kysely";
import { createOperationHandlerLookup } from "./operation-handlers.js";
import type { AppOsOperationHandler } from "../app-os/dispatch.js";
import type { AppOsCallName } from "@matrix-os/contracts/app-os";

export interface PublicApiRegistration {
  gate: FeatureGate;
  /** Pass to `registerAppOs` so apps answer `system.describe` from the same snapshot. */
  describeSystem: ReturnType<typeof createSystemDescriber>;
  handle: PublicApiHandle;
  /** Pass to `registerAppOs`, so apps reach domain operations through the same handlers. */
  operationHandler: (operation: AppOsCallName) => AppOsOperationHandler | undefined;
}

/**
 * Composes the gateway's public API (spec 2773 A1): the flag gate, `system.describe`,
 * `POST /api/v1/<operation>` and the OpenAPI document. Mount after the global
 * auth middleware; token auth (A3) mounts its own path ahead of it.
 */
export function registerPublicApi(app: Hono, deps: Omit<AppOsDispatchDeps, "describeSystem" | "operationHandler"> & {
  env: NodeJS.ProcessEnv;
  version?: string;
  fetch?: typeof fetch;
  /** The owner database, once it is up. Views (and later tokens' audit) live there. */
  ownerDb?: () => Kysely<any> | null;
  /** The owner's home, for themes. */
  homePath?: string;
}): PublicApiRegistration {
  const gate = createFeatureGate({
    env: deps.env,
    platformInternalUrl: deps.env.PLATFORM_INTERNAL_URL,
    upgradeToken: deps.env.UPGRADE_TOKEN,
    handle: deps.env.MATRIX_HANDLE,
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });
  const describeSystem = createSystemDescriber({ gate, ...(deps.version ? { version: deps.version } : {}) });
  const operationHandler = createOperationHandlerLookup({ isEnabled: (flag) => gate.isEnabled(flag) });
  const dispatch = createAppOsDispatch({ terminal: deps.terminal, terminalOwnerIds: deps.terminalOwnerIds, describeSystem, operationHandler });
  const handle = createPublicApiRoutes({ dispatch, gate, resolveOwner: createAppOsOwnerResolver(deps.env) });
  app.route(PUBLIC_API_PREFIX, handle.routes);
  bindPublicApi(handle);
  registerViewOperations({ kysely: deps.ownerDb ?? (() => null) });
  registerThemeOperations({ homePath: deps.homePath ?? null });
  return { gate, describeSystem, handle, operationHandler };
}
