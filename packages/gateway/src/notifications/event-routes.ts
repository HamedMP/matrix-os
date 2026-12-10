import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Kysely } from "kysely";
import { z } from "zod/v4";
import { MatrixComputerHandleSchema, MatrixComputerRuntimeSlotSchema, NotificationOpenPageSchema } from "@matrix-os/contracts";
import {
  hasVerifiedRuntimeBearer, isInteractiveOwnerPrincipal, isRequestPrincipalError, mapRequestPrincipalError,
  readPrincipalRuntimeConfig, requireRequestPrincipal, SAFE_PRINCIPAL_USER_ID,
} from "../request-principal.js";
import { createNotificationEventStatus } from "./event-status.js";
import type { NotificationDatabase } from "./schema.js";

const NotificationIdSchema = z.uuid();
const CursorSchema = z.string().regex(/^[0-9A-Za-z_-]{48}$/)
  .transform(value => Buffer.from(value, "base64url").toString("utf8")).pipe(NotificationIdSchema);
const OpenQuerySchema = z.object({
  state: z.tuple([z.literal("open")]),
  limit: z.tuple([z.string().regex(/^(?:[1-9][0-9]?|100)$/).transform(Number)]).optional(),
  cursor: z.tuple([CursorSchema]).optional(),
}).strict();
const invalid = (c: Context) => c.json({ error: "Invalid notification request" }, 400);
const unavailable = (c: Context) => c.json({ error: "Notifications unavailable" }, 503);

export function createNotificationEventRoutes(options: {
  db: Kysely<NotificationDatabase> | null;
  env: NodeJS.ProcessEnv;
  now?: () => number;
  onOpened?(id: string): void;
}): Hono {
  const app = new Hono();
  const { db, env, now = Date.now } = options;
  const ownerId = env.MATRIX_USER_ID || env.MATRIX_CLERK_USER_ID;
  const ownerIds = [env.MATRIX_USER_ID, env.MATRIX_CLERK_USER_ID];
  const handle = MatrixComputerHandleSchema.safeParse(env.MATRIX_HANDLE);
  const runtimeSlot = MatrixComputerRuntimeSlotSchema.safeParse(env.MATRIX_RUNTIME_SLOT).data;
  const principalConfig = readPrincipalRuntimeConfig(env);
  const events = db && ownerId && ownerId.length <= 128 && SAFE_PRINCIPAL_USER_ID.test(ownerId)
    ? createNotificationEventStatus(db, ownerId) : undefined;

  function withOwner(handler: (c: Context, status: NonNullable<typeof events>, handle: string) => Promise<Response>) {
    return async (c: Context) => {
      c.header("Cache-Control", "private, no-store");
      try {
        const principal = requireRequestPrincipal(c, principalConfig);
        if (!hasVerifiedRuntimeBearer(c) && !isInteractiveOwnerPrincipal(c, principal)) return c.json({ error: "Unauthorized" }, 401);
        if (ownerId && !ownerIds.includes(principal.userId)) return c.json({ error: "Forbidden" }, 403);
        if (!events || !handle.success) return unavailable(c);
        return await handler(c, events, handle.data);
      } catch (error: unknown) {
        if (isRequestPrincipalError(error)) {
          const mapped = mapRequestPrincipalError(error);
          return c.json(mapped.body, mapped.status);
        }
        console.warn("[notifications] Event status unavailable:", error instanceof Error ? error.name : "UnknownError");
        return unavailable(c);
      }
    };
  }

  app.get("/", withOwner(async (c, status, computerHandle) => {
    const query = OpenQuerySchema.safeParse(c.req.queries());
    if (!query.success) return invalid(c);
    const { limit, cursor } = query.data;
    const page = await status.listOpen(now(), limit?.[0] ?? 100, cursor?.[0]);
    return c.json(NotificationOpenPageSchema.parse({ handle: computerHandle, runtimeSlot, notifications: page.notifications,
      badge: page.badge, nextCursor: page.nextId ? Buffer.from(page.nextId).toString("base64url") : null }));
  }));

  app.post("/:id/opened", bodyLimit({ maxSize: 1024, onError: c => c.json({ error: "Request is too large" }, 413) }),
    withOwner(async (c, status) => {
      const id = NotificationIdSchema.safeParse(c.req.param("id"));
      if (!id.success || (c.req.raw.body && await c.req.text())) return invalid(c);
      if (await status.opened(id.data, now())) options.onOpened?.(id.data);
      return c.body(null, 204);
    }));
  return app;
}
