import type { Context, Hono, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Kysely } from "kysely";
import { NotificationDeviceIdSchema, NotificationDevicePatchSchema } from "@matrix-os/contracts/notifications";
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
const unavailable = (c: Context) => c.json({ error: "Notifications unavailable" }, 503);
const invalid = (c: Context) => c.json({ error: "Invalid device settings" }, 400);

export function createNotificationPresenceRuntime(options: {
  db: Kysely<NotificationDatabase> | null;
  env: NodeJS.ProcessEnv;
  now?: () => number;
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
      if (Object.keys(c.req.queries()).length) return invalid(c);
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
        bodyLimit({ maxSize: 1024, onError: c => c.json({ error: "Request is too large" }, 413) }),
        withDevices(async (c, services) => {
          const id = NotificationDeviceIdSchema.safeParse(c.req.param("deviceId"));
          if (!id.success) return invalid(c);
          let body: unknown;
          try {
            body = await c.req.json();
          } catch (error: unknown) {
            if (!(error instanceof SyntaxError)) throw error;
            return invalid(c);
          }
          const patch = NotificationDevicePatchSchema.safeParse(body);
          if (!patch.success) return invalid(c);
          const device = await services.devices.patch(id.data, patch.data);
          if (!device) return c.json({ error: "Device not found" }, 404);
          if (patch.data.enabled !== undefined) services.registry.setDeviceEnabled(device.deviceId, device.enabled);
          return c.json({ device });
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
