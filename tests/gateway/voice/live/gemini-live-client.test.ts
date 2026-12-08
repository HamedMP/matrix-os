import type { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VoiceServerFrameSchema, type VoiceServerFrame } from "@matrix-os/contracts/voice-session";
import { createGeminiLiveClient } from "../../../../packages/gateway/src/onboarding/gemini-live.js";
import { createGeminiVoiceAdapter } from "../../../../packages/gateway/src/voice/live/adapters/gemini-live.js";
import { createVoiceSessionHost } from "../../../../packages/gateway/src/voice/live/host.js";

const { sockets } = vi.hoisted(() => ({
  sockets: [] as Array<EventEmitter & {
    bufferedAmount: number;
    send: ReturnType<typeof vi.fn>;
    terminate: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock("ws", async () => {
  const { EventEmitter } = await import("node:events");
  class FakeWebSocket extends EventEmitter {
    static OPEN = 1;
    readyState = FakeWebSocket.OPEN;
    bufferedAmount = 0;
    send = vi.fn();
    close = vi.fn(() => {
      this.readyState = 3;
      this.emit("close");
    });
    terminate = vi.fn(() => {
      this.readyState = 2;
      setTimeout(() => {
        this.readyState = 3;
        this.emit("close");
      }, 0);
    });
    constructor() {
      super();
      sockets.push(this);
    }
  }
  return { WebSocket: FakeWebSocket };
});

function completeSetup() {
  const socket = sockets.at(-1)!;
  socket.emit("open");
  socket.emit("message", JSON.stringify({ setupComplete: {} }));
  return socket;
}

describe("Gemini microphone backpressure", () => {
  const cap = 512 * 1_024;
  const audio = Buffer.alloc(96).toString("base64");
  beforeEach(() => {
    sockets.length = 0;
    vi.useFakeTimers();
  });
  afterEach(() => { vi.useRealTimers(); });

  it("drops audio that would cross the provider buffer cap and resumes after it drains", async () => {
    const client = createGeminiLiveClient("owner-key", "test-model");
    const onError = vi.fn();
    client.on("error", onError);
    const connected = client.connect();
    const socket = completeSetup();
    await connected;
    try {
      const setup = JSON.parse(socket.send.mock.calls[0]![0] as string).setup;
      expect(setup.tools[0].functionDeclarations[0].name).toBe("finish_onboarding");
      socket.emit("message", JSON.stringify({ serverContent: { inputTranscription: { text: "Hello" } } }));
      expect(client.transcript).toBe("User: Hello\n");

      socket.bufferedAmount = cap - 32;
      for (let frame = 0; frame < 10; frame += 1) client.sendAudio(audio);
      expect(socket.send).toHaveBeenCalledTimes(1);
      client.sendAudioStreamEnd?.();
      expect(JSON.parse(socket.send.mock.lastCall![0] as string)).toEqual({ realtimeInput: { audioStreamEnd: true } });
      await vi.advanceTimersByTimeAsync(4_000);
      socket.bufferedAmount = 0;
      client.sendAudio(audio);
      expect(JSON.parse(socket.send.mock.lastCall![0] as string)).toMatchObject({ realtimeInput: { audio: { data: audio } } });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(onError).not.toHaveBeenCalled();
    } finally {
      client.close();
    }
  });

  it("ends a voice session with a retryable error when the provider buffer stays backed up", async () => {
    const frames: VoiceServerFrame[] = [];
    const close = vi.fn();
    const host = createVoiceSessionHost({
      sessionId: "vs_blocked", epoch: 1, ownerId: "owner", onEnded: vi.fn(),
      adapter: createGeminiVoiceAdapter({ connection: "owner-key" }),
      socket: { send: (text) => frames.push(VoiceServerFrameSchema.parse(JSON.parse(text))), close, bufferedAmount: () => 0 },
    });
    try {
      host.receive(JSON.stringify({ type: "start", turnMode: "hands_free", input: { codec: "pcm_s16le", sampleRateHz: 16000 } }));
      const socket = completeSetup();
      await vi.advanceTimersByTimeAsync(0);
      expect(frames.some((frame) => frame.type === "ready")).toBe(true);

      socket.bufferedAmount = cap;
      host.receive(JSON.stringify({ type: "audio", seq: 1, data: audio }));
      await vi.advanceTimersByTimeAsync(4_999);
      expect(close).not.toHaveBeenCalled();
      // The timeout still runs after the caller stops sending mic frames.
      await vi.advanceTimersByTimeAsync(1);
      expect(frames.filter((frame) => frame.type === "error")).toEqual([
        { type: "error", code: "provider_unavailable", retryable: true, epoch: 1, seq: expect.any(Number) },
      ]);
      expect(frames.at(-1)).toMatchObject({ type: "ended", reason: "error" });
      expect(close).toHaveBeenCalledOnce();
      expect(socket.terminate).toHaveBeenCalledOnce();
    } finally {
      host.end("user");
    }
  });

  it("cancels the backpressure deadline when the client closes", async () => {
    const client = createGeminiLiveClient("owner-key", "test-model");
    const onError = vi.fn();
    client.on("error", onError);
    const connected = client.connect();
    const socket = completeSetup();
    await connected;
    socket.bufferedAmount = cap;
    client.sendAudio(audio);
    client.close();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onError).not.toHaveBeenCalled();
  });
});
