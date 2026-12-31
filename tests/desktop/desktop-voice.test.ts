// Electron Desktop voice: product analytics and the announced talk shortcut.
import { describe, expect, it, vi } from "vitest";
import { DesktopAnalyticsDetailSchema, desktopVoiceEvent, voiceAnalyticsProperties } from "@desktop/shared/desktop-analytics";
import { announcedTalkAction } from "@desktop/renderer/src/features/voice/announced-talk";
import { createDesktopVoiceTransport } from "@desktop/renderer/src/features/voice/desktop-voice-transport";

describe("Electron voice analytics (spec 2791)", () => {
  it("accepts the four voice events with enums, booleans and bounded numbers", () => {
    for (const detail of [
      { name: "voice_session_started", surface: "electron_desktop", mode: "push_to_talk", interview: false },
      { name: "voice_session_ended", reason: "user", duration_bucket: "under_2m" },
      { name: "voice_barge_in", stop_latency_ms: 140 },
      { name: "voice_error", code: "offline" },
    ]) expect(DesktopAnalyticsDetailSchema.safeParse(detail).success).toBe(true);
  });

  it("refuses ids, transcripts and out-of-range values", () => {
    expect(DesktopAnalyticsDetailSchema.safeParse({ name: "voice_session_started", surface: "electron_desktop", mode: "hands_free", interview: false, sessionId: "vs_1" }).success).toBe(false);
    expect(DesktopAnalyticsDetailSchema.safeParse({ name: "voice_error", code: "Gemini said: quota" }).success).toBe(false);
    expect(DesktopAnalyticsDetailSchema.safeParse({ name: "voice_barge_in", stop_latency_ms: 99_999 }).success).toBe(false);
  });

  it("maps a controller track call to a detail and back to PostHog properties", () => {
    const detail = desktopVoiceEvent("voice_session_ended", { reason: "idle", duration_bucket: "under_30s" });
    expect(detail).toEqual({ name: "voice_session_ended", reason: "idle", duration_bucket: "under_30s" });
    expect(voiceAnalyticsProperties(detail!)).toEqual({ reason: "idle", duration_bucket: "under_30s" });
    expect(desktopVoiceEvent("voice_session_ended", { reason: "idle", transcript: "hi" })).toBeNull();
    expect(desktopVoiceEvent("chat_sent", {})).toBeNull();
  });
});

describe("Electron voice transport", () => {
  it("passes the controller's abort signal to the ticket and capability requests", async () => {
    const post = vi.fn(async () => { throw new Error("aborted"); });
    const get = vi.fn(async () => { throw new Error("aborted"); });
    const transport = createDesktopVoiceTransport({ api: { post, get } as never, platformHost: "https://app.example", runtimeSlot: "primary" });
    const signal = new AbortController().signal;
    await expect(transport.createSession({ mode: "talk", turnMode: "hands_free", surface: "electron_desktop" }, signal)).rejects.toThrow();
    await expect(transport.capabilities(signal)).rejects.toThrow();
    expect(post).toHaveBeenCalledWith("/api/voice/sessions", expect.anything(), expect.objectContaining({ signal }));
    expect(get).toHaveBeenCalledWith("/api/voice/capabilities", expect.objectContaining({ signal }));
  });
});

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

  it("sends a held push-to-talk turn when main reports the key's release", () => {
    expect(announcedTalkAction({ open: true, phase: "listening", turnMode: "push_to_talk" }, true, "up")).toBe("release");
  });

  it("ignores a release with no hold in progress", () => {
    expect(announcedTalkAction({ open: true, phase: "listening", turnMode: "push_to_talk" }, false, "up")).toBe("ignore");
    expect(announcedTalkAction({ open: false, phase: "idle", turnMode: "hands_free" }, false, "up")).toBe("ignore");
  });
});
