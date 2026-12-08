import type { Hono } from "hono";
import { createUsageSummaryRoutes, type UsageSummaryRouteOptions } from "../ai-usage/summary-route.js";
import type { Kysely } from "kysely";
import { createSignOutReadinessRoutes, homeMirrorReadinessSource } from "../account/sign-out-readiness.js";
import { AccountPoolRepository } from "../ai-accounts/repository.js";
import { createAccountPoolRoutes, poolCandidatesFromAccounts } from "../ai-accounts/pool-routes.js";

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
  return {
    close() {
      usageSummary.close();
    },
  };
}
