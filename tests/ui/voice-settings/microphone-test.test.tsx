// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { DEFAULT_VOICE_PREFERENCES } from "@matrix-os/contracts/voice-preferences";
import { MicrophoneSection } from "../../../packages/ui/src/voice-settings/MicrophoneSection";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function stubMedia() {
  const track = { stop: vi.fn(), kind: "audio" };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
    getUserMedia: vi.fn(async () => stream),
    enumerateDevices: vi.fn(async () => []),
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  } });
  return { track };
}

class FakeRecorder {
  static last: FakeRecorder | null = null;
  state = "inactive"; mimeType = "audio/webm";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor() { FakeRecorder.last = this; }
  start() { this.state = "recording"; }
  stop() { this.state = "inactive"; this.ondataavailable?.({ data: new Blob(["x"]) }); this.onstop?.(); }
}

describe("Settings · Voice microphone test", () => {
  it("plays the recording through Web Audio, never a blob: URL the Electron CSP blocks", async () => {
    stubMedia();
    const start = vi.fn();
    const decode = vi.fn(async () => ({ duration: 1 }));
    vi.stubGlobal("MediaRecorder", FakeRecorder);
    vi.stubGlobal("AudioContext", class {
      destination = {};
      close = vi.fn(async () => undefined);
      createAnalyser() { return { fftSize: 32, getFloatTimeDomainData: vi.fn(), connect: vi.fn() }; }
      createMediaStreamSource() { return { connect: vi.fn() }; }
      decodeAudioData = decode;
      createBufferSource() { return { buffer: null, connect: vi.fn(), start, stop: vi.fn(), onended: null }; }
    });
    const createObjectURL = vi.fn(() => "blob:nope");
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL }));
    render(<MicrophoneSection preferences={DEFAULT_VOICE_PREFERENCES} edit={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    await waitFor(() => expect(FakeRecorder.last?.state).toBe("recording"));
    act(() => { FakeRecorder.last!.stop(); });
    await waitFor(() => expect(start).toHaveBeenCalled());
    expect(decode).toHaveBeenCalled();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("closes the playback context and says so when the recording cannot be decoded", async () => {
    stubMedia();
    const closes: Array<ReturnType<typeof vi.fn>> = [];
    vi.stubGlobal("MediaRecorder", FakeRecorder);
    vi.stubGlobal("AudioContext", class {
      destination = {};
      close = vi.fn(async () => undefined);
      constructor() { closes.push(this.close); }
      createAnalyser() { return { fftSize: 32, getFloatTimeDomainData: vi.fn(), connect: vi.fn() }; }
      createMediaStreamSource() { return { connect: vi.fn() }; }
      decodeAudioData = vi.fn(async () => { throw new Error("cannot decode"); });
      createBufferSource() { return { buffer: null, connect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null }; }
    });
    render(<MicrophoneSection preferences={DEFAULT_VOICE_PREFERENCES} edit={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    await waitFor(() => expect(FakeRecorder.last?.state).toBe("recording"));
    act(() => { FakeRecorder.last!.stop(); });
    expect(await screen.findByText("Matrix couldn't play the test back. Try again.")).toBeInTheDocument();
    // Both contexts (recording and playback) were closed.
    expect(closes).toHaveLength(2);
    for (const close of closes) expect(close).toHaveBeenCalled();
  });

  it("stops the microphone when audio setup fails after it was granted", async () => {
    const { track } = stubMedia();
    vi.stubGlobal("MediaRecorder", FakeRecorder);
    vi.stubGlobal("AudioContext", class { constructor() { throw new Error("no audio"); } });
    render(<MicrophoneSection preferences={DEFAULT_VOICE_PREFERENCES} edit={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    await waitFor(() => expect(track.stop).toHaveBeenCalled());
    expect(await screen.findByText("The microphone test couldn't start. Try again.")).toBeInTheDocument();
  });
});
