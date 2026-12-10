import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DictationCompletion } from "@matrix-os/client";
import { ChatDictationPill, createLiveChatDictationSource } from "../../../packages/ui/src/speech/chat-dictation.js";
import type { LiveDictationRecording } from "../../../packages/ui/src/speech/live-dictation-capture.js";

type OpenRecording = Parameters<typeof createLiveChatDictationSource>[0];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
}

function fixture() {
  const ready = deferred<LiveDictationRecording>();
  const final = deferred<DictationCompletion>();
  const recording = { completed: final.promise, cancel: vi.fn(), finish: vi.fn(() => final.promise) };
  const open = vi.fn<OpenRecording>(() => ready.promise);
  return { source: createLiveChatDictationSource(open, "Release Ctrl+Alt+E to stop"), open, ready, final, recording };
}

describe("live chat dictation source", () => {
  it("shows starting, replaces provisional words, and returns a single final transcript on release", async () => {
    const f = fixture();
    f.source.start();
    expect(renderToStaticMarkup(<ChatDictationPill view={f.source.view()} onCancel={f.source.cancel} />)).toContain("Starting dictation");
    f.ready.resolve(f.recording);
    await vi.waitFor(() => expect(f.source.view().state).toBe("listening"));
    const { onTranscript, onLevel } = f.open.mock.calls[0][0];
    const segment = { epoch: 1, segmentId: "one" };
    onTranscript?.({ ...segment, seq: 1, type: "transcript.provisional", text: "Run" });
    onTranscript?.({ ...segment, seq: 2, type: "transcript.provisional", text: "Run the" });
    onLevel?.(0.5);
    expect(f.source.view()).toMatchObject({ state: "listening", confirmed: "", partial: "Run the", level: 0.5, releaseHint: "Release Ctrl+Alt+E to stop" });
    onTranscript?.({ ...segment, seq: 3, type: "transcript.final", text: "Run the test" });
    expect(f.source.view()).toMatchObject({ confirmed: "Run the test", partial: "" });
    const final = f.source.release();
    expect(f.source.view().state).toBe("finishing");
    await expect(f.source.release()).resolves.toBeNull();
    f.final.resolve({ kind: "finished", text: "Run the test" });
    await expect(final).resolves.toBe("Run the test");
    expect(f.source.view().state).toBe("idle");
  });

  it("keeps the draft after cancellation during Finish, even if a final arrives", async () => {
    const f = fixture();
    f.source.start();
    f.ready.resolve(f.recording);
    await vi.waitFor(() => expect(f.source.view().state).toBe("listening"));
    const final = f.source.release();
    f.source.cancel();
    f.final.resolve({ kind: "finished", text: "Old draft" });
    await expect(final).resolves.toBeNull();
    expect(f.open.mock.calls[0][0].signal.aborted).toBe(true);
    expect(f.source.view().state).toBe("idle");
  });

  it("shows the no-speech outcome and returns no insertion", async () => {
    const f = fixture();
    f.source.start();
    f.ready.resolve(f.recording);
    await vi.waitFor(() => expect(f.source.view().state).toBe("listening"));
    const result = f.source.release();
    f.final.resolve({ kind: "no_speech" });
    await expect(result).resolves.toBeNull();
    const message = renderToStaticMarkup(<ChatDictationPill view={f.source.view()} onCancel={f.source.cancel} />);
    expect(message).toContain("Didn&#x27;t catch anything");
    expect(message).toContain('role="alert"');
  });

  it("cancels a hold released while permission or admission is pending", async () => {
    const f = fixture();
    f.source.start();
    await expect(f.source.release()).resolves.toBeNull();
    f.ready.resolve(f.recording);
    await vi.waitFor(() => expect(f.recording.cancel).toHaveBeenCalledOnce());
    expect(f.open.mock.calls[0][0].signal.aborted).toBe(true);
    expect(f.source.view().state).toBe("idle");
  });

  it("keeps a transcript from a server-ended turn available for the owner's Finish action", async () => {
    const f = fixture();
    f.source.start();
    f.ready.resolve(f.recording);
    await vi.waitFor(() => expect(f.source.view().state).toBe("listening"));
    f.final.resolve({ kind: "finished", text: "Run the test" });
    await vi.waitFor(() => expect(f.source.view()).toMatchObject({ state: "finishing", ready: true, confirmed: "Run the test" }));
    expect(renderToStaticMarkup(<ChatDictationPill view={f.source.view()} onCancel={f.source.cancel} onFinish={f.source.release} />)).toContain('aria-label="Finish dictation"');
    await expect(f.source.release()).resolves.toBe("Run the test");
    expect(f.recording.finish).not.toHaveBeenCalled();
  });
});
