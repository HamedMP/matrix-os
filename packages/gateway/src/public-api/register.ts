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
import { ExternalActionLog } from "./external-action-log.js";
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
  /** External agent activity (22.3); null until the owner database is up. */
  auditLog: () => Promise<ExternalActionLog | null>;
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
  const ownerDb = deps.ownerDb ?? (() => null);
  let audit: Promise<ExternalActionLog> | null = null;
  const auditLog = async (): Promise<ExternalActionLog | null> => {
    const kysely = ownerDb();
    if (!kysely) return null;
    audit ??= (async () => {
      const log = new ExternalActionLog(kysely);
      await log.bootstrap();
      return log;
    })().catch((error: unknown) => { audit = null; throw error; });
    return audit;
  };
  const handle = createPublicApiRoutes({
    dispatch, gate, resolveOwner: createAppOsOwnerResolver(deps.env), auditLog,
    runtimeSlot: deps.env.MATRIX_RUNTIME_SLOT || "primary",
    ownerIds: [deps.env.MATRIX_CLERK_USER_ID, deps.env.MATRIX_USER_ID].filter((id): id is string => Boolean(id)),
  });
  app.route(PUBLIC_API_PREFIX, handle.routes);
  bindPublicApi(handle);
  registerViewOperations({ kysely: ownerDb });
  registerThemeOperations({ homePath: deps.homePath ?? null });
  return { gate, describeSystem, handle, operationHandler, auditLog };
}
