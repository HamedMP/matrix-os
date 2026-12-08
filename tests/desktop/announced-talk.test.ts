import { describe, expect, it } from "vitest";
import { announcedTalkAction } from "@desktop/renderer/src/features/voice/announced-talk";

describe("Electron announced talk shortcut", () => {
  it("ends a held push-to-talk turn on the next press", () => {
    expect(announcedTalkAction({ open: true, phase: "listening", turnMode: "push_to_talk" }, true)).toBe("release");
  });

  it("retries after a failed or ended push-to-talk session instead of releasing", () => {
    expect(announcedTalkAction({ open: true, phase: "error", turnMode: "push_to_talk" }, true)).toBe("press");
    expect(announcedTalkAction({ open: true, phase: "ended", turnMode: "push_to_talk" }, true)).toBe("press");
  });

  it("presses for hands-free and when nothing is open", () => {
    expect(announcedTalkAction({ open: true, phase: "listening", turnMode: "hands_free" }, false)).toBe("press");
    expect(announcedTalkAction({ open: false, phase: "idle", turnMode: "push_to_talk" }, true)).toBe("press");
  });
});
