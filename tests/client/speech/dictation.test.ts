import { describe, expect, it, vi } from "vitest";
import { createSpeechDictationClient } from "@matrix-os/client";

class Socket extends EventTarget {
  readyState = 0;
  bufferedAmount = 0;
  send = vi.fn<(frame: string) => void>();
  close = vi.fn(() => { this.readyState = 3; });

  connect() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }

  receive(frame: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }));
  }
}

function fixture() {
  const socket = new Socket();
  const ticket = "a".repeat(32);
  const socketUrl = vi.fn(async () => "ws://localhost/dictation");
  const createSocket = vi.fn(() => socket);
  const createSession = vi.fn(async () => ({ ticket, engine: "cloud_live", wsPath: "/ws/speech/dictation" }));
  const client = createSpeechDictationClient({ createSession, socketUrl, createSocket });
  async function connect(onTranscript = vi.fn(), signal?: AbortSignal) {
    const opening = client.open({ chatId: "chat-1" }, { onTranscript, signal });
    await vi.waitFor(() => expect(createSocket).toHaveBeenCalledOnce());
    socket.connect();
    socket.receive({ type: "ready", epoch: 2, seq: 0 });
    return opening;
  }
  return { client, connect, createSession, socket, socketUrl, ticket };
}

describe("speech dictation client", () => {
  it("streams PCM, delivers newer deltas and settles finish with finalized words once", async () => {
    const { connect, createSession, socket, socketUrl, ticket } = fixture();
    const onTranscript = vi.fn();
    const handle = await connect(onTranscript);
    expect(createSession).toHaveBeenCalledWith({ chatId: "chat-1" }, expect.any(AbortSignal));
    expect(socketUrl).toHaveBeenCalledWith("/ws/speech/dictation", ticket, expect.any(AbortSignal));
    handle.sendAudio("AAA=");
    const final = handle.finish();
    expect(handle.finish()).toBe(final);
    expect(socket.send.mock.calls.map(([frame]) => JSON.parse(frame))).toEqual([
      { type: "start", input: { codec: "pcm_s16le", sampleRateHz: 16000 } },
      { type: "audio", seq: 1, data: "AAA=" },
      { type: "finish" },
    ]);
    const segment = { epoch: 2, segmentId: "first" };
    socket.receive({ ...segment, epoch: 1, seq: 9, type: "transcript.final", text: "old chat" });
    socket.receive({ ...segment, seq: 1, type: "transcript.provisional", text: "run" });
    socket.receive({ ...segment, seq: 2, type: "transcript.provisional", text: "run a" });
    socket.receive({ ...segment, seq: 3, type: "transcript.final", text: "Run the test." });
    socket.receive({ ...segment, seq: 3, type: "transcript.final", text: "Run the test." });
    socket.receive({ ...segment, seq: 4, type: "transcript.provisional", text: "late partial" });
    socket.receive({ ...segment, seq: 5, segmentId: "second", type: "transcript.final", text: "Then check the log." });
    socket.receive({ type: "ended", epoch: 2, seq: 6, reason: "finished" });
    await expect(final).resolves.toEqual({ kind: "finished", text: "Run the test. Then check the log." });
    expect(onTranscript.mock.calls.map(([frame]) => frame.text)).toEqual([
      "run", "run a", "Run the test.", "Then check the log.",
    ]);
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it("discards a late final after aborting a finishing draft", async () => {
    const { connect, socket } = fixture();
    const abort = new AbortController();
    const onTranscript = vi.fn();
    const handle = await connect(onTranscript, abort.signal);
    const final = handle.finish();
    abort.abort();
    socket.receive({ type: "transcript.final", epoch: 2, seq: 1, segmentId: "old", text: "Wrong draft" });
    await expect(final).resolves.toEqual({ kind: "cancelled" });
    expect(onTranscript).not.toHaveBeenCalled();
    expect(socket.send).toHaveBeenLastCalledWith('{"type":"cancel"}');
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it("distinguishes no speech from a successful final and ignores partial words", async () => {
    const { connect, socket } = fixture();
    const handle = await connect();
    const final = handle.finish();
    socket.receive({ type: "transcript.provisional", epoch: 2, seq: 1, segmentId: "one", text: "um" });
    socket.receive({ type: "ended", epoch: 2, seq: 2, reason: "no_speech" });
    await expect(final).resolves.toEqual({ kind: "no_speech" });
  });

  it("can cancel locally even if the socket fails between the ready check and send", async () => {
    const { connect, socket } = fixture();
    const handle = await connect();
    socket.send.mockImplementationOnce(() => { throw new Error("socket closed"); });
    expect(() => handle.cancel()).not.toThrow();
    await expect(handle.completed).resolves.toEqual({ kind: "cancelled" });
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it("fails a finishing session when the server frame exceeds 16 KiB", async () => {
    const { connect, socket } = fixture();
    const handle = await connect();
    const failure = expect(handle.finish()).resolves.toMatchObject({ kind: "failed", error: { code: "too_large" } });
    socket.receive({ type: "transcript.final", epoch: 2, seq: 1, segmentId: "one", text: "😀".repeat(4200) });
    await failure;
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it("reports admission denial received before the server is ready", async () => {
    const { client, socket, socketUrl } = fixture();
    const opening = expect(client.open({})).rejects.toMatchObject({ code: "busy" });
    await vi.waitFor(() => expect(socketUrl).toHaveBeenCalledOnce());
    socket.connect();
    socket.receive({ type: "error", epoch: 2, seq: 0, code: "session_limit_reached" });
    await opening;
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it("does not open a stale socket after the draft is abandoned during admission", async () => {
    let resolveAdmission!: (response: unknown) => void;
    const admission = new Promise<unknown>((resolve) => { resolveAdmission = resolve; });
    const abort = new AbortController();
    const createSession = vi.fn(() => admission);
    const socketUrl = vi.fn();
    const client = createSpeechDictationClient({ createSession, socketUrl });
    const opening = expect(client.open({}, { signal: abort.signal })).rejects.toMatchObject({ name: "AbortError" });
    abort.abort();
    resolveAdmission({ ticket: "a".repeat(32), engine: "cloud_live", wsPath: "/ws/speech/dictation" });
    await opening;
    expect(createSession).toHaveBeenCalledOnce();
    expect(socketUrl).not.toHaveBeenCalled();
  });

  it("clears the finishing session if a final never arrives", async () => {
    const { connect, socket } = fixture();
    const handle = await connect();
    vi.useFakeTimers();
    try {
      const final = handle.finish();
      await vi.advanceTimersByTimeAsync(8000);
      await expect(final).resolves.toMatchObject({ kind: "failed", error: { code: "timeout" } });
      expect(socket.close).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
