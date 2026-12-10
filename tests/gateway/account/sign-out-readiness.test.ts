import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import {
  createSignOutReadinessRoutes,
  homeMirrorReadinessSource,
  type SignOutReadinessSource,
} from "../../../packages/gateway/src/account/sign-out-readiness.js";

// Spec 2792 LC-21 (C3). User outcome: before signing out, the owner sees what
// is still on its way. Faults caught: another user reading it, a slow or
// failing source counted as "checked", more than 50 items, invalid item text
// passed through, and the route answering with the lifecycle flag off.
const NOW = new Date("2026-12-08T03:00:00.000Z");
function app(sources: SignOutReadinessSource[], env: NodeJS.ProcessEnv = { MATRIX_FLAGS: "all" }) {
  const root = new Hono();
  root.route("/", createSignOutReadinessRoutes({
    runtimeOwnerId: "user_owner", getOwnerId: (c) => c.req.header("x-owner") ?? null, sources, env, now: () => NOW,
  }));
  return (owner = "user_owner") => root.request("/api/account/sign-out-readiness", { headers: { "x-owner": owner } });
}

describe("GET /api/account/sign-out-readiness", () => {
  it("lists pending items from every source that answered", async () => {
    const get = app([homeMirrorReadinessSource(() => ({ state: "starting" })), { id: "uploads", read: async () => [] }]);
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      items: [{ kind: "files", label: "Your files are still syncing" }],
      checked: ["home_mirror", "uploads"],
      observedAt: NOW.toISOString(),
    });
  });

  it("leaves a failing source out of checked instead of calling it clean", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const get = app([{ id: "broken", read: async () => { throw new Error("boom"); } }, homeMirrorReadinessSource(() => ({ state: "ready" }))]);
    expect(await (await get()).json()).toMatchObject({ items: [], checked: ["home_mirror"] });
    vi.restoreAllMocks();
  });

  it("caps items at 50 and refuses invalid item text", async () => {
    const many: SignOutReadinessSource = { id: "many", read: async () => Array.from({ length: 80 }, () => ({ kind: "files" as const, label: "x" })) };
    expect((await (await app([many])()).json()).items).toHaveLength(50);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const bad: SignOutReadinessSource = { id: "bad", read: async () => [{ kind: "files", label: "y".repeat(200) }] };
    expect((await app([bad])()).status).toBe(503);
    vi.restoreAllMocks();
  });

  it("is owner only and gated", async () => {
    expect((await app([])("user_other")).status).toBe(403);
    expect((await app([], {})()).status).toBe(503);
  });
});
