import type { Hono } from "hono";
import { createUsageSummaryRoutes, type UsageSummaryRouteOptions } from "../ai-usage/summary-route.js";
import { createSignOutReadinessRoutes, homeMirrorReadinessSource } from "../account/sign-out-readiness.js";

/**
 * The one composer for WS-15 gateway routes (spec 2792 "Integration
 * wiring"), so server.ts takes a single mount line. Returns a close function
 * for the gateway shutdown path.
 */
export function registerStudioLifecycleRoutes(app: Hono, options: UsageSummaryRouteOptions & {
  /** The home mirror's readiness, as a sign-out readiness source. */
  homeMirrorStatus?: () => { state: string };
}): { close(): void } {
  const usageSummary = createUsageSummaryRoutes(options);
  app.route("/", usageSummary.routes);
  app.route("/", createSignOutReadinessRoutes({
    runtimeOwnerId: options.runtimeOwnerId,
    getOwnerId: options.getOwnerId,
    sources: options.homeMirrorStatus ? [homeMirrorReadinessSource(options.homeMirrorStatus)] : [],
    ...(options.env ? { env: options.env } : {}),
  }));
  return {
    close() {
      usageSummary.close();
    },
  };
}
