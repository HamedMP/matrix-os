import type { Context, Hono } from "hono";
import type { StudioV2ModuleHandle, StudioV2StartupContext } from "../server/studio-v2-startup.js";
import { createUsageSummaryRoutes, type UsageSummaryRouteOptions } from "../ai-usage/summary-route.js";
import type { Kysely } from "kysely";
import { createSignOutReadinessRoutes, homeMirrorReadinessSource } from "../account/sign-out-readiness.js";
import { AccountPoolRepository } from "../ai-accounts/repository.js";
import { createAccountPoolRoutes, poolCandidatesFromAccounts } from "../ai-accounts/pool-routes.js";
import { BudgetRepository, createBudgetRoutes } from "../ai-accounts/budgets.js";

/**
 * The one composer for WS-15 gateway routes (spec 2792 "Integration
 * wiring"), so server.ts takes a single mount line. Returns a close function
 * for the gateway shutdown path.
 */
export function registerStudioLifecycleRoutes(app: Hono, options: UsageSummaryRouteOptions & {
  /** The home mirror's readiness, as a sign-out readiness source. */
  homeMirrorStatus?: () => { state: string };
  /** The owner's Postgres (account pool tables); absent means the pool answers 503. */
  ownerDb?: Kysely<any>;
  /** Provider V3 accounts, for the pool's "Add an account" list. */
  providerAccounts?: () => Promise<ReadonlyArray<{ id: string; vendor: string; authMethod: string | null; accountLabel: string | null; state: string }>>;
}): { close(): void } {
  const usageSummary = createUsageSummaryRoutes(options);
  app.route("/", usageSummary.routes);
  app.route("/", createSignOutReadinessRoutes({
    runtimeOwnerId: options.runtimeOwnerId,
    getOwnerId: options.getOwnerId,
    sources: options.homeMirrorStatus ? [homeMirrorReadinessSource(options.homeMirrorStatus)] : [],
    ...(options.env ? { env: options.env } : {}),
  }));
  const poolRepository = options.ownerDb ? new AccountPoolRepository(options.ownerDb) : null;
  const poolReady = poolRepository
    ? poolRepository.bootstrap().then(() => poolRepository, (error: unknown) => {
      console.error("[ai-accounts] pool tables unavailable", error instanceof Error ? error.name : typeof error);
      return null;
    })
    : Promise.resolve(null);
  app.route("/", createAccountPoolRoutes({
    repository: () => poolReady,
    runtimeOwnerId: options.runtimeOwnerId,
    getOwnerId: options.getOwnerId,
    ...(options.providerAccounts ? { candidates: async (harness) => poolCandidatesFromAccounts(await options.providerAccounts!(), harness) } : {}),
    ...(options.env ? { env: options.env } : {}),
  }));
  const budgetRepository = options.ownerDb ? new BudgetRepository(options.ownerDb) : null;
  const budgetsReady = budgetRepository
    ? budgetRepository.bootstrap().then(() => budgetRepository, (error: unknown) => {
      console.error("[budgets] tables unavailable", error instanceof Error ? error.name : typeof error);
      return null;
    })
    : Promise.resolve(null);
  app.route("/", createBudgetRoutes({
    repository: () => budgetsReady,
    readMonthDaily: usageSummary.readMonthDaily,
    runtimeOwnerId: options.runtimeOwnerId,
    getOwnerId: options.getOwnerId,
    ...(options.env ? { env: options.env } : {}),
  }));
  return {
    close() {
      usageSummary.close();
    },
  };
}

/**
 * WS-15's Studio v2 gateway module (decision D18): one line in
 * STUDIO_V2_MODULES. The routes still answer 503 while the flag is off.
 */
export async function startLifecycleStudio(ctx: StudioV2StartupContext): Promise<StudioV2ModuleHandle> {
  const getOwnerId = (c: Context) => ctx.optionalPrincipal(c)?.userId ?? null;
  return registerStudioLifecycleRoutes(ctx.app, {
    homePath: ctx.homePath,
    runtimeOwnerId: ctx.ownerId,
    getOwnerId,
    ...(ctx.usageHistory ? { history: ctx.usageHistory } : {}),
    homeMirrorStatus: () => ctx.homeMirrorReadiness.getStatus(),
    ...(ctx.kysely ? { ownerDb: ctx.kysely } : {}),
    providerAccounts: async () => (await ctx.aiProviders.getSnapshot()).accounts,
    env: ctx.env as NodeJS.ProcessEnv,
  });
}
