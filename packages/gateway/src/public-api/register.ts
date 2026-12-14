import { bindMissionWorkerReader } from "./mission-worker-reader.js";
import { bindPlacementReader } from "./placement-reader.js";
import type { TerminalEventHub } from "../terminal-agent/events.js";
import { registerTerminalEventsSource } from "./terminal-events-source.js";
import type { Hono } from "hono";
import { createAppOsDispatch, type AppOsDispatchDeps } from "../app-os/dispatch.js";
import { createAppOsOwnerResolver } from "../app-os/owner.js";
import { bindPublicApi, releasePublicApi } from "./define-route.js";
import { createGatewayHostFeatureGate, type FeatureGate } from "./feature-gate.js";
import { PUBLIC_API_PREFIX, createPublicApiRoutes, type PublicApiHandle } from "./routes.js";
import { createSystemDescriber } from "./system.js";
import { createViewKillListClient } from "../views/kill-list.js";
import { registerViewOperations } from "../views/operations.js";
import { registerThemeOperations } from "../themes/operations.js";
import { registerBrowserRunOperations } from "../browser-runs/operations.js";
import type { BrowserRunLifecycle } from "../browser-runs/run-lifecycle.js";
import type { Kysely } from "kysely";
import { ExternalActionLog } from "./external-action-log.js";
import { createRevocationRoutes, REVOCATION_PATH } from "./revocation.js";
import { registerOperationHandler } from "./operation-handlers.js";
import { appOsFailure } from "@matrix-os/contracts/app-os";
import { createOperationHandlerLookup } from "./operation-handlers.js";
import type { AppOsOperationHandler } from "../app-os/dispatch.js";
import type { AppOsCallName } from "@matrix-os/contracts/app-os";
import type { Watcher } from "../watcher.js";

/**
 * Whose tokens this computer accepts: its configured owner. A local dev build
 * with no owner and MATRIX_AUTH_ALLOW_INSECURE_DEV=1 accepts the dev owner
 * (`default`, or MATRIX_PLATFORM_DEV_OWNER), never in production.
 */
export function tokenOwnerIds(env: Readonly<Record<string, string | undefined>>): string[] {
  const configured = [env.MATRIX_CLERK_USER_ID, env.MATRIX_USER_ID].filter((id): id is string => Boolean(id));
  if (configured.length > 0) return configured;
  if (env.NODE_ENV === "production" || env.MATRIX_AUTH_ALLOW_INSECURE_DEV !== "1") return [];
  const owner = env.MATRIX_PLATFORM_DEV_OWNER?.trim() || "default";
  return /^[A-Za-z0-9_-]{1,64}$/.test(owner) ? [owner] : [];
}

export interface PublicApiRegistration {
  gate: FeatureGate;
  /** Pass to `registerAppOs` so apps answer `system.describe` from the same snapshot. */
  describeSystem: ReturnType<typeof createSystemDescriber>;
  handle: PublicApiHandle;
  /** Pass to `registerAppOs`, so apps reach domain operations through the same handlers. */
  operationHandler: (operation: AppOsCallName) => AppOsOperationHandler | undefined;
  /** Ends streams and stops the theme watcher (gateway shutdown). */
  close(): Promise<void>;
  /** External agent activity (22.3); null until the owner database is up. */
  auditLog: () => Promise<ExternalActionLog | null>;
  /** The agent side of browser runs (section 84) for the shared Chrome broker's run ledger; null without a database. */
  browserRunLifecycle: () => Promise<BrowserRunLifecycle | null>;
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
  gate?: FeatureGate;
  /** The owner database, once it is up. Views (and later tokens' audit) live there. */
  ownerDb?: () => Kysely<any> | null;
  /** The owner's home, for themes. */
  homePath?: string;
  watcher?: Watcher;
  terminalEvents?: TerminalEventHub;
  /** The live view's ticket issuer (`browser.stream.open`); absent until the view is wired. */
  browserViewTicket?: Parameters<typeof registerBrowserRunOperations>[0]["viewTicket"];
  /** The shared Chrome broker's Take control / Hand back for a ledger run (V2b). */
  browserBrokerControl?: Parameters<typeof registerBrowserRunOperations>[0]["brokerControl"];
}): PublicApiRegistration {
  const gate = deps.gate ?? createGatewayHostFeatureGate(deps.env, deps.fetch);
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
    bindWorkerReads: (request, caller, operation, input) => bindMissionWorkerReader(deps.env, request, caller, operation, input, deps.fetch),
    bindPlacements: (request, caller, operation) => bindPlacementReader(deps.env, request, caller, operation, deps.fetch),
    dispatch, gate, resolveOwner: createAppOsOwnerResolver(deps.env), auditLog,
    runtimeSlot: deps.env.MATRIX_RUNTIME_SLOT || "primary",
    ownerIds: tokenOwnerIds(deps.env),
  });
  app.route(PUBLIC_API_PREFIX, handle.routes);
  bindPublicApi(handle);
  const views = registerViewOperations({
    kysely: ownerDb, homePath: deps.homePath ?? null, watcher: deps.watcher,
    killList: createViewKillListClient({
      platformInternalUrl: deps.env.PLATFORM_INTERNAL_URL, handle: deps.env.MATRIX_HANDLE, upgradeToken: deps.env.UPGRADE_TOKEN,
    }),
  });
  app.route(REVOCATION_PATH, createRevocationRoutes({
    machineToken: () => deps.env.UPGRADE_TOKEN, onRevoked: (tokenIds) => handle.closeTokenStreams(tokenIds),
  }));
  // 22.3: owner only (the binding grants it to no token, app or view).
  registerOperationHandler("tokens.activity", async (_principal, input, ctx) => {
    if (!await ctx.isEnabled("studio_v2_api")) return appOsFailure("unavailable");
    const log = await auditLog().catch((error: unknown) => {
      console.warn("[public-api] audit log unavailable", error instanceof Error ? error.name : "UnknownError");
      return null;
    });
    if (!log) return appOsFailure("unavailable");
    const items = await log.page({ ...(input.tokenId ? { tokenId: input.tokenId } : {}), ...(input.before ? { before: input.before } : {}) });
    return { ok: true, result: { items, nextBefore: items.length === 50 ? items.at(-1)!.id : null } };
  });
  const closeTerminalEvents = deps.terminalEvents ? registerTerminalEventsSource(deps.terminalEvents, deps.terminalOwnerIds) : undefined;
  const themes = registerThemeOperations({ homePath: deps.homePath ?? null });
  const browserRuns = registerBrowserRunOperations({ kysely: ownerDb, ...(deps.browserViewTicket ? { viewTicket: deps.browserViewTicket } : {}),
    ...(deps.browserBrokerControl ? { brokerControl: deps.browserBrokerControl } : {}) });
  // 90 days or 100k rows, and crash-left `pending` rows become `unknown` (spec 2773 K5).
  const sweep = setInterval(() => {
    void auditLog().then((log) => log?.sweep()).catch((error: unknown) => {
      console.warn("[public-api] audit sweep failed", error instanceof Error ? error.name : "UnknownError");
    });
  }, 5 * 60_000);
  sweep.unref?.();
  return {
    gate, describeSystem, handle, operationHandler, auditLog,
    /** The agent side of browser runs (section 84) for the shared Chrome broker's run ledger. */
    browserRunLifecycle: () => browserRuns.lifecycle(),
    async close() {
      clearInterval(sweep);
      try {
        await handle.closeStreams();
        closeTerminalEvents?.();
        themes.close();
        await browserRuns.close();
        await views.close().catch((error: unknown) => console.warn("[public-api] view installer close failed", error instanceof Error ? error.name : "UnknownError"));
      } finally {
        releasePublicApi(handle);
      }
    },
  };
}
