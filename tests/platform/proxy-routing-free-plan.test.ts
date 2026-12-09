import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import { createApp } from "../../packages/platform/src/main.js";
import { createClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import { createTestPlatformDb } from "./native-platform-db-test-helper.js";
import { cleanupProxyRoutingTest, stubOrchestrator } from "./proxy-routing-test-utils.js";

describe("platform fallback sign-up page on the Free plan", () => {
  let db: PlatformDB;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await cleanupProxyRoutingTest(db);
  });

  it("renders the effective Free setup sleep threshold after the rollout flag closes", async () => {
    let enabled = true;
    const evaluate = vi.fn(async () => enabled);
    const provisioner = {} as NonNullable<NonNullable<Parameters<typeof createApp>[0]["freeTier"]>["provisioner"]>;
    const env = {
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_matrix",
      MATRIX_FLAGS: "studio_v2,studio_v2_lifecycle",
      MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES: "360",
    };
    vi.stubEnv("MATRIX_FLAGS", env.MATRIX_FLAGS);
    vi.stubEnv("MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES", env.MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES);
    const app = createApp({
      db, env,
      orchestrator: stubOrchestrator(),
      clerkAuth: createClerkAuth({ verifyToken: vi.fn().mockResolvedValue(null) }),
      platformSecret: "platform-secret-123",
      freeTier: { config: { maxRuntimes: 10, inviteRequired: false }, provisioner },
      flags: { configured: true, evaluate, onFlagChange: () => () => undefined, shutdown: async () => undefined },
    });
    try {
      const page = async () => (await app.request("/sign-up", { headers: { host: "app.matrix-os.com" } })).text();
      expect(await page()).toContain('"sleep":"Your free computer sleeps after 6 hours without use');
      enabled = false;
      const rolledBack = await page();
      expect(rolledBack).toContain('"sleep":"Your free computer sleeps after 60 minutes without use');
      expect(rolledBack).not.toContain("sleeps after 6 hours");
      expect(evaluate).toHaveBeenLastCalledWith("studio-v2-lifecycle", { distinctId: "platform:studio-v2-lifecycle" });
    } finally {
      await app.shutdownStore?.();
    }
  });

  it("describes the Free plan on the fallback sign-up page only when a free provisioner is configured (ENG-520)", async () => {
    vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "pk_test_matrix");
    const page = async (freeTier?: NonNullable<Parameters<typeof createApp>[0]["freeTier"]>) => {
      const app = createApp({
        db,
        orchestrator: stubOrchestrator(),
        clerkAuth: createClerkAuth({ verifyToken: vi.fn().mockResolvedValue(null) }),
        platformSecret: "platform-secret-123",
        ...(freeTier ? { freeTier } : {}),
      });
      try {
        const response = await app.request("/sign-up", { headers: { host: "app.matrix-os.com" } });
        return await response.text();
      } finally {
        await app.shutdownStore?.();
      }
    };

    const freeProvisioner = {} as NonNullable<NonNullable<Parameters<typeof createApp>[0]["freeTier"]>["provisioner"]>;
    const open = await page({ config: { maxRuntimes: 10, inviteRequired: false }, provisioner: freeProvisioner });
    expect(open).toContain("var freePlanAvailable = true;");
    expect(open).toContain("Start on the Free plan.");
    // Invite-only: invited owners still get free setup, but the public hero must not promise Free to everyone.
    const inviteOnly = await page({ config: { maxRuntimes: 10, inviteRequired: true }, provisioner: freeProvisioner });
    expect(inviteOnly).toContain("var freePlanAvailable = true;");
    expect(inviteOnly).not.toContain("Start on the Free plan.");
    expect(inviteOnly).toContain("Choose your cloud computer to see available trial offers and billing details.");
    const closed = await page();
    expect(closed).toContain("var freePlanAvailable = false;");
    expect(closed).not.toContain("Start on the Free plan.");
  });
});
