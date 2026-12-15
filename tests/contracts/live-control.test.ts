import { describe, expect, it } from "vitest";
import {
  LIVE_CONTROL_LIMITS,
  LiveControlClientFrameSchema,
  LiveControlObservationSchema,
  LiveControlServerFrameSchema,
} from "../../packages/contracts/src/live-control.js";

// Outcome: a client and the brain can only exchange the frames the spec lists,
// with bounded sizes, so neither side can smuggle authority or unbounded data.
describe("Live Control session frames", () => {
  it("accepts the frames a client sends", () => {
    expect(LiveControlClientFrameSchema.parse({ type: "start", screen: "matrix_browser" })).toHaveProperty("screen", "matrix_browser");
    expect(LiveControlClientFrameSchema.parse({ type: "text", text: "scroll down" })).toHaveProperty("text", "scroll down");
    expect(LiveControlClientFrameSchema.parse({ type: "audio", data: "AAAAAAAA" })).toHaveProperty("data", "AAAAAAAA");
    expect(LiveControlClientFrameSchema.parse({ type: "stop" })).toEqual({ type: "stop" });
    expect(LiveControlClientFrameSchema.parse({ type: "review.answer", reviewId: "rv_1", allow: false })).toHaveProperty("allow", false);
    expect(LiveControlClientFrameSchema.parse({ type: "shell.result", actionId: "sa_1", ok: true })).toHaveProperty("ok", true);
  });

  it.each([
    { type: "start", screen: "someone-elses-computer" },
    { type: "text", text: "" },
    { type: "text", text: "x".repeat(LIVE_CONTROL_LIMITS.requestTextMax + 1) },
    { type: "text", text: "hi", ownerId: "someone-else" },
    { type: "audio", data: "not base64!" },
    { type: "audio", data: "A".repeat(LIVE_CONTROL_LIMITS.audioChunkBase64Max + 4) },
    { type: "review.answer", reviewId: "rv_1", allow: "yes" },
    { type: "review.answer", reviewId: "../x", allow: true },
    { type: "command", command: { kind: "click", element: 1 } }, // a server frame is not a client frame
    { type: "evaluate", expression: "document.cookie" },
  ])("refuses client frame %j", (frame) => {
    expect(LiveControlClientFrameSchema.safeParse(frame).success).toBe(false);
  });

  it("accepts the frames the brain sends and only safe error codes", () => {
    expect(LiveControlServerFrameSchema.parse({ type: "state", phase: "acting", revision: 4 })).toHaveProperty("phase", "acting");
    expect(LiveControlServerFrameSchema.parse({
      type: "command", command: { kind: "click", element: 2 }, element: { index: 2, role: "button", name: "Add" },
    })).toHaveProperty("command.kind", "click");
    expect(LiveControlServerFrameSchema.parse({
      type: "review.request", reviewId: "rv_1", action: "send", element: { index: 0, role: "button", name: "Send" }, expiresInMs: 30_000,
    })).toHaveProperty("action", "send");
    expect(LiveControlServerFrameSchema.parse({ type: "error", code: "screen_changed" })).toHaveProperty("code", "screen_changed");
    expect(LiveControlServerFrameSchema.safeParse({ type: "error", code: "ECONNREFUSED 127.0.0.1:9222" }).success).toBe(false);
    expect(LiveControlServerFrameSchema.safeParse({ type: "error", code: "internal", message: "pg: relation missing" }).success).toBe(false);
  });

  it("bounds an observation to the element cap and never carries a secret field's value", () => {
    const element = (index: number) => ({ index, role: "button", name: `Row ${index}` });
    const full = Array.from({ length: LIVE_CONTROL_LIMITS.elementsMax }, (_, index) => element(index));
    expect(LiveControlObservationSchema.parse({ id: "ob_1", elements: full }).elements).toHaveLength(LIVE_CONTROL_LIMITS.elementsMax);
    expect(LiveControlObservationSchema.safeParse({ id: "ob_1", elements: [...full, element(LIVE_CONTROL_LIMITS.elementsMax)] }).success).toBe(false);
    expect(LiveControlObservationSchema.safeParse({
      id: "ob_1", elements: [{ index: 0, role: "textbox", name: "Password", secure: true, value: "hunter2" }],
    }).success).toBe(false);
  });
});
