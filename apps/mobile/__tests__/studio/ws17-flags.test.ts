import {
  STUDIO_V2_FLAG,
  STUDIO_V2_MOBILE_FLAG,
  onWs17FlagIdentityChange,
  parseMatrixFlags,
  setWs17FlagIdentity,
  resolveWs17SubFlag,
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
    await expect(resolveStudioV2Mobile({ source: source({ [STUDIO_V2_FLAG]: true, [STUDIO_V2_MOBILE_FLAG]: true }), overrides: {} })).resolves.toBe(true);
    resetStudioV2MobileForTests();
    await expect(resolveStudioV2Mobile({ source: source({ [STUDIO_V2_FLAG]: true }), overrides: {} })).resolves.toBe(false);
    resetStudioV2MobileForTests();
    await expect(resolveStudioV2Mobile({ source: source({ [STUDIO_V2_MOBILE_FLAG]: true }), overrides: {} })).resolves.toBe(false);
  });

  it("fails closed to the old tabs when there is no analytics client", async () => {
    await expect(resolveStudioV2Mobile({ source: null, overrides: {} })).resolves.toBe(false);
  });

  it("falls back to the old tabs when flags take longer than 4 s", async () => {
    jest.useFakeTimers();
    const slow = source({ [STUDIO_V2_FLAG]: true, [STUDIO_V2_MOBILE_FLAG]: true }, 10_000);
    const pending = resolveStudioV2Mobile({ source: slow, overrides: {} });
    await jest.advanceTimersByTimeAsync(4_000);
    await expect(pending).resolves.toBe(false);
  });

  it("falls back to the old tabs when the reload throws", async () => {
    const broken: FeatureFlagSource = {
      reloadFeatureFlagsAsync: () => Promise.reject(new Error("network")),
      isFeatureEnabled: () => true,
    };
    await expect(resolveStudioV2Mobile({ source: broken, overrides: {} })).resolves.toBe(false);
  });

  it("resolves once per launch", async () => {
    const s = source({ [STUDIO_V2_FLAG]: true, [STUDIO_V2_MOBILE_FLAG]: true });
    await resolveStudioV2Mobile({ source: s, overrides: {} });
    await resolveStudioV2Mobile({ source: s, overrides: {} });
    expect(s.reloads).toBe(1);
  });

  it("lets a dev build turn both flags on without PostHog", async () => {
    const overrides = parseMatrixFlags("studio_v2, studio_v2_mobile", true);
    await expect(resolveStudioV2Mobile({ source: null, overrides })).resolves.toBe(true);
  });

  it("reads MATRIX_FLAGS syntax: all, -name, unknown names dropped, release builds ignore it", () => {
    expect(parseMatrixFlags("studio_v2,studio_v2_mobile", false)).toEqual({});
    expect(parseMatrixFlags("studio_v2,evil,ws17_widgets", true)).toEqual({ studio_v2: true, ws17_widgets: true });
    expect(parseMatrixFlags("all,-ws17_watch", true)).toMatchObject({ studio_v2: true, studio_v2_mobile: true, ws17_watch: false });
  });

  it("turns a sub-flag on only when its parents are on", async () => {
    await expect(resolveWs17SubFlag("ws17_widgets", { source: null, overrides: { studio_v2_mobile: true, ws17_widgets: true } })).resolves.toBe(false);
    resetStudioV2MobileForTests();
    await expect(resolveWs17SubFlag("ws17_widgets", { source: null, overrides: parseMatrixFlags("all", true) })).resolves.toBe(true);
    resetStudioV2MobileForTests();
    await expect(resolveStudioV2Mobile({ source: null, overrides: parseMatrixFlags("all,-studio_v2", true) })).resolves.toBe(false);
  });

  it("lets a dev override force a PostHog flag off", async () => {
    const remote = source({ [STUDIO_V2_FLAG]: true, [STUDIO_V2_MOBILE_FLAG]: true });
    await expect(resolveStudioV2Mobile({ source: remote, overrides: parseMatrixFlags("-studio_v2_mobile", true) })).resolves.toBe(false);
  });
});

describe("flags follow the signed-in account (Codex run 4 P1-1)", () => {
  afterEach(() => {
    resetStudioV2MobileForTests();
    jest.useRealTimers();
  });

  it("waits for the account before reading flags, and reads again for the next account", async () => {
    resetStudioV2MobileForTests({ identity: null });
    const assigned: Record<string, boolean> = { [STUDIO_V2_FLAG]: true, [STUDIO_V2_MOBILE_FLAG]: true };
    const remote = source(assigned);
    const first = resolveStudioV2Mobile({ source: remote, overrides: {} });
    await Promise.resolve();
    // Clerk has not said who this is yet: an anonymous assignment would stick for the session.
    expect(remote.reloads).toBe(0);
    setWs17FlagIdentity("user_a");
    await expect(first).resolves.toBe(true);
    await expect(resolveStudioV2Mobile({ source: remote, overrides: {} })).resolves.toBe(true);
    expect(remote.reloads).toBe(1);
    // Signing in as someone else forgets user_a's assignment.
    assigned[STUDIO_V2_MOBILE_FLAG] = false;
    setWs17FlagIdentity("user_b");
    await expect(resolveStudioV2Mobile({ source: remote, overrides: {} })).resolves.toBe(false);
    expect(remote.reloads).toBe(2);
  });

  it("tells subscribers when the account changes, so screens read their flags again", () => {
    resetStudioV2MobileForTests({ identity: null });
    const changed = jest.fn();
    const stop = onWs17FlagIdentityChange(changed);
    setWs17FlagIdentity("user_a");
    setWs17FlagIdentity("user_a");
    setWs17FlagIdentity("anonymous");
    stop();
    setWs17FlagIdentity("user_c");
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("fails closed when the account never arrives", async () => {
    jest.useFakeTimers();
    resetStudioV2MobileForTests({ identity: null });
    const remote = source({ [STUDIO_V2_FLAG]: true, [STUDIO_V2_MOBILE_FLAG]: true });
    const pending = resolveStudioV2Mobile({ source: remote, overrides: {} });
    await jest.advanceTimersByTimeAsync(4_000);
    await expect(pending).resolves.toBe(false);
    expect(remote.reloads).toBe(0);
  });
});
