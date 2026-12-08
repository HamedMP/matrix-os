// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { buildBridgeScript, sanitizeBridgeFeatures } from "../../shell/src/lib/os-bridge.js";

type Bridge = { features: Record<string, boolean> };
const run = (features: unknown) => {
  new Function(buildBridgeScript("office", undefined, undefined, null, features))();
  return (window as unknown as { MatrixOS: Bridge }).MatrixOS;
};

// Fault: a sandboxed app (WS-10 office) cannot see flags, or can flip them for itself.
describe("MatrixOS.features", () => {
  it("exposes a frozen snapshot of the known flags, off by default", () => {
    const bridge = run({ studio_v2: true, studio_v2_office: true, made_up: true, studio_v2_api: "yes" });
    expect(bridge.features.studio_v2).toBe(true);
    expect(bridge.features.studio_v2_office).toBe(true);
    expect(bridge.features.studio_v2_api).toBe(false);
    expect("made_up" in bridge.features).toBe(false);
    expect(Object.isFrozen(bridge.features)).toBe(true);
    expect(() => { "use strict"; bridge.features.studio_v2_api = true; }).toThrow();
  });

  it("never lets a flag value inject script", () => {
    const script = buildBridgeScript("office", undefined, undefined, null, { studio_v2: "</script><script>alert(1)</script>" });
    expect(script).not.toContain("alert(1)");
  });

  it("sanitizes anything that is not an object", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(Object.values(sanitizeBridgeFeatures(null)).some(Boolean)).toBe(false);
    expect(Object.values(sanitizeBridgeFeatures("all")).some(Boolean)).toBe(false);
  });
});
