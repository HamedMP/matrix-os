import { Hono, type Context } from "hono";
import type { HerdrImportSession } from "@matrix-os/contracts/terminal-agent-status";
import type { RequestPrincipal } from "../request-principal.js";
import { terminalRuntimeOwnerAccess } from "../shell/workspace-routes.js";

const CACHE_MS = 2_000;

/**
 * `GET /api/terminal/herdr-import`: the owner's own Herdr sessions, read only (spec 2772
 * herdr-import phase 1). Owner only; not found while the import is off on the gateway or
 * the runtime; a generic 503 on failure. One runtime read serves every viewer for 2 s.
 */
export function createHerdrImportRoutes(options: {
  enabled: boolean;
  list: () => Promise<HerdrImportSession[] | null>;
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
  return app;
}
