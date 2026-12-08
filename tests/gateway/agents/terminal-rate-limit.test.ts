import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { TerminalRuntimeError } from "@matrix-os/terminal-runtime";
import { agentsErrorResponse } from "../../../packages/gateway/src/agents/errors.js";
import { terminalAgentsError } from "../../../packages/gateway/src/agents/terminal-errors.js";

// WS-1 L3 (#4087) adds TerminalRateLimitedError to @matrix-os/terminal-runtime; until it lands on this
// branch, this mirrors its shape exactly (a "capacity" TerminalRuntimeError with its own name and delay).
class TerminalRateLimitedError extends TerminalRuntimeError {
  readonly retryAfterSeconds: number;
  constructor(retryAfterMs: number) {
    const seconds = Math.min(3_600, Math.max(1, Math.ceil(retryAfterMs / 1_000)));
    super("capacity", `Terminal creation rate limited; retry in ${seconds}s`);
    this.name = "TerminalRateLimitedError";
    this.retryAfterSeconds = seconds;
  }
}

async function respond(error: unknown) {
  const app = new Hono();
  app.get("/", (c) => agentsErrorResponse(c, terminalAgentsError(error), "spawn"));
  return app.request("/");
}

// Fault detected (WS-1 request, Greptile #4087): a spawn or node send refused by the runtime's tab
// rate limit answered as a generic 503, so agents reported the computer as down instead of waiting.
describe("agents routes: terminal tab rate limit", () => {
  it("answers the tab rate limit as 429 rate_limited with Retry-After", async () => {
    const response = await respond(new TerminalRateLimitedError(7_000));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("7");
    expect(await response.json()).toEqual({ error: "rate_limited", retryAfterSeconds: 7 });
  });

  it("keeps a full computer and other runtime failures as they were", async () => {
    const full = await respond(new TerminalRuntimeError("capacity", "full"));
    expect(full.status).toBe(503);
    expect(full.headers.get("retry-after")).toBeNull();
    expect((await respond(new TerminalRuntimeError("not_found", "gone"))).status).toBe(404);
  });

  it("ignores a forged or out-of-range delay", async () => {
    const forged = Object.assign(new TerminalRuntimeError("capacity", "x"), { name: "TerminalRateLimitedError", retryAfterSeconds: 99_999 });
    const response = await respond(forged);
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBeNull();
  });
});
