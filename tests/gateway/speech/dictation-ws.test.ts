import { describe, expect, it, vi } from "vitest";
import { createSpeechDictationClient } from "@matrix-os/client";
import { CreateDictationSessionResponseSchema, type DictationServerFrame } from "@matrix-os/contracts/speech-live";
import { createDictationSessions } from "../../../packages/gateway/src/speech/dictation-sessions.js";
import { createDictationSocket, type DictationAdapterConnect } from "../../../packages/gateway/src/speech/dictation-ws.js";

const start = { type: "start", input: { codec: "pcm_s16le", sampleRateHz: 16000 } };

function fixture(connect: DictationAdapterConnect) {
  const sessions = createDictationSessions();
  const { ticket } = CreateDictationSessionResponseSchema.parse(sessions.issue("owner", { locale: "en-US" }));
  const claim = sessions.claim("owner", ticket);
  if (!claim.ok) throw new Error("First claim failed");
  const frames: DictationServerFrame[] = [];
  const close = vi.fn();
  const socket = createDictationSocket({ claim, connect, peer: {
    send: (text) => frames.push(JSON.parse(text)),
    close,
    bufferedAmount: () => 0,
  } });
  return { receive: (frame: unknown) => socket.receive(JSON.stringify(frame)), close, frames, socket, sessions };
}

describe("live dictation gateway socket", () => {
  it("streams provisional text and settles each segment once before the end event", async () => {
    const sendAudio = vi.fn();
    const stop = vi.fn();
    const result = fixture(async ({ emit }) => ({
      sendAudio(data) {
        sendAudio(data);
        emit({ type: "transcript.provisional", segmentId: "one", text: "Run the" });
      },
      async finish() {
        emit({ type: "transcript.final", segmentId: "one", text: "Run the test" });
        emit({ type: "transcript.final", segmentId: "one", text: "Duplicate" });
      },
      close: stop,
    }));
    await result.receive(start);
    await result.receive({ type: "audio", seq: 1, data: "AAA=" });
    await result.receive({ type: "finish" });
    expect(sendAudio).toHaveBeenCalledWith("AAA=");
    expect(result.frames).toEqual([
      { type: "ready", epoch: 1, seq: 0 },
      { type: "transcript.provisional", epoch: 1, seq: 1, segmentId: "one", text: "Run the" },
      { type: "transcript.final", epoch: 1, seq: 2, segmentId: "one", text: "Run the test" },
      { type: "ended", epoch: 1, seq: 3, reason: "finished" },
    ]);
    expect(stop).toHaveBeenCalledOnce();
    expect(result.close).toHaveBeenCalledOnce();
  });

  it("drops adapter output when the owner cancels during finish", async () => {
    let adapterEnd!: () => void;
    const stop = vi.fn();
    const result = fixture(async ({ emit }) => ({
      sendAudio: vi.fn(),
      finish: () => new Promise<void>((resolve) => {
        adapterEnd = () => {
          emit({ type: "transcript.final", segmentId: "one", text: "Cancelled words" });
          resolve();
        };
      }),
      close: stop,
    }));
    await result.receive(start);
    const finishing = result.receive({ type: "finish" });
    await result.receive({ type: "cancel" });
    adapterEnd();
    await finishing;
    expect(result.frames).toEqual([
      { type: "ready", epoch: 1, seq: 0 },
      { type: "ended", epoch: 1, seq: 1, reason: "cancelled" },
    ]);
    expect(stop).toHaveBeenCalledOnce();
  });

  it("does not start an adapter for an oversized frame", async () => {
    const connect = vi.fn<DictationAdapterConnect>();
    const { socket, frames, close } = fixture(connect);
    await socket.receive("é".repeat(8193));
    expect(connect).not.toHaveBeenCalled();
    expect(frames).toMatchObject([{ type: "error", code: "invalid_frame" }, { type: "ended", reason: "error" }]);
    expect(close).toHaveBeenCalledOnce();
  });

  it("ends without a final transcript when the adapter only reports provisional text", async () => {
    const { receive, frames } = fixture(async ({ emit }) => ({
      sendAudio: vi.fn(),
      async finish() { emit({ type: "transcript.provisional", segmentId: "one", text: "um" }); },
      close: vi.fn(),
    }));
    await receive(start);
    await receive({ type: "finish" });
    expect(frames.at(-1)).toMatchObject({ type: "ended", reason: "no_speech" });
  });

  it("rejects an incomplete PCM sample before passing it to the adapter", async () => {
    const sendAudio = vi.fn();
    const result = fixture(async () => ({ sendAudio, finish: vi.fn(), close: vi.fn() }));
    await result.receive(start);
    await result.receive({ type: "audio", seq: 1, data: "AA==" });
    expect(sendAudio).not.toHaveBeenCalled();
    expect(result.frames[1]).toMatchObject({ type: "error", code: "invalid_frame" });
  });

  it("settles a public client handle using the gateway's actual frames", async () => {
    const sessions = createDictationSessions();
    const request = { locale: "en-US" };
    const peer = new EventTarget();
    const onTranscript = vi.fn();
    const checkAudio = vi.fn();
    let socketTicket = "";
    const client = createSpeechDictationClient({
      async createSession(input) { return sessions.issue("owner", input); },
      async socketUrl(path, ticket) {
        socketTicket = ticket;
        return `ws://localhost${path}`;
      },
      createSocket() {
        const claim = sessions.claim("owner", socketTicket);
        if (!claim.ok) throw new Error("Gateway rejected its ticket");
        const socket = createDictationSocket({ claim, peer: {
          send(data) { peer.dispatchEvent(new MessageEvent("message", { data })); },
          close() { peer.dispatchEvent(new Event("close")); },
          bufferedAmount: () => 0,
        }, async connect({ emit, request: admitted }) {
          expect(admitted).toEqual(request);
          return {
            sendAudio: checkAudio,
            async finish() { emit({ type: "transcript.final", segmentId: "one", text: "Run the test" }); },
            close: vi.fn(),
          };
        } });
        queueMicrotask(() => peer.dispatchEvent(new Event("open")));
        return Object.assign(peer, {
          readyState: 1,
          bufferedAmount: 0,
          send(frame: string) { void socket.receive(frame); },
          close: socket.disconnect,
        });
      },
    });
    try {
      const handle = await client.open(request, { onTranscript });
      handle.sendAudio("AAA=");
      await expect(handle.finish()).resolves.toEqual({ kind: "finished", text: "Run the test" });
      expect(checkAudio).toHaveBeenCalledOnce();
      expect(onTranscript).toHaveBeenCalledOnce();
    } finally {
      sessions.close();
    }
  });
});
