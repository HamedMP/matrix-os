// GET /api/terminal/search (spec 2772 C2, S2): literal search over this
// computer's terminal text. Owner-only; 2 concurrent and 10/s per owner.
import { Hono, type Context } from "hono";
import {
  TerminalSearchQuerySchema,
  TerminalSearchResultSchema,
  type TerminalSearchResult,
} from "@matrix-os/contracts/terminal-search";
import { isRequestPrincipalError, mapRequestPrincipalError, type RequestPrincipal } from "../request-principal.js";
import { createRateLimiter, type RateLimiter } from "../security/rate-limiter.js";
import { terminalRuntimeOwnerAccess } from "../shell/workspace-routes.js";
import { studioV2TerminalsEnabled } from "../terminal/studio-v2-flag.js";

const RUNTIME_TIMEOUT_MS = 2_500;
const MAX_CONCURRENT_PER_OWNER = 2;
const MAX_TRACKED_OWNERS = 1_000;

export interface TerminalSearchRuntime {
  search(input: { q: string; limit: number; cursor?: string; since?: string; agentsOnly?: boolean; computer?: string }): Promise<TerminalSearchResult | null>;
}

export interface TerminalSearchRouteDeps {
  runtime: TerminalSearchRuntime;
  getPrincipal(context: Context): RequestPrincipal;
  terminalOwnerIds: readonly string[];
  enabled?: () => boolean | Promise<boolean>;
  rateLimiter?: RateLimiter;
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("terminal runtime timed out")), ms); });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export function createTerminalSearchRoutes(deps: TerminalSearchRouteDeps): Hono {
  const app = new Hono();
  const enabled = deps.enabled ?? (() => studioV2TerminalsEnabled());
  const limiter = deps.rateLimiter ?? createRateLimiter({ maxAttempts: 10, windowMs: 1_000, lockoutMs: 0, maxKeys: MAX_TRACKED_OWNERS });
  // In-flight searches per owner; entries leave when their count returns to zero.
  const inFlight = new Map<string, number>();

  app.get("/", async (c) => {
    if (!(await enabled())) return c.json({ error: "unavailable" }, 503);
    let principal: RequestPrincipal;
    try {
      principal = deps.getPrincipal(c);
    } catch (error: unknown) {
      if (!isRequestPrincipalError(error)) throw error;
      const mapped = mapRequestPrincipalError(error);
      if (mapped.log) console.error("[terminal-search] principal misconfigured:", error.name);
      return c.json(mapped.body, mapped.status);
    }
    const access = terminalRuntimeOwnerAccess(principal, deps.terminalOwnerIds);
    if (access === "unavailable") return c.json({ error: "misconfigured" }, 503);
    if (access !== "allowed") return c.json({ error: "forbidden" }, 403);
    const query = TerminalSearchQuerySchema.safeParse(c.req.query());
    if (!query.success) return c.json({ error: "invalid_request" }, 400);
    const owner = principal.userId;
    const running = inFlight.get(owner) ?? 0;
    if (running >= MAX_CONCURRENT_PER_OWNER || !limiter.check(owner)) return c.json({ error: "rate_limited" }, 429);
    if (running === 0 && inFlight.size >= MAX_TRACKED_OWNERS) return c.json({ error: "rate_limited" }, 429);
    inFlight.set(owner, running + 1);
    try {
      const result = await withTimeout(deps.runtime.search({
        q: query.data.q,
        limit: query.data.limit,
        ...(query.data.cursor ? { cursor: query.data.cursor } : {}),
        ...(query.data.since ? { since: query.data.since } : {}),
        ...(query.data.agentsOnly !== undefined ? { agentsOnly: query.data.agentsOnly } : {}),
        ...(query.data.computer ? { computer: query.data.computer } : {}),
      }), RUNTIME_TIMEOUT_MS);
      if (!result) return c.json({ error: "unavailable" }, 503);
      return c.json(TerminalSearchResultSchema.parse(result));
    } catch (error: unknown) {
      console.warn("[terminal-search] runtime search failed:", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "runtime_unavailable" }, 503);
    } finally {
      const left = (inFlight.get(owner) ?? 1) - 1;
      if (left <= 0) inFlight.delete(owner);
      else inFlight.set(owner, left);
    }
  });

  return app;
}
