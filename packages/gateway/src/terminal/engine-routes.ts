// GET /api/terminal/engine (spec 2772 A1, M5): which engine new workspaces take
// and whether herdr-core is ready. Owner-only; generic errors only.
import { setTimeout as delay } from "node:timers/promises";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import {
  TerminalEngineStatusSchema,
  TerminalMigrationEventSchema,
  type TerminalEngineStatus,
} from "@matrix-os/contracts/terminal-engine";
import { isRequestPrincipalError, mapRequestPrincipalError, type RequestPrincipal } from "../request-principal.js";
import { terminalRuntimeOwnerAccess } from "../shell/workspace-routes.js";
import { createRateLimiter, type RateLimiter } from "../security/rate-limiter.js";
import { studioV2TerminalsEnabled } from "./studio-v2-flag.js";

export interface TerminalEngineRuntime {
  /** Null from a runtime that predates the EngineStatus op. */
  engineStatus(): Promise<TerminalEngineStatus | null>;
  requestMigration?(): Promise<boolean>;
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
export function terminalEngineRuntimeFromSocket(client: TerminalEngineRuntime): TerminalEngineRuntime {
  return {
    ...(client.requestMigration ? { requestMigration: () => client.requestMigration!() } : {}),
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
  const migrationLimiter = createRateLimiter({ maxAttempts: 1, windowMs: 60_000, lockoutMs: 0, maxKeys: 32 });
  let streams = 0;

  async function authorize(c: Context): Promise<RequestPrincipal | Response> {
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
    return principal;
  }

  app.get("/", async (c) => {
    const principal = await authorize(c);
    if (principal instanceof Response) return principal;
    if (!limiter.check(principal.userId)) return c.json({ error: "rate_limited" }, 429);
    try {
      const status = await withTimeout(deps.runtime.engineStatus(), RUNTIME_TIMEOUT_MS);
      return c.json(TerminalEngineStatusSchema.parse(status ?? legacyStatus(now())));
    } catch (error: unknown) {
      console.warn("[terminal-engine] runtime status failed:", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "runtime_unavailable" }, 503);
    }
  });

  app.post("/migrate-now", bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: "invalid_request" }, 413) }), async (c) => {
    const principal = await authorize(c);
    if (principal instanceof Response) return principal;
    const body = (await c.req.text()).trim();
    if (body && body !== "{}") return c.json({ error: "invalid_request" }, 400);
    if (!migrationLimiter.check(principal.userId)) return c.json({ error: "rate_limited" }, 429);
    try {
      if (!deps.runtime.requestMigration || !await withTimeout(deps.runtime.requestMigration(), RUNTIME_TIMEOUT_MS)) {
        return c.json({ error: "runtime_unavailable" }, 503);
      }
      return c.json({ accepted: true }, 202);
    } catch (error) {
      console.warn("[terminal-engine] migration request failed", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "runtime_unavailable" }, 503);
    }
  });

  // Automatic and requested passes use the same report. The cursor lets a
  // reconnecting owner resume from the last event without repeating banners.
  app.get("/events", async (c) => {
    const principal = await authorize(c);
    if (principal instanceof Response) return principal;
    if (streams >= 16 || !limiter.check(principal.userId)) return c.json({ error: "rate_limited" }, 429);
    const cursor = c.req.header("Last-Event-ID");
    if (cursor && (!/^\d{1,16}$/.test(cursor) || !Number.isSafeInteger(Number(cursor)))) {
      return c.json({ error: "invalid_request" }, 400);
    }
    streams++;
    return streamSSE(c, async (stream) => {
      const abort = new AbortController();
      stream.onAbort(() => abort.abort());
      const timer = setTimeout(() => stream.abort(), 35_000).unref();
      let revision = Number(cursor ?? 0);
      try {
        for (let poll = 0; poll < 6 && !abort.signal.aborted; poll++) {
          if (poll > 0 && !await enabled()) break;
          const status = await withTimeout(deps.runtime.engineStatus(), RUNTIME_TIMEOUT_MS);
          const report = status?.migration;
          if (!abort.signal.aborted && report && report.revision > revision && (report.moved || report.waiting || report.failed)) {
            const event = TerminalMigrationEventSchema.parse({ type: "terminal.engine.migration", report });
            await stream.writeSSE({ event: event.type, data: JSON.stringify(event.report), id: String(report.revision) });
            revision = report.revision;
          }
          await delay(5_000, undefined, { signal: abort.signal, ref: false });
        }
      } catch (error) {
        if (!abort.signal.aborted) console.warn("[terminal-engine] migration event stream failed", error instanceof Error ? error.name : "UnknownError");
      } finally {
        clearTimeout(timer);
        streams--;
      }
    });
  });

  return app;
}
