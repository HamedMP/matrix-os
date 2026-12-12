import { expect, it, vi } from "vitest";
import { createApp } from "../../packages/platform/src/main.js";
import { insertUserMachine } from "../../packages/platform/src/db.js";
import { buildOwnedMachineVerificationToken } from "../../packages/platform/src/platform-token.js";
import { createTestPlatformDb, destroyTestPlatformDb } from "./native-platform-db-test-helper.js";
import { stubOrchestrator } from "./proxy-routing-test-utils.js";

it("returns only the runtime owner's Brain switches to the authenticated machine", async () => {
  const { db } = await createTestPlatformDb();
  const platformSecret = "fixture-platform-secret";
  const machine = {
    machineId: "4f7c2d1e-5a6b-4c3d-8e9f-0a1b2c3d4e5f", handle: "alice", runtimeSlot: "owned-0a1b2c3d",
  } as const;
  const evaluate = vi.fn(async (flag: string, _subject: { distinctId: string }) => flag === "studio_v2" ? true : undefined);
  const app = createApp({
    db, orchestrator: stubOrchestrator(), platformSecret,
    featureFlags: { configured: true, evaluate, onFlagChange: () => () => undefined, shutdown: async () => undefined },
  });
  const request = (handle: string, token: string) => app.request(`/internal/containers/${handle}/feature-flags`, {
    headers: { authorization: `Bearer ${token}` },
  });
  try {
    await insertUserMachine(db, {
      ...machine, clerkUserId: "user_alice", provisioningClass: "owned", substrate: "owned",
      status: "running", provisionedAt: "2026-11-01T00:00:00.000Z",
    });
    const bearer = buildOwnedMachineVerificationToken(machine, platformSecret, 1);
    expect((await request("bob", bearer)).status).toBe(401);
    expect(evaluate).not.toHaveBeenCalled();
    const response = await request("alice", bearer);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ flags: { studio_v2: true, studio_v2_brain: false } });
    expect(evaluate.mock.calls).toEqual([
      ["studio_v2", { distinctId: "user_alice" }],
      ["studio_v2_brain", { distinctId: "user_alice" }],
    ]);
  } finally {
    await app.shutdownPostHog();
    await destroyTestPlatformDb(db);
  }
});
