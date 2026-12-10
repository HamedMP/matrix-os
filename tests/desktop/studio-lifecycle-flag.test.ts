import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Greptile on #4097 (fail closed). User outcome: after one account with the
// Studio v2 lifecycle switch on signs out, the next account never sees the
// shared Settings frame before (or without) its own flag. Fault caught: the
// previous account's cached rollout value surviving a PostHog client change.
const posthogClient = vi.hoisted(() => ({
  onFeatureFlags: vi.fn((_callback: unknown) => vi.fn()),
  isFeatureEnabled: vi.fn((_key: string) => true as boolean | undefined),
}));
vi.mock("posthog-js/dist/module.no-external", () => ({ default: posthogClient }));

describe("Electron lifecycle switch across accounts", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("VITE_POSTHOG_PROJECT_TOKEN", "phc_desktop_test");
    vi.stubEnv("VITE_MATRIX_FLAGS", "all");
    posthogClient.onFeatureFlags.mockClear();
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("drops the previous account's value when the client is cleared or replaced", async () => {
    const flags = await import("@desktop/renderer/src/features/support/desktop-feature-flags");
    const gate = await import("@desktop/renderer/src/features/settings/studio-lifecycle-flag");
    flags.markDesktopFeatureFlagsReady();
    expect(gate.studioLifecycleEnabledNow()).toBe(false);
    const callback = posthogClient.onFeatureFlags.mock.calls.at(-1)![0] as (flags: string[], variants: object, context?: object) => void;
    callback([], {}, { errorsLoading: false });
    expect(gate.studioLifecycleEnabledNow()).toBe(true);

    flags.markDesktopFeatureFlagsReady(null);
    expect(gate.studioLifecycleEnabledNow()).toBe(false);

    const nextAccount = { onFeatureFlags: vi.fn(() => vi.fn()), isFeatureEnabled: vi.fn(() => undefined) };
    flags.markDesktopFeatureFlagsReady(nextAccount);
    expect(gate.studioLifecycleEnabledNow()).toBe(false);
  });
});
