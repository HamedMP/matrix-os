import { describe, expect, it } from "vitest";
import { resolveLiveControlModelConnection } from "../../../packages/gateway/src/live-control/model-connection.js";

const relay = { proxy: { platformUrl: "https://platform.internal", token: "machine-token", handle: "owner" } };

describe("resolveLiveControlModelConnection", () => {
  it("keeps the gateway's own connection when no Live Control key is set", () => {
    expect(resolveLiveControlModelConnection({}, relay)).toBe(relay);
    expect(resolveLiveControlModelConnection({ LIVE_CONTROL_GEMINI_API_KEY: "" }, relay)).toBe(relay);
  });

  it("uses the computer's own key instead of the relay when one is set", () => {
    // A preview or owned machine is refused by the platform relay; without this
    // the session would end the moment it starts.
    expect(resolveLiveControlModelConnection({ LIVE_CONTROL_GEMINI_API_KEY: "  key-123  " }, relay)).toBe("key-123");
  });

  it("ignores a value that cannot be a key rather than sending it out", () => {
    expect(resolveLiveControlModelConnection({ LIVE_CONTROL_GEMINI_API_KEY: "two words" }, relay)).toBe(relay);
    expect(resolveLiveControlModelConnection({ LIVE_CONTROL_GEMINI_API_KEY: "k".repeat(513) }, relay)).toBe(relay);
    expect(resolveLiveControlModelConnection({ LIVE_CONTROL_GEMINI_API_KEY: "line\nbreak" }, "")).toBe("");
  });
});
