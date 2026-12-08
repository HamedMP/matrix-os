import {
  STUDIO_V2_FLAG,
  STUDIO_V2_MOBILE_FLAG,
  parseDevFlagOverrides,
  resetStudioV2MobileForTests,
  resolveStudioV2Mobile,
  type FeatureFlagSource,
} from "../../lib/ws17-flags";

function source(flags: Record<string, boolean | undefined>, reloadMs = 0): FeatureFlagSource & { reloads: number } {
  const s = {
    reloads: 0,
    async reloadFeatureFlagsAsync() {
      s.reloads += 1;
      if (reloadMs > 0) await new Promise((resolve) => setTimeout(resolve, reloadMs));
      return undefined;
    },
    isFeatureEnabled(key: string) {
      return flags[key];
    },
  };
  return s;
}

describe("studio_v2_mobile flag resolution", () => {
  beforeEach(() => resetStudioV2MobileForTests());
  afterEach(() => jest.useRealTimers());

  it("is on only when both studio_v2 and studio_v2_mobile are on", async () => {
    await expect(resolveStudioV2Mobile({ source: source({ [STUDIO_V2_FLAG]: true, [STUDIO_V2_MOBILE_FLAG]: true }), overrides: new Set() })).resolves.toBe(true);
    resetStudioV2MobileForTests();
    await expect(resolveStudioV2Mobile({ source: source({ [STUDIO_V2_FLAG]: true }), overrides: new Set() })).resolves.toBe(false);
    resetStudioV2MobileForTests();
    await expect(resolveStudioV2Mobile({ source: source({ [STUDIO_V2_MOBILE_FLAG]: true }), overrides: new Set() })).resolves.toBe(false);
  });

  it("fails closed to the old tabs when there is no analytics client", async () => {
    await expect(resolveStudioV2Mobile({ source: null, overrides: new Set() })).resolves.toBe(false);
  });

  it("falls back to the old tabs when flags take longer than 4 s", async () => {
    jest.useFakeTimers();
    const slow = source({ [STUDIO_V2_FLAG]: true, [STUDIO_V2_MOBILE_FLAG]: true }, 10_000);
    const pending = resolveStudioV2Mobile({ source: slow, overrides: new Set() });
    await jest.advanceTimersByTimeAsync(4_000);
    await expect(pending).resolves.toBe(false);
  });

  it("falls back to the old tabs when the reload throws", async () => {
    const broken: FeatureFlagSource = {
      reloadFeatureFlagsAsync: () => Promise.reject(new Error("network")),
      isFeatureEnabled: () => true,
    };
    await expect(resolveStudioV2Mobile({ source: broken, overrides: new Set() })).resolves.toBe(false);
  });

  it("resolves once per launch", async () => {
    const s = source({ [STUDIO_V2_FLAG]: true, [STUDIO_V2_MOBILE_FLAG]: true });
    await resolveStudioV2Mobile({ source: s, overrides: new Set() });
    await resolveStudioV2Mobile({ source: s, overrides: new Set() });
    expect(s.reloads).toBe(1);
  });

  it("lets a dev build turn both flags on without PostHog", async () => {
    const overrides = parseDevFlagOverrides("studio_v2, studio_v2_mobile", true);
    await expect(resolveStudioV2Mobile({ source: null, overrides })).resolves.toBe(true);
  });

  it("ignores dev overrides outside a dev build and drops unknown names", () => {
    expect([...parseDevFlagOverrides("studio_v2,studio_v2_mobile", false)]).toEqual([]);
    expect([...parseDevFlagOverrides("studio_v2,evil,ws17_widgets", true)]).toEqual(["studio_v2", "ws17_widgets"]);
  });
});
