import type { Context, Hono, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Kysely } from "kysely";
import { z } from "zod/v4";
import { MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import {
  NotificationDeviceIdSchema, NotificationDevicePatchSchema, NotificationTestRequestSchema, type NotificationTestResult,
} from "@matrix-os/contracts/notifications";
import {
  hasVerifiedRuntimeBearer, isInteractiveOwnerPrincipal, isRequestPrincipalError, mapRequestPrincipalError,
  readPrincipalRuntimeConfig, requireRequestPrincipal, SAFE_PRINCIPAL_USER_ID,
} from "../request-principal.js";
import { createNotificationDeviceStore } from "./device-store.js";
import { NotificationPresenceRegistry } from "./presence-registry.js";
import type { NotificationDatabase } from "./schema.js";
import { createNotificationSocketHandler, type UpgradeNotificationWebSocket } from "./ws-route.js";

const DEVICE_SWEEP_MS = 60 * 60_000;
const DEVICE_SETTINGS_PATH = "/api/notifications/devices";
const NOTIFICATION_SOCKET_PATH = "/ws/notifications";
const TEST_WINDOW_MS = 60_000;
const TEST_LIMIT = 3;
// Platform selects a runtime from this query before forwarding the protected API call.
const RequestQuerySchema = z.object({ runtime: z.tuple([MatrixComputerRuntimeSlotSchema]).optional() }).strict();
const limitBody = bodyLimit({ maxSize: 1024, onError: c => c.json({ error: "Request is too large" }, 413) });
const unavailable = (c: Context) => c.json({ error: "Notifications unavailable" }, 503);
const invalid = (c: Context) => c.json({ error: "Invalid device settings" }, 400);

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

export function createNotificationPresenceRuntime(options: {
  db: Kysely<NotificationDatabase> | null;
  env: NodeJS.ProcessEnv;
  now?: () => number;
  sendTest?(deviceId: string): Promise<NotificationTestResult> | undefined;
  warn?: (context: string, error: unknown) => void;
}) {
  const { db, env, now = Date.now, warn = (context, error) => {
    console.warn(`[notifications] ${context}:`, error instanceof Error ? error.name : "UnknownError");
  } } = options;
  // A verified Clerk alias and the runtime's canonical ID share the same owner rows.
  const ownerIds = [env.MATRIX_USER_ID, env.MATRIX_CLERK_USER_ID];
  const ownerId = env.MATRIX_USER_ID || env.MATRIX_CLERK_USER_ID;
  const principalConfig = readPrincipalRuntimeConfig({ ...env, MATRIX_USER_ID: ownerId });
  const scope = db && ownerId && ownerId.length <= 128 && SAFE_PRINCIPAL_USER_ID.test(ownerId) ? {
    registry: new NotificationPresenceRegistry(ownerId, now, warn),
    devices: createNotificationDeviceStore(db, ownerId, now),
  } : undefined;
  let closed = false;
  const testSends: number[] = []; // Per owner runtime; capped by TEST_LIMIT and expires after TEST_WINDOW_MS.
  let sweep: Promise<void> | undefined;
  const timer = scope && ownerId ? setInterval(() => {
    if (closed || sweep) return;
    const activeDeviceIds = scope.registry.list(ownerId).map(record => record.deviceId);
    sweep = scope.devices.sweep(activeDeviceIds).then(({ seen, evicted }) => {
      for (const row of seen) scope.registry.noteDeviceSeen(row.device_id, row.last_seen_at);
      for (const row of evicted) scope.registry.evictDevice(row.device_id, row.last_seen_at);
    }).catch((error: unknown) => {
      warn("Notification devices sweep failed", error);
    }).finally(() => { sweep = undefined; });
  }, DEVICE_SWEEP_MS) : undefined;
  timer?.unref?.();

  const withOwner: MiddlewareHandler = async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    try {
      const principal = requireRequestPrincipal(c, principalConfig);
      if (!hasVerifiedRuntimeBearer(c) && !isInteractiveOwnerPrincipal(c, principal)) {
        return c.json({ error: "Unauthorized" }, 401);
      }
      if (ownerId && !ownerIds.includes(principal.userId)) return c.json({ error: "Forbidden" }, 403);
    } catch (error: unknown) {
      if (!isRequestPrincipalError(error)) throw error;
      const mapped = mapRequestPrincipalError(error, "Notifications unavailable");
      if (mapped.log) warn("Notification principal unavailable", error);
      return c.json(mapped.body, mapped.status);
    }
    if (closed || !scope) return unavailable(c);
    // Hono may map a downstream error before this middleware regains control.
    await next();
  };

  function withDevices(handler: (c: Context, services: NonNullable<typeof scope>) => Promise<Response>) {
    return async (c: Context) => {
      if (!scope) return unavailable(c);
      if (!RequestQuerySchema.safeParse(c.req.queries()).success) return invalid(c);
      try {
        return await handler(c, scope);
      } catch (error: unknown) {
        warn("Notification devices unavailable", error);
        return unavailable(c);
      }
    };
  }

  return {
    registry: scope?.registry,
    registerRoutes(app: Hono, upgrade: UpgradeNotificationWebSocket): void {
      const handler = scope && createNotificationSocketHandler({ ...scope, upgrade, warn });
      app.get(NOTIFICATION_SOCKET_PATH, withOwner, handler ?? unavailable);
      app.get(DEVICE_SETTINGS_PATH, withOwner, withDevices(async (c, services) => {
        return c.json({ devices: await services.devices.list() });
      }));
      app.patch(`${DEVICE_SETTINGS_PATH}/:deviceId`, withOwner,
        limitBody,
        withDevices(async (c, services) => {
          const id = NotificationDeviceIdSchema.safeParse(c.req.param("deviceId"));
          if (!id.success) return invalid(c);
          const patch = NotificationDevicePatchSchema.safeParse(await readJson(c));
          if (!patch.success) return invalid(c);
          const device = await services.devices.patch(id.data, patch.data);
          if (!device) return c.json({ error: "Device not found" }, 404);
          if (patch.data.enabled !== undefined) services.registry.setDeviceEnabled(device.deviceId, device.enabled);
          return c.json({ device });
        }));
      app.post("/api/notifications/test", withOwner, limitBody, withDevices(async c => {
        const input = NotificationTestRequestSchema.safeParse(await readJson(c));
        if (!input.success) return invalid(c);
        const at = now();
        while (testSends.length && testSends[0]! <= at - TEST_WINDOW_MS) testSends.shift();
        if (testSends.length >= TEST_LIMIT) {
          c.header("Retry-After", String(Math.ceil((testSends[0]! + TEST_WINDOW_MS - at) / 1000)));
          return c.json({ error: "Too many test notifications" }, 429);
        }
        testSends.push(at);
        const result = await options.sendTest?.(input.data.deviceId);
        return c.json(result ?? { delivered: false, channel: null });
      }));
    },
    async close(): Promise<void> {
      closed = true;
      if (timer) clearInterval(timer);
      scope?.registry.close();
      await sweep;
    },
  };
}
