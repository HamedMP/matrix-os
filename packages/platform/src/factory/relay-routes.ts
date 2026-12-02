/**
 * `POST /internal/factory/relay` (spec 2730 "Platform pieces" 1). A computer's
 * runtime token; same owner; coordinator ↔ employee only, each direction with
 * its own message types; optional wake; signed delivery to the target. Body
 * ≤ 64 KiB (plus the request wrapper); 120 relays per minute per origin
 * machine in a bounded LRU limiter. Bodies are never logged.
 */
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  FACTORY_EMPLOYEE_OUTBOUND_TYPES, FACTORY_LIMITS, FACTORY_RUNNER_INBOUND_TYPES, FactoryRelayRequestSchema,
  PLATFORM_FACTORY_PATHS, factoryErrorBody, type FactoryErrorCode,
} from "@matrix-os/contracts/factory";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { PlatformDB } from "../db.js";
import { getFactoryMachineBySlot } from "./database.js";
import type { FactoryMachineDelivery } from "./delivery.js";
import { factoryComputerRole } from "./isolation.js";
import { authenticateFactoryRuntime, factoryRuntimeHeaders } from "./runtime-auth.js";

/** The relay wrapper (`targetSlot`, `wake`) around a message of at most 64 KiB. */
export const FACTORY_RELAY_REQUEST_BODY_BYTES = FACTORY_LIMITS.relayBodyBytes + 1024;
export const FACTORY_RELAY_LIMITER_MAX_KEYS = 4096;

export interface FactoryRateLimiter {
  /** True when the key is still under its per-window limit (and counts this call). */
  take(key: string, now: number): boolean;
  readonly size: number;
  clear(): void;
}

/** Fixed one-minute windows per key; at most `maxKeys` keys, least recently used evicted first. */
export function createFactoryRateLimiter(options: { limit: number; windowMs?: number; maxKeys?: number }): FactoryRateLimiter {
  const windowMs = options.windowMs ?? 60_000;
  const maxKeys = options.maxKeys ?? FACTORY_RELAY_LIMITER_MAX_KEYS;
  const windows = new Map<string, { start: number; count: number }>();
  return {
    take(key, now) {
      const existing = windows.get(key);
      const current = existing && now - existing.start < windowMs ? existing : { start: now, count: 0 };
      windows.delete(key);
      windows.set(key, current);
      while (windows.size > maxKeys) windows.delete(windows.keys().next().value!);
      if (current.count >= options.limit) return false;
      current.count += 1;
      return true;
    },
    get size() {
      return windows.size;
    },
    clear() {
      windows.clear();
    },
  };
}

export interface FactoryRelayRouteDeps {
  db: PlatformDB;
  platformSecret: string;
  delivery: FactoryMachineDelivery;
  limiter?: FactoryRateLimiter;
  now?: () => number;
  log?: (message: string) => void;
}

const RUNNER_TYPES: readonly string[] = FACTORY_RUNNER_INBOUND_TYPES;
const EMPLOYEE_TYPES: readonly string[] = FACTORY_EMPLOYEE_OUTBOUND_TYPES;

export function createFactoryRelayRoutes(deps: FactoryRelayRouteDeps): { app: Hono; limiter: FactoryRateLimiter } {
  const app = new Hono();
  const limiter = deps.limiter ?? createFactoryRateLimiter({ limit: FACTORY_LIMITS.relayPerMinutePerMachine });
  const now = deps.now ?? (() => Date.now());
  const log = deps.log ?? ((message: string) => console.warn(`[platform-factory-relay] ${message}`));
  const fail = (code: FactoryErrorCode, status: ContentfulStatusCode) => ({ code, status });

  app.post(
    PLATFORM_FACTORY_PATHS.relay,
    bodyLimit({ maxSize: FACTORY_RELAY_REQUEST_BODY_BYTES, onError: (c) => c.json(factoryErrorBody("payload_too_large"), 413) }),
    async (c) => {
      const auth = await authenticateFactoryRuntime({ db: deps.db, platformSecret: deps.platformSecret, route: "relay", ...factoryRuntimeHeaders(c) });
      if (!auth.ok) return c.json(factoryErrorBody(auth.code), auth.status);
      const origin = auth.machine;
      if (!limiter.take(origin.machineId, now())) {
        c.header("Retry-After", "60");
        return c.json(factoryErrorBody("rate_limited"), 429);
      }
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch (error: unknown) {
        if (!(error instanceof SyntaxError)) throw error;
        return c.json(factoryErrorBody("invalid_request"), 400);
      }
      const parsed = FactoryRelayRequestSchema.safeParse(raw);
      if (!parsed.success) {
        const tooLarge = parsed.error.issues.some((issue) => issue.message === "Relay message is over 64 KiB");
        return tooLarge ? c.json(factoryErrorBody("payload_too_large"), 413) : c.json(factoryErrorBody("invalid_request"), 400);
      }
      const { targetSlot, message, wake } = parsed.data;
      const target = targetSlot === origin.runtimeSlot ? undefined : await getFactoryMachineBySlot(deps.db, origin.clerkUserId, targetSlot);
      const denied = !target || target.handle !== origin.handle || target.activationState !== "authorized"
        ? fail("relay_target_unknown", 404)
        : (() => {
            const targetRole = factoryComputerRole(target);
            if (auth.role === "coordinator") {
              return targetRole === "employee" && RUNNER_TYPES.includes(message.type) ? null : fail("message_type_not_allowed", 403);
            }
            return targetRole === "coordinator" && EMPLOYEE_TYPES.includes(message.type) ? null : fail("message_type_not_allowed", 403);
          })();
      if (denied) return c.json(factoryErrorBody(denied.code), denied.status);
      const result = await deps.delivery.deliver(target!, message, { originSlot: origin.runtimeSlot, wake });
      if (result.status >= 500) log(`relay ${message.type} ${origin.runtimeSlot} -> ${targetSlot} answered ${result.status}`);
      return c.json(result.body === undefined ? { status: result.status } : { status: result.status, body: result.body }, 200);
    },
  );
  return { app, limiter };
}
