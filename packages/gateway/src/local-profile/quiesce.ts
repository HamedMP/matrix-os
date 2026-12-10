import type { Context, Hono, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";

/**
 * Spec 2800 quiesce (launch contract §7 handover step 1; linking stage): before a handover, a restart or linking, the
 * supervisor asks the gateway to stop taking new owner writes and runs, wait for gateway-owned work, then report or
 * interrupt it with recovery. Mounted only on the private socket, behind the local-owner bearer.
 */

export const QUIESCE_MAX_WAIT_MS = 300_000;
const POLL_MS = 250;
const BODY_LIMIT_BYTES = 1024;

export type QuiesceReason = "handover" | "restart" | "link" | "stop";

/** Gateway-owned work (Chat turns, agent runs, …). `active` throws when it can't be counted. */
export interface QuiesceWork {
  active(): Promise<number>;
  /** Marks the remaining work interrupted with its existing recovery (Retry/Resume); returns how many. */
  interrupt(reason: QuiesceReason): Promise<number>;
}

export type QuiesceResult =
  | { state: "quiesced"; interrupted: number }
  /** The limit passed with work still running (`null`: it couldn't be counted); still quiescing. */
  | { state: "busy"; active: number | null }
  /** Resumed by the supervisor while waiting. */
  | { state: "resumed" };

export interface QuiesceController {
  state(): "ready" | "quiescing";
  quiesce(input: { reason: QuiesceReason; waitMs: number; onTimeout: "report" | "interrupt" }): Promise<QuiesceResult>;
  resume(): void;
}

/** Sums several work sources; any source that can't be counted makes the total unknown (throws). */
export function combineQuiesceWork(sources: readonly QuiesceWork[]): QuiesceWork {
  return {
    async active() {
      const counts = await Promise.all(sources.map((source) => source.active()));
      return counts.reduce((sum, count) => sum + count, 0);
    },
    async interrupt(reason) {
      const counts = await Promise.all(sources.map((source) => source.interrupt(reason)));
      return counts.reduce((sum, count) => sum + count, 0);
    },
  };
}

export function createQuiesceController(options: {
  work: QuiesceWork;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): QuiesceController {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
  let quiescing = false;
  /** Bumped by resume, so a wait started before it ends as resumed. */
  let generation = 0;

  async function count(): Promise<number | null> {
    try { return await options.work.active(); }
    catch (error: unknown) {
      console.warn("[local-profile] quiesce: running work could not be counted", error instanceof Error ? error.name : "UnknownError");
      return null;
    }
  }

  return {
    state: () => (quiescing ? "quiescing" : "ready"),
    async quiesce({ reason, waitMs, onTimeout }) {
      quiescing = true;
      const started = generation;
      const deadline = now() + Math.min(Math.max(waitMs, 0), QUIESCE_MAX_WAIT_MS);
      let active = await count();
      while (active !== 0 && now() < deadline) {
        if (generation !== started) return { state: "resumed" };
        await sleep(Math.min(POLL_MS, Math.max(deadline - now(), 0)));
        if (generation !== started) return { state: "resumed" };
        active = await count();
      }
      if (generation !== started) return { state: "resumed" };
      if (active === 0) return { state: "quiesced", interrupted: 0 };
      if (onTimeout === "report") return { state: "busy", active };
      const interrupted = await options.work.interrupt(reason);
      const after = await count();
      if (after !== 0) throw new Error("Running work did not stop after interruption");
      return { state: "quiesced", interrupted };
    },
    resume() {
      quiescing = false;
      generation += 1;
    },
  };
}

const QuiesceRequestSchema = z.strictObject({
  reason: z.enum(["handover", "restart", "link", "stop"]),
  waitMs: z.number().int().min(0).max(QUIESCE_MAX_WAIT_MS),
  onTimeout: z.enum(["report", "interrupt"]),
});

const SUPERVISOR_PATH = /^\/supervisor\//;
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** While quiescing, every write except the supervisor's own routes gets 503 `quiescing`; reads and /health pass. */
export function quiesceWriteGate(quiesce: QuiesceController): MiddlewareHandler {
  return async (c, next) => {
    if (quiesce.state() === "quiescing" && !READ_METHODS.has(c.req.method) && !SUPERVISOR_PATH.test(c.req.path)) {
      c.header("Retry-After", "5");
      c.header("Cache-Control", "no-store");
      return c.json({ error: { code: "quiescing", message: "This computer is pausing. Try again in a moment." } }, 503);
    }
    await next();
  };
}

const invalid = (c: Context) => c.json({ error: { code: "invalid_request", message: "Request is invalid" } }, 400);

/**
 * POST /supervisor/quiesce and POST /supervisor/resume. `isSupervisor` must accept only a request already verified
 * by the local-owner bearer on the private listener (only the supervisor holds that bearer).
 */
export function registerSupervisorRoutes(app: Hono, options: { quiesce: QuiesceController; isSupervisor(c: Context): boolean }): void {
  const limit = bodyLimit({ maxSize: BODY_LIMIT_BYTES, onError: (c) => c.json({ error: { code: "invalid_request", message: "Request is too large" } }, 413) });
  app.post("/supervisor/quiesce", limit, async (c) => {
    c.header("Cache-Control", "no-store");
    if (!options.isSupervisor(c)) return c.json({ error: { code: "unauthorized", message: "Unauthorized" } }, 401);
    let body: unknown;
    try { body = await c.req.json(); }
    catch (error: unknown) {
      if (error instanceof SyntaxError) return invalid(c);
      throw error;
    }
    const input = QuiesceRequestSchema.safeParse(body);
    if (!input.success) return invalid(c);
    try {
      return c.json(await options.quiesce.quiesce(input.data));
    } catch (error: unknown) {
      console.warn("[local-profile] quiesce failed", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: { code: "unavailable", message: "This computer could not pause its work" } }, 503);
    }
  });
  app.post("/supervisor/resume", limit, (c) => {
    c.header("Cache-Control", "no-store");
    if (!options.isSupervisor(c)) return c.json({ error: { code: "unauthorized", message: "Unauthorized" } }, 401);
    options.quiesce.resume();
    return c.json({ state: "ready" });
  });
}
