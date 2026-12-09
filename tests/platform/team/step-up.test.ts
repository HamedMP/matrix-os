import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createClerkAuth } from "../../../packages/platform/src/clerk-auth.js";
import { createClerkStepUpResolver } from "../../../packages/platform/src/team/step-up.js";

/** Handover step-up (spec 2789 §9): Clerk `fva[0]` ≤ 10 minutes, for the acting user only. */
const rosa = "user_rosa00000000000000000";

async function check(payload: Record<string, unknown> | null, actorId = rosa, header = "Bearer token") {
  const clerkAuth = createClerkAuth({ verifyToken: async () => { if (!payload) throw new Error("bad token"); return payload as never; } });
  const resolve = createClerkStepUpResolver(clerkAuth);
  const app = new Hono().get("/", async (c) => c.json({ ok: await resolve(c, actorId) }));
  const response = await app.request("/", header ? { headers: { authorization: header } } : {});
  return ((await response.json()) as { ok: boolean }).ok;
}

describe("handover step-up", () => {
  it("passes a sign-in from 10 minutes ago and refuses one from 11", async () => {
    expect(await check({ sub: rosa, fva: [10, -1] })).toBe(true);
    expect(await check({ sub: rosa, fva: [11, -1] })).toBe(false);
  });

  it("refuses without the claim, for another user, with a bad token or no token", async () => {
    expect(await check({ sub: rosa })).toBe(false);
    expect(await check({ sub: rosa, fva: [-1, -1] })).toBe(false);
    expect(await check({ sub: "user_theo00000000000000000", fva: [1, -1] })).toBe(false);
    expect(await check(null)).toBe(false);
    expect(await check({ sub: rosa, fva: [1, -1] }, rosa, "")).toBe(false);
  });
});
