// GET /api/terminal/directory (spec 2772 C1, S1): this computer's terminals with
// their `<space>/<n>` addresses. Owner-only; generic errors only.
import { Hono, type Context } from "hono";
import {
  TerminalDirectoryPageSchema,
  TerminalDirectoryQuerySchema,
  type TerminalDirectoryEntry,
} from "@matrix-os/contracts/terminal-search";
import { isRequestPrincipalError, mapRequestPrincipalError, type RequestPrincipal } from "../request-principal.js";
import { createRateLimiter, type RateLimiter } from "../security/rate-limiter.js";
import { terminalRuntimeOwnerAccess } from "../shell/workspace-routes.js";
import { studioV2TerminalsEnabled } from "../terminal/studio-v2-flag.js";

const RUNTIME_TIMEOUT_MS = 5_000;

export interface TerminalDirectoryRouteDeps {
  runtime: { directory(): Promise<TerminalDirectoryEntry[]> };
  getPrincipal(context: Context): RequestPrincipal;
  terminalOwnerIds: readonly string[];
  enabled?: () => boolean | Promise<boolean>;
  rateLimiter?: RateLimiter;
  now?: () => number;
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("terminal runtime timed out")), ms); });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export function createTerminalDirectoryRoutes(deps: TerminalDirectoryRouteDeps): Hono {
  const app = new Hono();
  const enabled = deps.enabled ?? (() => studioV2TerminalsEnabled());
  const limiter = deps.rateLimiter ?? createRateLimiter({ maxAttempts: 120, windowMs: 60_000, lockoutMs: 0, maxKeys: 1_000 });
  const now = deps.now ?? Date.now;

  app.get("/", async (c) => {
    if (!(await enabled())) return c.json({ error: "unavailable" }, 503);
    let principal: RequestPrincipal;
    try {
      principal = deps.getPrincipal(c);
    } catch (error: unknown) {
      if (!isRequestPrincipalError(error)) throw error;
      const mapped = mapRequestPrincipalError(error);
      if (mapped.log) console.error("[terminal-directory] principal misconfigured:", error.name);
      return c.json(mapped.body, mapped.status);
    }
    const access = terminalRuntimeOwnerAccess(principal, deps.terminalOwnerIds);
    if (access === "unavailable") return c.json({ error: "misconfigured" }, 503);
    if (access !== "allowed") return c.json({ error: "forbidden" }, 403);
    const query = TerminalDirectoryQuerySchema.safeParse(c.req.query());
    if (!query.success) return c.json({ error: "invalid_request" }, 400);
    if (!limiter.check(principal.userId)) return c.json({ error: "rate_limited" }, 429);
    let entries: TerminalDirectoryEntry[];
    try {
      entries = await withTimeout(deps.runtime.directory(), RUNTIME_TIMEOUT_MS);
    } catch (error: unknown) {
      console.warn("[terminal-directory] runtime directory failed:", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "runtime_unavailable" }, 503);
    }
    const offset = Number(query.data.cursor ?? "0");
    const page = entries.slice(offset, offset + query.data.limit);
    const next = offset + page.length;
    return c.json(TerminalDirectoryPageSchema.parse({
      entries: page,
      nextCursor: next < entries.length ? String(next) : null,
      observedAt: new Date(now()).toISOString(),
    }));
  });

  return app;
}
