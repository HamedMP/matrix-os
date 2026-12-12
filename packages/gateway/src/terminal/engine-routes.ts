// GET /api/terminal/engine (spec 2772 A1, M5): which engine new workspaces take
// and whether herdr-core is ready. Owner-only; generic errors only.
import { Hono, type Context } from "hono";
import {
  TerminalEngineStatusSchema,
  type TerminalEngineStatus,
} from "@matrix-os/contracts/terminal-engine";
import { isRequestPrincipalError, mapRequestPrincipalError, type RequestPrincipal } from "../request-principal.js";
import { terminalRuntimeOwnerAccess } from "../shell/workspace-routes.js";
import { createRateLimiter, type RateLimiter } from "../security/rate-limiter.js";
import { studioV2TerminalsEnabled } from "./studio-v2-flag.js";

export interface TerminalEngineRuntime {
  /** Null from a runtime that predates the EngineStatus op. */
  engineStatus(): Promise<TerminalEngineStatus | null>;
}

export interface TerminalEngineRouteDeps {
  runtime: TerminalEngineRuntime;
  getPrincipal(context: Context): RequestPrincipal;
  /** The computer's single owner; collaborators and org members never see the engine. */
  terminalOwnerIds: readonly string[];
  /** Defaults to the Studio v2 terminals flag (WS-2 featureGate port, else the dev stub). */
  enabled?: () => Promise<boolean>;
  rateLimiter?: RateLimiter;
  now?: () => number;
}

const RUNTIME_TIMEOUT_MS = 5_000;

/**
 * The runtime socket client as an engine source. A runtime from before spec
 * 2772 refuses the unknown op with `invalid_request`; that reads as "no herdr".
 */
export function terminalEngineRuntimeFromSocket(client: { engineStatus(): Promise<TerminalEngineStatus | null> }): TerminalEngineRuntime {
  return {
    async engineStatus() {
      try {
        return await client.engineStatus();
      } catch (error: unknown) {
        if ((error as { code?: unknown } | null)?.code === "invalid_request") return null;
        throw error;
      }
    },
  };
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("terminal runtime timed out")), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

function legacyStatus(now: number): TerminalEngineStatus {
  return { engine: "zellij", herdr: { ready: false, reason: "not_installed" }, observedAt: new Date(now).toISOString() };
}

export function createTerminalEngineRoutes(deps: TerminalEngineRouteDeps): Hono {
  const app = new Hono();
  const enabled = deps.enabled ?? (() => studioV2TerminalsEnabled());
  const limiter = deps.rateLimiter ?? createRateLimiter({ maxAttempts: 60, windowMs: 60_000, lockoutMs: 0, maxKeys: 1_000 });
  const now = deps.now ?? Date.now;

  app.get("/", async (c: Context) => {
    if (!(await enabled())) return c.json({ error: "unavailable" }, 503);
    let principal: RequestPrincipal;
    try {
      principal = deps.getPrincipal(c);
    } catch (error: unknown) {
      if (!isRequestPrincipalError(error)) throw error;
      const mapped = mapRequestPrincipalError(error);
      if (mapped.log) console.error("[terminal-engine] principal misconfigured:", error.name);
      return c.json(mapped.body, mapped.status);
    }
    const access = terminalRuntimeOwnerAccess(principal, deps.terminalOwnerIds);
    if (access === "unavailable") return c.json({ error: "misconfigured" }, 503);
    if (access !== "allowed") return c.json({ error: "forbidden" }, 403);
    if (!limiter.check(principal.userId)) return c.json({ error: "rate_limited" }, 429);
    try {
      const status = await withTimeout(deps.runtime.engineStatus(), RUNTIME_TIMEOUT_MS);
      return c.json(TerminalEngineStatusSchema.parse(status ?? legacyStatus(now())));
    } catch (error: unknown) {
      console.warn("[terminal-engine] runtime status failed:", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "runtime_unavailable" }, 503);
    }
  });

  return app;
}
