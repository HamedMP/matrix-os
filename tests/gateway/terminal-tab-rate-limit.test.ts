// E4 (spec 2772): tab creation is rate-limited, not count-capped.
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { createTerminalWorkspaceRoutes } from "../../packages/gateway/src/shell/workspace-routes.js";
import { createRateLimiter } from "../../packages/gateway/src/security/rate-limiter.js";
import { TerminalRateLimitedError, TerminalRuntimeError } from "@matrix-os/terminal-runtime";

const now = "2026-12-08T01:00:00.000Z";
const workspace = { id: `tws_${"0".repeat(32)}`, scope: "main" as const, canonicalSize: { cols: 80, rows: 24 }, status: "running" as const, revision: 1, createdAt: now, updatedAt: now, tabs: [] };
const tab = (n: number) => ({ id: `tt_${String(n).padStart(32, "0")}`, workspaceId: workspace.id, name: `t${n}`, cwd: "", status: "running" as const, revision: 0, order: n, createdAt: now, updatedAt: now });

describe("canonical tab creation rate limit", () => {
  it("herdr tab creation over the route rate limit returns 429 rate_limited with Retry-After", async () => {
    let n = 0;
    const runtime = {
      listWorkspaces: vi.fn(async () => [workspace]),
      ensureWorkspace: vi.fn(async () => workspace),
      createTab: vi.fn(async () => tab(++n)),
    };
    const app = new Hono().route("/api/terminal", createTerminalWorkspaceRoutes({
      runtime: runtime as never,
      getPrincipal: () => ({ userId: "owner", source: "jwt" }),
      terminalOwnerIds: ["owner"],
      tabCreateRateLimiter: createRateLimiter({ maxAttempts: 3, windowMs: 60_000, lockoutMs: 10_000, maxKeys: 1 }),
    }));
    const create = () => app.request(`/api/terminal/workspaces/${workspace.id}/tabs`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "x", cwd: "" }),
    });
    for (let i = 0; i < 3; i += 1) expect((await create()).status).toBe(201);
    const limited = await create();
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("10");
    expect(await limited.json()).toMatchObject({ error: { code: "rate_limited" } });
    expect(runtime.createTab).toHaveBeenCalledTimes(3);
  });

  // Detects (Greptile on #4087): agent launches share the runtime's budget, so a tab
  // request can pass the route's limiter and be refused by the runtime's. That was
  // answered 409 terminal_capacity_reached with no retry delay.
  it("the runtime's own rate limit returns 429 rate_limited with its Retry-After, not capacity", async () => {
    const failure = { current: new TerminalRateLimitedError(7_000) as Error };
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const app = new Hono().route("/api/terminal", createTerminalWorkspaceRoutes({
      runtime: { listWorkspaces: async () => [workspace], createTab: async () => { throw failure.current; } } as never,
      getPrincipal: () => ({ userId: "owner", source: "jwt" }),
      terminalOwnerIds: ["owner"],
    }));
    const create = () => app.request(`/api/terminal/workspaces/${workspace.id}/tabs`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "x", cwd: "" }),
    });
    try {
      const limited = await create();
      expect(limited.status).toBe(429);
      expect(limited.headers.get("Retry-After")).toBe("7");
      expect(await limited.json()).toMatchObject({ error: { code: "rate_limited" } });

      failure.current = new TerminalRuntimeError("capacity");
      const full = await create();
      expect(full.status).toBe(409);
      expect(full.headers.get("Retry-After")).toBeNull();
      expect(await full.json()).toEqual({ error: "terminal_capacity_reached" });
    } finally {
      errors.mockRestore();
    }
  });
});
