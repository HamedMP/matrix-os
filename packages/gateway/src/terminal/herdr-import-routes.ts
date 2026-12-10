import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { TerminalTabIdSchema, TerminalWorkspaceIdSchema } from "@matrix-os/contracts";
import type { HerdrImportSession } from "@matrix-os/contracts/terminal-agent-status";
import type { RequestPrincipal } from "../request-principal.js";
import { terminalRuntimeOwnerAccess } from "../shell/workspace-routes.js";

const CACHE_MS = 2_000;
const MAX_BODY_BYTES = 16 * 1024;
const AdoptSchema = z.object({
  session: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/),
  spaceId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  exclude: z.array(z.string().regex(/^t[0-9a-z]{1,10}$/)).max(256),
}).strict();
const UnadoptSchema = z.object({
  workspaceId: TerminalWorkspaceIdSchema,
  tabIds: z.array(TerminalTabIdSchema).max(256).optional(),
}).strict();
const RUNTIME_STATUS: Readonly<Record<string, 400 | 404 | 409 | 429>> = { not_found: 404, invalid_request: 400, conflict: 409, capacity: 429 };

/**
 * `GET /api/terminal/herdr-import`: the owner's own Herdr sessions, read only (spec 2772
 * herdr-import phase 1). Owner only; not found while the import is off on the gateway or
 * the runtime; a generic 503 on failure. One runtime read serves every viewer for 2 s.
 */
export function createHerdrImportRoutes(options: {
  enabled: boolean;
  list: () => Promise<HerdrImportSession[] | null>;
  /** Phase 3c: adopt a Herdr space minus a checklist; null while the runtime has the import off. */
  adopt?: (input: z.infer<typeof AdoptSchema>) => Promise<unknown>;
  /** Phase 3c: remove Matrix's labels and tab records; never ends a program. */
  unadopt?: (input: z.infer<typeof UnadoptSchema>) => Promise<unknown>;
  getPrincipal: (context: Context) => RequestPrincipal;
  terminalOwnerIds: readonly string[];
  now?: () => number;
}): Hono {
  const app = new Hono();
  const now = options.now ?? Date.now;
  let cached: { at: number; value: Promise<HerdrImportSession[] | null> } | null = null;

  app.get("/", async (c) => {
    const access = terminalRuntimeOwnerAccess(options.getPrincipal(c), options.terminalOwnerIds);
    if (access === "unavailable") return c.json({ error: "Terminal operation unavailable" }, 503);
    if (access === "not_found" || !options.enabled) return c.json({ error: "Not found" }, 404);
    if (!cached || now() - cached.at >= CACHE_MS) {
      const value = options.list();
      cached = { at: now(), value };
      // A failed read is not served to the next viewer.
      value.catch((error: unknown) => {
        console.error("[terminal] herdr import list failed", error instanceof Error ? error.name : "unknown_error");
        if (cached?.value === value) cached = null;
      });
    }
    // The failure was logged where the read settled; the client gets the generic answer only.
    const outcome = await cached.value.then(
      (sessions) => ({ failed: false as const, sessions }),
      (error: unknown) => ({ failed: true as const, kind: error instanceof Error ? error.name : "unknown_error" }),
    );
    if (outcome.failed) return c.json({ error: "Terminal operation unavailable" }, 503);
    if (!outcome.sessions) return c.json({ error: "Not found" }, 404);
    return c.json({ sessions: outcome.sessions });
  });
  const limit = bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: "Request body is too large" }, 413) });
  const action = <T extends z.ZodType>(schema: T, run: ((input: z.infer<T>) => Promise<unknown>) | undefined) => async (c: Context) => {
    const access = terminalRuntimeOwnerAccess(options.getPrincipal(c), options.terminalOwnerIds);
    if (access === "unavailable") return c.json({ error: "Terminal operation unavailable" }, 503);
    if (access === "not_found" || !options.enabled || !run) return c.json({ error: "Not found" }, 404);
    let body: unknown;
    try { body = await c.req.json(); } catch (error: unknown) {
      if (!(error instanceof SyntaxError)) throw error;
      return c.json({ error: "Invalid request" }, 400);
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) return c.json({ error: "Invalid request" }, 400);
    try {
      const result = await run(parsed.data);
      return result === null ? c.json({ error: "Not found" }, 404) : c.json(result);
    } catch (error: unknown) {
      const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : null;
      const status = code ? RUNTIME_STATUS[code] : undefined;
      if (status) return c.json({ error: status === 404 ? "Not found" : "Terminal operation failed" }, status);
      console.error("[terminal] herdr import action failed", error instanceof Error ? error.name : "unknown_error");
      return c.json({ error: "Terminal operation unavailable" }, 503);
    }
  };
  app.post("/adopt", limit, action(AdoptSchema, options.adopt));
  app.post("/unadopt", limit, action(UnadoptSchema, options.unadopt));
  return app;
}
