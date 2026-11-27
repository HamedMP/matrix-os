/** Owner-only Settings > Apps routes under /api/apps/manage (spec 2712, layer 1). */
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { SAFE_SLUG } from "../app-runtime/manifest-schema.js";
import {
  getOptionalRequestPrincipal,
  isRequestPrincipalError,
  mapRequestPrincipalError,
  MissingRequestPrincipalError,
  type RequestPrincipal,
} from "../request-principal.js";
import { AppCatalogStateError } from "./catalog-state-repository.js";
import { AppManagerError, type AppManagerService } from "./service.js";

const MANAGE_BODY_LIMIT_BYTES = 1024;
const SlugSchema = z.string().regex(SAFE_SLUG);
const RangeSchema = z.enum(["7", "30", "90"]).default("30").transform((value) => Number(value) as 7 | 30 | 90);
const ActionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("hide") }),
  z.strictObject({ type: z.literal("show") }),
  z.strictObject({ type: z.literal("archive") }),
  z.strictObject({ type: z.literal("restore") }),
]);

export interface AppManagerRouteOptions {
  /** Null when owner Postgres is unavailable; routes then answer 503. */
  service: Pick<AppManagerService, "list" | "apply" | "delete"> | null;
  ownerId: string | null;
  getPrincipal?: (c: Context) => RequestPrincipal | null;
}

class AppManagerRouteError extends Error {
  constructor(readonly code: "forbidden" | "unavailable") {
    super("App management route failed");
    this.name = "AppManagerRouteError";
  }
}

function failure(c: Context, error: unknown): Response {
  if (error instanceof Error && error.name === "BodyLimitError") {
    return c.json({ error: "Request too large", code: "invalid_request" }, 413);
  }
  if (isRequestPrincipalError(error)) {
    const mapped = mapRequestPrincipalError(error, "App management is unavailable");
    if (mapped.log) console.warn("[app-manager] principal unavailable", error.name);
    return c.json(mapped.body, mapped.status);
  }
  if (error instanceof z.ZodError || error instanceof SyntaxError
    || (error instanceof AppCatalogStateError && error.code === "invalid")) {
    return c.json({ error: "Invalid request", code: "invalid_request" }, 400);
  }
  if (error instanceof AppManagerRouteError && error.code === "forbidden") {
    return c.json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  if (error instanceof AppManagerError) {
    switch (error.code) {
      case "not_found": return c.json({ error: "App not found", code: "not_found" }, 404);
      case "not_archived": return c.json({ error: "Archive the app before deleting it", code: "not_archived" }, 409);
      case "still_shared": return c.json({
        error: "The app is still shared; retry archive first", code: "still_shared", stillShared: error.stillShared,
      }, 409);
    }
  }
  if (!(error instanceof AppManagerRouteError)) {
    console.warn("[app-manager] request failed", error instanceof Error ? error.name : "UnknownError");
  }
  return c.json({ error: "App management is unavailable", code: "unavailable" }, 503);
}

export function registerAppManagerRoutes(app: Hono, options: AppManagerRouteOptions): void {
  const getPrincipal = options.getPrincipal ?? ((c: Context) => getOptionalRequestPrincipal(c));
  const limit = bodyLimit({
    maxSize: MANAGE_BODY_LIMIT_BYTES,
    onError: (c) => c.json({ error: "Request too large", code: "invalid_request" }, 413),
  });

  function authorize(c: Context): { ownerId: string; service: NonNullable<AppManagerRouteOptions["service"]> } {
    const principal = getPrincipal(c);
    if (!principal) throw new MissingRequestPrincipalError();
    if (!options.ownerId || !options.service) throw new AppManagerRouteError("unavailable");
    if (principal.userId !== options.ownerId) throw new AppManagerRouteError("forbidden");
    return { ownerId: principal.userId, service: options.service };
  }

  app.get("/api/apps/manage", async (c) => {
    c.header("Cache-Control", "private, no-store");
    try {
      const { service } = authorize(c);
      const range = RangeSchema.parse(c.req.query("range"));
      return c.json(await service.list(range));
    } catch (error: unknown) {
      return failure(c, error);
    }
  });

  app.post("/api/apps/manage/:slug/actions", limit, async (c) => {
    c.header("Cache-Control", "private, no-store");
    try {
      const { ownerId, service } = authorize(c);
      const slug = SlugSchema.parse(c.req.param("slug"));
      const action = ActionSchema.parse(await c.req.json());
      return c.json(await service.apply(ownerId, slug, action));
    } catch (error: unknown) {
      return failure(c, error);
    }
  });

  app.delete("/api/apps/manage/:slug", limit, async (c) => {
    c.header("Cache-Control", "private, no-store");
    try {
      const { ownerId, service } = authorize(c);
      const slug = SlugSchema.parse(c.req.param("slug"));
      // Read the ignored body so the limit also applies to chunked requests.
      await c.req.text();
      await service.delete(ownerId, slug);
      return c.json({ ok: true });
    } catch (error: unknown) {
      return failure(c, error);
    }
  });
}
