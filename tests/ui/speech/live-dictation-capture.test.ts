import { describe, expect, it, vi } from "vitest";
import type { DictationCompletion, DictationHandle } from "@matrix-os/client";
import { openLiveDictationCapture } from "@matrix-os/ui/speech/live-dictation-capture";
import type { MicCapture, startMicCapture } from "../../../packages/ui/src/voice/audio-io.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
}

function fixture() {
  const mic = deferred<MicCapture>();
  const session = deferred<DictationHandle>();
  const result = deferred<DictationCompletion>();
  const capture = vi.fn<typeof startMicCapture>(() => mic.promise);
  const stop = vi.fn(async () => {});
  const sendAudio = vi.fn();
  const finish = vi.fn(() => result.promise);
  const handle = { sendAudio, finish, cancel: vi.fn(), completed: result.promise };
  const client = { open: vi.fn(() => session.promise) };
  const abort = new AbortController();
  const opening = openLiveDictationCapture({ client, capture, request: { chatId: "chat-1" }, signal: abort.signal });
  return { mic, session, result, capture, stop, sendAudio, finish, handle, client, abort, opening };
}

describe("live dictation microphone capture", () => {
  it("plays pre-ready audio once, then forwards new samples in order", async () => {
    const f = fixture();
    f.mic.resolve({ stop: f.stop, isLive: () => true });
    const { onChunk } = f.capture.mock.calls[0][0];
    onChunk(new Uint8Array([0, 0]));
    onChunk(new Uint8Array([1, 0]));
    expect(f.sendAudio).not.toHaveBeenCalled();
    f.session.resolve(f.handle);
    const recording = await f.opening;
    onChunk(new Uint8Array([2, 0]));
    expect(f.sendAudio.mock.calls).toEqual([["AAA="], ["AQA="], ["AgA="]]);
    recording.cancel();
    expect(f.stop).toHaveBeenCalledOnce();
  });

  it("stops the mic immediately on Finish and waits for the server final", async () => {
    const f = fixture();
    f.session.resolve(f.handle);
    f.mic.resolve({ stop: f.stop, isLive: () => true });
    const recording = await f.opening;
    const completion = recording.finish();
    expect(recording.finish()).toBe(completion);
    expect(f.stop).toHaveBeenCalledOnce();
    expect(f.finish).toHaveBeenCalledOnce();
    f.capture.mock.calls[0][0].onChunk(new Uint8Array([3, 0]));
    expect(f.sendAudio).not.toHaveBeenCalled();
    f.result.resolve({ kind: "finished", text: "Run the test" });
    await expect(completion).resolves.toEqual({ kind: "finished", text: "Run the test" });
  });

  it("closes a microphone granted after the owner has changed drafts", async () => {
    const f = fixture();
    f.abort.abort();
    await expect(f.opening).rejects.toMatchObject({ name: "AbortError" });
    f.mic.resolve({ stop: f.stop, isLive: () => true });
    f.session.resolve(f.handle);
    await vi.waitFor(() => expect(f.stop).toHaveBeenCalledOnce());
    expect(f.handle.cancel).toHaveBeenCalledOnce();
    expect(f.sendAudio).not.toHaveBeenCalled();
  });

  it("releases recording hardware when the server closes before Finish", async () => {
    const f = fixture();
    f.session.resolve(f.handle);
    f.mic.resolve({ stop: f.stop, isLive: () => true });
    const recording = await f.opening;
    f.result.resolve({ kind: "cancelled" });
    await expect(recording.completed).resolves.toEqual({ kind: "cancelled" });
    expect(f.stop).toHaveBeenCalledOnce();
  });

  it("fails setup if the browser granted a microphone that has already stopped", async () => {
    const f = fixture();
    f.session.resolve(f.handle);
    f.mic.resolve({ stop: f.stop, isLive: () => false });
    await expect(f.opening).rejects.toMatchObject({ name: "NotReadableError" });
    expect(f.stop).toHaveBeenCalledOnce();
  });

  it("discards a final result delivered after the initiating draft has been cancelled", async () => {
    const f = fixture();
    f.session.resolve(f.handle);
    f.mic.resolve({ stop: f.stop, isLive: () => true });
    const recording = await f.opening;
    const completion = recording.finish();
    f.abort.abort();
    f.result.resolve({ kind: "finished", text: "Text for the abandoned draft" });
    await expect(completion).resolves.toEqual({ kind: "cancelled" });
    expect(f.stop).toHaveBeenCalledOnce();
  });
});
