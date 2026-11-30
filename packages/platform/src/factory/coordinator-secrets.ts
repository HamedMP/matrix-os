/**
 * `POST /internal/factory/coordinator-secrets` (spec 2730 rollout): a customer
 * main computer provisioned before the factory has no
 * MATRIX_FACTORY_RUNTIME_TOKEN / MATRIX_FACTORY_RELAY_SECRET in host env until
 * its host config is re-rendered. At startup its gateway calls this route with
 * the handle token it already holds and keeps the answer in memory.
 *
 * Only the coordinator (customer class, primary slot) passes: factory
 * computers are refused by scope, and the handle token proves the main
 * computer only while no other computer shares the handle (runtime-auth).
 * Rate-limited per machine; answers are never cached or logged.
 */
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { FactoryCoordinatorSecretsResponseSchema, PLATFORM_FACTORY_PATHS, factoryErrorBody } from "@matrix-os/contracts/factory";
import type { PlatformDB } from "../db.js";
import { buildFactoryMachineSecrets } from "./isolation.js";
import { createFactoryRateLimiter, type FactoryRateLimiter } from "./relay-routes.js";
import { authenticateFactoryRuntime, factoryRuntimeHeaders } from "./runtime-auth.js";

/** The request carries no data; anything larger than a small JSON object is refused. */
export const FACTORY_COORDINATOR_SECRETS_BODY_BYTES = 1024;
/** Startup-only: a gateway restart loop still stays well under this. */
export const FACTORY_COORDINATOR_SECRETS_PER_HOUR = 12;

export interface FactoryCoordinatorSecretsDeps {
  db: PlatformDB;
  platformSecret: string;
  limiter?: FactoryRateLimiter;
  now?: () => number;
}

export function createFactoryCoordinatorSecretsRoutes(deps: FactoryCoordinatorSecretsDeps): { app: Hono; limiter: FactoryRateLimiter } {
  const app = new Hono();
  const limiter = deps.limiter ?? createFactoryRateLimiter({ limit: FACTORY_COORDINATOR_SECRETS_PER_HOUR, windowMs: 3_600_000 });
  const now = deps.now ?? (() => Date.now());

  app.post(
    PLATFORM_FACTORY_PATHS.coordinatorSecrets,
    bodyLimit({ maxSize: FACTORY_COORDINATOR_SECRETS_BODY_BYTES, onError: (c) => c.json(factoryErrorBody("payload_too_large"), 413) }),
    async (c) => {
      c.header("Cache-Control", "no-store");
      const auth = await authenticateFactoryRuntime({
        db: deps.db, platformSecret: deps.platformSecret, route: "coordinator-secrets", ...factoryRuntimeHeaders(c),
      });
      if (!auth.ok) return c.json(factoryErrorBody(auth.code), auth.status);
      // Defense in depth: scope already limits this route to the coordinator.
      if (auth.role !== "coordinator") return c.json(factoryErrorBody("forbidden"), 403);
      if (!limiter.take(auth.machine.machineId, now())) {
        c.header("Retry-After", "3600");
        return c.json(factoryErrorBody("rate_limited"), 429);
      }
      const { machine } = auth;
      const secrets = buildFactoryMachineSecrets(machine, deps.platformSecret, machine.runtimeTokenEpoch);
      return c.json(FactoryCoordinatorSecretsResponseSchema.parse({
        runtimeToken: secrets.runtimeToken, relaySecret: secrets.relaySecret, runtimeTokenEpoch: machine.runtimeTokenEpoch,
      }), 200);
    },
  );
  return { app, limiter };
}
