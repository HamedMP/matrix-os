// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { startMicCapture } from "../../../packages/ui/src/voice/audio-io";

function fakeStream() {
  const track = { readyState: "live", stop: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() };
  return { track, stream: { getAudioTracks: () => [track], getTracks: () => [track] } };
}

function installMedia(getUserMedia: (constraints: MediaStreamConstraints) => Promise<unknown>) {
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn(getUserMedia) } });
  return navigator.mediaDevices.getUserMedia as unknown as ReturnType<typeof vi.fn>;
}

const handlers = { onChunk: vi.fn(), onLevel: vi.fn(), onEnded: vi.fn() };

afterEach(() => { vi.unstubAllGlobals(); });

describe("startMicCapture", () => {
  it("stops the acquired microphone when audio setup fails", async () => {
    const { track, stream } = fakeStream();
    installMedia(async () => stream);
    const close = vi.fn(async () => undefined);
    vi.stubGlobal("AudioContext", class {
      sampleRate = 48_000;
      close = close;
      createMediaStreamSource() { throw new Error("graph failed"); }
    });
    await expect(startMicCapture(handlers)).rejects.toThrow("graph failed");
    expect(track.stop).toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  it("falls back to the system microphone when the saved device no longer exists", async () => {
    const { stream } = fakeStream();
    const getUserMedia = installMedia(async (constraints) => {
      const audio = constraints.audio as MediaTrackConstraints;
      if (audio.deviceId) throw Object.assign(new Error("no such device"), { name: "OverconstrainedError" });
      return stream;
    });
    vi.stubGlobal("AudioContext", class {
      sampleRate = 48_000;
      close = vi.fn(async () => undefined);
      createMediaStreamSource() { throw new Error("stop here"); }
    });
    await expect(startMicCapture({ ...handlers, deviceId: "usb-from-another-browser" })).rejects.toThrow("stop here");
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect((getUserMedia.mock.calls[1]![0] as MediaStreamConstraints & { audio: MediaTrackConstraints }).audio.deviceId).toBeUndefined();
  });

  it("does not retry a denied permission", async () => {
    const getUserMedia = installMedia(async () => { throw Object.assign(new Error("denied"), { name: "NotAllowedError" }); });
    await expect(startMicCapture({ ...handlers, deviceId: "usb" })).rejects.toThrow("denied");
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });
});
