import type { Hono } from "hono";
import { createUsageSummaryRoutes, type UsageSummaryRouteOptions } from "../ai-usage/summary-route.js";

/**
 * The one composer for WS-15 gateway routes (spec 2792 "Integration
 * wiring"), so server.ts takes a single mount line. Returns a close function
 * for the gateway shutdown path.
 */
export function registerStudioLifecycleRoutes(app: Hono, options: UsageSummaryRouteOptions): { close(): void } {
  const usageSummary = createUsageSummaryRoutes(options);
  app.route("/", usageSummary.routes);
  return {
    close() {
      usageSummary.close();
    },
  };
}
