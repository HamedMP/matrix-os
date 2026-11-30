/**
 * Who may use the software factory (spec 2730, ENG-608): the server-side
 * `software-factory` PostHog flag per Clerk user. Without a flags key the env
 * fallback list decides (dev/self-host only); with a key, cold start, a
 * missing flag and evaluation failures all fail closed.
 */
import { describe, expect, it, vi } from "vitest";
import { createFactoryAccess } from "../../../packages/platform/src/factory/access.js";
import { PLATFORM_FEATURE_FLAGS, type ServerFeatureFlags } from "../../../packages/platform/src/feature-flags/server-flags.js";

function fakeFlags(configured: boolean, values: Record<string, boolean | undefined>): ServerFeatureFlags & { evaluate: ReturnType<typeof vi.fn> } {
  return {
    configured,
    evaluate: vi.fn(async (_flag, subject) => values[subject.distinctId]),
    onFlagChange: () => () => undefined,
    shutdown: async () => undefined,
  };
}

describe("createFactoryAccess", () => {
  // Fault: with a flags key configured, the env list still lets someone in, or a user the flag turns on is refused.
  it("follows the software-factory flag per Clerk user when flags are configured", async () => {
    const flags = fakeFlags(true, { user_on: true, user_off: false });
    const access = createFactoryAccess({ flags, fallbackOwners: new Set(["user_off"]) });
    expect(await access.allowed("user_on")).toBe(true);
    expect(await access.allowed("user_off")).toBe(false);
    expect(flags.evaluate).toHaveBeenCalledWith(PLATFORM_FEATURE_FLAGS.softwareFactory, { distinctId: "user_on" });
  });

  // Fault: before definitions load (or for a flag missing from PostHog) everyone gets the factory.
  it("fails closed when the flag value is unknown", async () => {
    const access = createFactoryAccess({ flags: fakeFlags(true, {}), fallbackOwners: new Set(["user_cold"]) });
    expect(await access.allowed("user_cold")).toBe(false);
  });

  // Fault: a dev or self-hosted platform without a flags key can never use the factory, or lets anyone in.
  it("uses the env fallback list only when no flags key is configured", async () => {
    const access = createFactoryAccess({ flags: fakeFlags(false, { user_listed: false }), fallbackOwners: new Set(["user_listed"]) });
    expect(await access.allowed("user_listed")).toBe(true);
    expect(await access.allowed("user_other")).toBe(false);
    expect(await createFactoryAccess({ flags: undefined, fallbackOwners: new Set() }).allowed("user_listed")).toBe(false);
  });

  // Fault: a malformed id (an email, a path) is sent to PostHog or matched against the fallback list.
  it("refuses ids that are not Clerk user ids without evaluating them", async () => {
    const flags = fakeFlags(true, { "a@b.c": true });
    const access = createFactoryAccess({ flags, fallbackOwners: new Set() });
    expect(await access.allowed("a@b.c")).toBe(false);
    expect(await access.allowed("")).toBe(false);
    expect(flags.evaluate).not.toHaveBeenCalled();
  });

  // Fault: a flag client error escapes as a 500 instead of a refusal.
  it("treats an evaluation failure as not allowed", async () => {
    const flags = fakeFlags(true, {});
    flags.evaluate.mockRejectedValueOnce(new Error("boom"));
    const log = vi.fn();
    expect(await createFactoryAccess({ flags, fallbackOwners: new Set(), log }).allowed("user_x")).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
  });
});
