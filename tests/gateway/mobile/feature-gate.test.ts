import { describe, expect, it } from "vitest";

import { createMobileFeatureGate, type PlatformFlagReader } from "../../../packages/gateway/src/mobile/feature-gate.js";

const reader = (on: readonly string[]): PlatformFlagReader & { asked: string[] } => {
  const asked: string[] = [];
  return { asked, isEnabled: async (flag) => { asked.push(flag); return on.includes(flag); } };
};

describe("mobile feature gate (PostHog through WS-2's gateway flag reader)", () => {
  it("follows the platform reader, so a PostHog rollout turns push actions on", async () => {
    const platform = reader(["ws17_push_actions"]);
    const gate = createMobileFeatureGate({}, () => platform);
    await expect(gate.isEnabled("ws17_push_actions")).resolves.toBe(true);
    await expect(gate.isEnabled("ws17_widgets")).resolves.toBe(false);
    expect(platform.asked).toEqual(["ws17_push_actions", "ws17_widgets"]);
  });

  it("reads the reader at call time, so a reader provided after startup is used", async () => {
    let platform: PlatformFlagReader | null = null;
    const gate = createMobileFeatureGate({}, () => platform);
    await expect(gate.isEnabled("ws17_push_actions")).resolves.toBe(false);
    platform = reader(["ws17_push_actions"]);
    await expect(gate.isEnabled("ws17_push_actions")).resolves.toBe(true);
  });

  it("fails closed when the reader throws", async () => {
    const gate = createMobileFeatureGate({}, () => ({ isEnabled: async () => { throw new Error("down"); } }));
    await expect(gate.isEnabled("ws17_push_actions")).resolves.toBe(false);
  });

  it("lets the host kill switch win over the platform", async () => {
    const gate = createMobileFeatureGate({ MATRIX_MOBILE_ACTIONS_ENABLED: "off" }, () => reader(["ws17_push_actions"]));
    await expect(gate.isEnabled("ws17_push_actions")).resolves.toBe(false);
  });

  it("without a reader, only MATRIX_FLAGS can turn a flag on, parents included", async () => {
    await expect(createMobileFeatureGate({ MATRIX_FLAGS: "studio_v2,studio_v2_mobile,ws17_push_actions" }).isEnabled("ws17_push_actions")).resolves.toBe(true);
    await expect(createMobileFeatureGate({ MATRIX_FLAGS: "ws17_push_actions" }).isEnabled("ws17_push_actions")).resolves.toBe(false);
    await expect(createMobileFeatureGate({}).isEnabled("studio_v2_mobile")).resolves.toBe(false);
  });
});

describe("MATRIX_FLAGS all (coordinator D19)", () => {
  it("never turns on a kill switch", async () => {
    const { createMobileFeatureGate: gate } = await import("../../../packages/gateway/src/mobile/feature-gate.js");
    await expect(gate({ MATRIX_FLAGS: "all" }).isEnabled("ws17_push_actions")).resolves.toBe(true);
  });
});
