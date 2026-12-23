// Spec 2797 → Integration wiring → Flag. Faults caught: a runtime reading
// another owner's flag, a missing or wrong machine token getting an answer, and
// a flag service failure turning the blackboard on.
import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { createInternalFlagRoutes } from "../../packages/platform/src/internal-flag-routes.js";

function app(options: Partial<Parameters<typeof createInternalFlagRoutes>[0]> = {}) {
  const root = new Hono();
  root.route("/internal/containers/:handle/flags", createInternalFlagRoutes({
    authenticate: async (handle, bearer) => (handle === "alice" && bearer === "good" ? { clerkUserId: "user_alice" } : null),
    resolve: async () => true,
    ...options,
  }));
  return root;
}

const get = (root: Hono, path: string, token?: string) =>
  root.request(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });

describe("internal flag routes", () => {
  it("answers the machine owner's blackboard flag", async () => {
    const resolve = vi.fn(async () => true);
    const response = await get(app({ resolve }), "/internal/containers/alice/flags/blackboard-shell", "good");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ enabled: true });
    expect(resolve).toHaveBeenCalledWith("user_alice");
  });

  it("refuses a missing or wrong machine token", async () => {
    expect((await get(app(), "/internal/containers/alice/flags/blackboard-shell")).status).toBe(401);
    expect((await get(app(), "/internal/containers/alice/flags/blackboard-shell", "bad")).status).toBe(401);
    expect((await get(app(), "/internal/containers/bob/flags/blackboard-shell", "good")).status).toBe(401);
  });

  it("refuses an invalid handle and unknown flags", async () => {
    expect((await get(app(), "/internal/containers/Al!ce/flags/blackboard-shell", "good")).status).toBe(400);
    expect((await get(app(), "/internal/containers/alice/flags/free-tier-enabled", "good")).status).toBe(404);
  });

  it("answers off, generically, when the flag service fails", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await get(app({ resolve: async () => { throw new Error("posthog 500 at eu.i.posthog.com"); } }), "/internal/containers/alice/flags/blackboard-shell", "good");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ enabled: false });
    errors.mockRestore();
  });
});
