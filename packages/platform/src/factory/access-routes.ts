/**
 * `GET /internal/factory/access`: the owner's main computer asks whether its
 * owner may use the software factory (the `software-factory` flag, evaluated
 * here so the flag key never leaves the platform). The gateway caches the
 * answer briefly and reports it in Control Tower's factory status. Main
 * computer only (runtime token); rate-limited per machine.
 */
import { Hono } from "hono";
import { FactoryAccessResponseSchema, PLATFORM_FACTORY_PATHS, factoryErrorBody } from "@matrix-os/contracts/factory";
import type { PlatformDB } from "../db.js";
import type { FactoryAccess } from "./access.js";
import { createFactoryRateLimiter, type FactoryRateLimiter } from "./relay-routes.js";
import { authenticateFactoryRuntime, factoryRuntimeHeaders } from "./runtime-auth.js";

/** The gateway caches for a minute; this leaves room for restarts and retries. */
export const FACTORY_ACCESS_CHECKS_PER_HOUR = 240;

export function createFactoryAccessRoutes(deps: {
  db: PlatformDB;
  platformSecret: string;
  access: FactoryAccess;
  limiter?: FactoryRateLimiter;
  now?: () => number;
}): { app: Hono; limiter: FactoryRateLimiter } {
  const app = new Hono();
  const limiter = deps.limiter ?? createFactoryRateLimiter({ limit: FACTORY_ACCESS_CHECKS_PER_HOUR, windowMs: 3_600_000 });
  const now = deps.now ?? (() => Date.now());
  app.get(PLATFORM_FACTORY_PATHS.access, async (c) => {
    c.header("Cache-Control", "no-store");
    const auth = await authenticateFactoryRuntime({ db: deps.db, platformSecret: deps.platformSecret, route: "access", ...factoryRuntimeHeaders(c) });
    if (!auth.ok) return c.json(factoryErrorBody(auth.code), auth.status);
    if (auth.role !== "coordinator") return c.json(factoryErrorBody("forbidden"), 403);
    if (!limiter.take(auth.machine.machineId, now())) {
      c.header("Retry-After", "60");
      return c.json(factoryErrorBody("rate_limited"), 429);
    }
    return c.json(FactoryAccessResponseSchema.parse({ enabled: await deps.access.allowed(auth.machine.clerkUserId) }), 200);
  });
  return { app, limiter };
}
