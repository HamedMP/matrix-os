// /api/terminal/themes (spec 2772 B4, B5): the owner's user and imported themes.
//   GET                list (built-ins live in every client)
//   POST               create or import a batch of at most 50 (256 KB, 10 imports/min)
//   PUT    /:themeId   replace one (16 KB)
//   DELETE /:themeId   remove one (1 KB body limit)
// Owner-only, studio_v2_terminals gated, generic errors. The server re-validates
// every theme a client parsed (imports are parsed in the renderer).
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { TerminalThemeIdSchema } from "@matrix-os/contracts/terminal-themes";
import { isRequestPrincipalError, mapRequestPrincipalError, type RequestPrincipal } from "../request-principal.js";
import { createRateLimiter, type RateLimiter } from "../security/rate-limiter.js";
import { terminalRuntimeOwnerAccess } from "../shell/workspace-routes.js";
import { studioV2TerminalsEnabled } from "../terminal/studio-v2-flag.js";
import {
  MAX_USER_THEMES,
  TerminalThemeInputSchema,
  ThemeLimitError,
  ThemeNotFoundError,
  type TerminalThemeFiles,
} from "./theme-files.js";

const CreateSchema = z.object({ themes: z.array(TerminalThemeInputSchema).min(1).max(50) }).strict();

export interface TerminalThemeRouteDeps {
  files: TerminalThemeFiles;
  getPrincipal(context: Context): RequestPrincipal;
  terminalOwnerIds: readonly string[];
  enabled?: () => boolean | Promise<boolean>;
  importLimiter?: RateLimiter;
  /**
   * Tells the owner's connected clients that their themes changed, so they
   * reload them (an edited selected palette repaints every window). Required so
   * production wiring cannot leave it out.
   */
  notifyOwner(ownerId: string, event: TerminalThemesChangedEvent): void;
}

/** Generic change event: a timestamp only, never a theme or its id. */
export interface TerminalThemesChangedEvent {
  type: "terminal-themes:changed";
  updatedAt: string;
}

export function createTerminalThemeRoutes(deps: TerminalThemeRouteDeps): Hono {
  const app = new Hono();
  const enabled = deps.enabled ?? (() => studioV2TerminalsEnabled());
  const importLimiter = deps.importLimiter ?? createRateLimiter({ maxAttempts: 10, windowMs: 60_000, lockoutMs: 0, maxKeys: 1_000 });
  const limit = (maxSize: number) => bodyLimit({ maxSize, onError: (c) => c.json({ error: "invalid_request" }, 413) });

  async function owner(c: Context): Promise<RequestPrincipal | Response> {
    if (!(await enabled())) return c.json({ error: "unavailable" }, 503);
    let principal: RequestPrincipal;
    try {
      principal = deps.getPrincipal(c);
    } catch (error: unknown) {
      if (!isRequestPrincipalError(error)) throw error;
      const mapped = mapRequestPrincipalError(error);
      if (mapped.log) console.error("[terminal-themes] principal misconfigured:", error.name);
      return c.json(mapped.body, mapped.status);
    }
    const access = terminalRuntimeOwnerAccess(principal, deps.terminalOwnerIds);
    if (access === "unavailable") return c.json({ error: "misconfigured" }, 503);
    if (access !== "allowed") return c.json({ error: "forbidden" }, 403);
    return principal;
  }

  async function body(c: Context): Promise<unknown | Response> {
    try {
      return await c.req.json();
    } catch (error: unknown) {
      if (error instanceof SyntaxError) return c.json({ error: "invalid_request" }, 400);
      throw error;
    }
  }

  function failure(c: Context, error: unknown, label: string) {
    if (error instanceof ThemeNotFoundError) return c.json({ error: "not_found" }, 404);
    if (error instanceof ThemeLimitError) return c.json({ error: "theme_limit_reached", limit: MAX_USER_THEMES }, 409);
    console.error(`[terminal-themes] ${label} failed:`, error instanceof Error ? error.name : "UnknownError");
    return c.json({ error: "runtime_unavailable" }, 503);
  }

  // After a write succeeded; a failed broadcast never fails the write.
  function announce(ownerId: string): void {
    try {
      deps.notifyOwner(ownerId, { type: "terminal-themes:changed", updatedAt: new Date().toISOString() });
    } catch (error: unknown) {
      console.warn("[terminal-themes] change notification failed:", error instanceof Error ? error.name : "UnknownError");
    }
  }

  app.get("/", async (c) => {
    const principal = await owner(c);
    if (principal instanceof Response) return principal;
    try {
      return c.json({ themes: await deps.files.list(), limit: MAX_USER_THEMES });
    } catch (error: unknown) {
      return failure(c, error, "list");
    }
  });

  app.post("/", limit(256 * 1024), async (c) => {
    const principal = await owner(c);
    if (principal instanceof Response) return principal;
    if (!importLimiter.check(principal.userId)) return c.json({ error: "rate_limited" }, 429, { "Retry-After": "60" });
    const raw = await body(c);
    if (raw instanceof Response) return raw;
    const request = CreateSchema.safeParse(raw);
    if (!request.success) return c.json({ error: "invalid_request" }, 400);
    try {
      const result = await deps.files.importBatch(request.data.themes);
      if (result.imported.length > 0) announce(principal.userId);
      return c.json(result, result.imported.length > 0 ? 201 : 409);
    } catch (error: unknown) {
      return failure(c, error, "create");
    }
  });

  app.put("/:themeId", limit(16 * 1024), async (c) => {
    const principal = await owner(c);
    if (principal instanceof Response) return principal;
    const id = TerminalThemeIdSchema.safeParse(c.req.param("themeId"));
    const raw = await body(c);
    if (raw instanceof Response) return raw;
    const theme = TerminalThemeInputSchema.safeParse(raw);
    if (!id.success || !theme.success) return c.json({ error: "invalid_request" }, 400);
    try {
      const updated = await deps.files.update(id.data, theme.data);
      announce(principal.userId);
      return c.json(updated);
    } catch (error: unknown) {
      return failure(c, error, "update");
    }
  });

  app.delete("/:themeId", limit(1024), async (c) => {
    const principal = await owner(c);
    if (principal instanceof Response) return principal;
    const id = TerminalThemeIdSchema.safeParse(c.req.param("themeId"));
    if (!id.success) return c.json({ error: "invalid_request" }, 400);
    try {
      await deps.files.remove(id.data);
      announce(principal.userId);
      return c.json({ ok: true });
    } catch (error: unknown) {
      return failure(c, error, "remove");
    }
  });

  return app;
}
