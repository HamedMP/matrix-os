import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { VoiceServerFrameSchema, type VoiceServerEvent } from "@matrix-os/contracts/voice-session";
import { createGeminiVoiceAdapter, splitBase64Pcm } from "../../../../packages/gateway/src/voice/live/adapters/gemini-live.js";
import { selectVoiceAdapter } from "../../../../packages/gateway/src/voice/live/runtime.js";
import { buildSetupMessage, type GeminiLiveClient } from "../../../../packages/gateway/src/onboarding/gemini-live.js";

function fakeClient() {
  const emitter = new EventEmitter();
  const client: GeminiLiveClient & { emit(name: string, event?: unknown): void; sent: string[]; texts: string[]; closed: boolean; streamEnds: number; activity: string[] } = {
    sent: [], texts: [], closed: false, streamEnds: 0, activity: [],
    sendAudioStreamEnd() { client.streamEnds += 1; },
    sendActivityStart() { client.activity.push("start"); },
    sendActivityEnd() { client.activity.push("end"); },
    connect: vi.fn(async () => undefined),
    sendAudio(data) { client.sent.push(data); },
    sendText(text) { client.texts.push(text); },
    sendToolResponse: vi.fn(),
    close() { client.closed = true; },
    on: (name, handler) => { emitter.on(name, handler); },
    off: (name, handler) => { emitter.off(name, handler); },
    emit: (name, event) => { emitter.emit(name, event); },
    transcript: "",
  };
  return client;
}

async function connect(turnMode: "hands_free" | "push_to_talk" = "hands_free") {
  const client = fakeClient();
  const events: VoiceServerEvent[] = [];
  const createClient = vi.fn(() => client);
  const adapter = createGeminiVoiceAdapter({ connection: "owner-key", createClient });
  const session = await adapter.connect({ persona: "atlas", turnMode, emit: (event) => events.push(event), signal: new AbortController().signal });
  // Every event must be a valid server frame once the host stamps it.
  const frames = () => events.map((event, index) => VoiceServerFrameSchema.parse({ ...event, epoch: 1, seq: index + 1 }));
  return { client, events, session, createClient, frames };
}

describe("Gemini Live voice adapter", () => {
  it("asks for the persona's voice, no tools, and the talk instruction", async () => {
    const { createClient } = await connect();
    expect(createClient).toHaveBeenCalledWith("owner-key", expect.any(String), expect.objectContaining({ voiceName: "Charon", tools: [] }));
  });

  it("maps a heard turn and a spoken reply onto contract frames", async () => {
    const { client, frames } = await connect();
    client.emit("input_transcript", { type: "input_transcript", text: "Plan my " });
    client.emit("input_transcript", { type: "input_transcript", text: "week" });
    client.emit("audio", { type: "audio", data: Buffer.alloc(48_000).toString("base64") });
    client.emit("output_transcript", { type: "output_transcript", text: "Sure." });
    client.emit("turn_complete", { type: "turn_complete" });
    const types = frames().map((frame) => frame.type);
    expect(types).toEqual(["state", "transcript.provisional", "transcript.provisional", "transcript.final", "state", "response.audio", "response.audio", "response.audio", "response.segment", "response.segment", "state"]);
    expect(frames().find((frame) => frame.type === "transcript.final")).toMatchObject({ text: "Plan my week" });
    expect(frames().at(-1)).toMatchObject({ type: "state", state: "listening" });
  });

  it("reports an interruption and a provider failure without the provider's words", async () => {
    const { client, events, session } = await connect();
    client.emit("audio", { type: "audio", data: "AAAA" });
    client.emit("interrupted", { type: "interrupted" });
    expect(events.some((event) => event.type === "interrupted")).toBe(true);
    client.emit("error", { type: "error", message: "API key expired for project 12345" });
    expect(events.at(-1)).toEqual({ type: "error", code: "provider_unavailable", retryable: true });
    expect(JSON.stringify(events)).not.toContain("12345");
    session.close();
    expect(client.closed).toBe(true);
  });

  it("forwards mic audio and typed input", async () => {
    const { client, session } = await connect();
    session.sendAudio("AAAA");
    session.sendText("hello");
    expect(client.sent).toEqual(["AAAA"]);
    expect(client.texts).toEqual(["hello"]);
  });

  it("splits large provider audio to the frame limit on sample boundaries", () => {
    const parts = splitBase64Pcm(Buffer.alloc(50_001).toString("base64"));
    expect(parts.map((part) => Buffer.from(part, "base64").length)).toEqual([19_200, 19_200, 11_601]);
  });
});

describe("Gemini adapter review fixes", () => {
  it("push-to-talk forwards audio only while held and ends the turn on release", async () => {
    const { client, session } = await connect("push_to_talk");
    session.sendAudio("AAAA");
    session.setCapture("started");
    session.sendAudio("BBBB");
    session.setCapture("stopped");
    session.sendAudio("CCCC");
    expect(client.sent).toEqual(["BBBB"]);
    // Manual turn boundaries: Gemini cannot answer before the release.
    expect(client.activity).toEqual(["start", "end"]);
  });

  it("turns Gemini's own turn detection off in push-to-talk only", async () => {
    const ptt = await connect("push_to_talk");
    expect(ptt.createClient).toHaveBeenCalledWith("owner-key", expect.any(String), expect.objectContaining({ manualActivity: true }));
    // Live sessions bound their own transcript copies; the client keeps none.
    expect(ptt.createClient).toHaveBeenCalledWith("owner-key", expect.any(String), expect.objectContaining({ recordTranscript: false }));
    const free = await connect("hands_free");
    expect(free.createClient).toHaveBeenCalledWith("owner-key", expect.any(String), expect.objectContaining({ manualActivity: false }));
    free.session.setCapture("started");
    expect(free.client.activity).toEqual([]);
  });

  it("drops the rest of a reply after a tap interrupt until the provider ends it", async () => {
    const { client, events, session } = await connect();
    client.emit("audio", { type: "audio", data: "AAAA" });
    session.interrupt("vresp_x", 10);
    const before = events.filter((event) => event.type === "response.audio").length;
    client.emit("audio", { type: "audio", data: "BBBB" });
    client.emit("output_transcript", { type: "output_transcript", text: "still talking" });
    expect(events.filter((event) => event.type === "response.audio")).toHaveLength(before);
    client.emit("turn_complete", { type: "turn_complete" });
    client.emit("audio", { type: "audio", data: "CCCC" });
    expect(events.filter((event) => event.type === "response.audio")).toHaveLength(before + 1);
  });

  it("does not crash the gateway when the socket errors after close", async () => {
    const { client, session } = await connect();
    session.close();
    expect(() => client.emit("error", new Error("socket closed early"))).not.toThrow();
  });
});

describe("voice adapter selection", () => {
  it("never reads a provider key on a managed runtime in production", () => {
    expect(selectVoiceAdapter({ NODE_ENV: "production", PLATFORM_INTERNAL_URL: "http://platform", GEMINI_API_KEY: "k" })).toMatchObject({ adapter: null, reason: "policy" });
    expect(selectVoiceAdapter({ NODE_ENV: "production", PLATFORM_INTERNAL_URL: "http://platform", GEMINI_API_KEY: "k", MATRIX_VOICE_ADAPTER: "gemini_live" }).adapter).toBeNull();
  });

  it("uses the owner's own key on a self-hosted runtime, and says why when there is none", () => {
    expect(selectVoiceAdapter({ NODE_ENV: "production", GEMINI_API_KEY: "k" }).adapter?.id).toBe("gemini_live");
    expect(selectVoiceAdapter({ NODE_ENV: "production" })).toMatchObject({ adapter: null, reason: "self_hosted_no_key" });
  });

  it("gives dev builds the test voice by default and real talk when asked", () => {
    expect(selectVoiceAdapter({ NODE_ENV: "development", PLATFORM_INTERNAL_URL: "http://platform" }).adapter?.id).toBe("mock");
    expect(selectVoiceAdapter({ NODE_ENV: "development", PLATFORM_INTERNAL_URL: "http://platform", GEMINI_API_KEY: "k", MATRIX_VOICE_ADAPTER: "gemini_live" }).adapter?.id).toBe("gemini_live");
    expect(selectVoiceAdapter({ NODE_ENV: "development", MATRIX_VOICE_ADAPTER: "mock", GEMINI_API_KEY: "k" }).adapter?.id).toBe("mock");
  });
});

describe("Gemini setup", () => {
  it("disables automatic activity detection when turns are manual", () => {
    expect(buildSetupMessage("m", { manualActivity: true }).setup.realtimeInputConfig).toEqual({ automaticActivityDetection: { disabled: true } });
    expect(buildSetupMessage("m").setup.realtimeInputConfig.automaticActivityDetection).toMatchObject({ disabled: false });
  });
});
