import { describe, expect, it } from "vitest";
import {
  CreateDictationSessionRequestSchema,
  CreateDictationSessionResponseSchema,
  DICTATION_STREAM_MAX_FRAME_BYTES,
  DictationClientFrameSchema,
  DictationServerFrameSchema,
  isDictationStreamFrameWithinLimit,
} from "@matrix-os/contracts/speech-live";

describe("live dictation contract", () => {
  it("accepts a locale and optional chat reference, with a ticket for the fixed dictation route", () => {
    expect(CreateDictationSessionRequestSchema.parse({ locale: "en-US" })).toEqual({ locale: "en-US" });
    expect(CreateDictationSessionRequestSchema.parse({ chatId: "chat-1" })).toEqual({ chatId: "chat-1" });
    expect(CreateDictationSessionRequestSchema.safeParse({ chatId: "../private" }).success).toBe(false);
    expect(CreateDictationSessionRequestSchema.safeParse({ model: "custom" }).success).toBe(false);
    const response = { ticket: "d".repeat(32), wsPath: "/ws/speech/dictation", engine: "cloud_live" };
    expect(CreateDictationSessionResponseSchema.parse(response)).toEqual(response);
    expect(CreateDictationSessionResponseSchema.safeParse({ ...response, ticket: "wrong ticket" }).success).toBe(false);
    expect(CreateDictationSessionResponseSchema.safeParse({ ...response, wsPath: "wss://example.test/relay" }).success).toBe(false);
  });

  it("distinguishes finishing from cancellation and accepts only PCM16 mono at 16 kHz", () => {
    const start = { type: "start", input: { codec: "pcm_s16le", sampleRateHz: 16000 } };
    expect(DictationClientFrameSchema.parse(start)).toEqual(start);
    expect(DictationClientFrameSchema.safeParse({ ...start, input: { ...start.input, sampleRateHz: 24000 } }).success).toBe(false);
    expect(DictationClientFrameSchema.parse({ type: "audio", seq: 1, data: "AAA=" })).toEqual({ type: "audio", seq: 1, data: "AAA=" });
    expect(DictationClientFrameSchema.safeParse({ type: "audio", seq: 1, data: "not base64" }).success).toBe(false);
    expect(DictationClientFrameSchema.parse({ type: "finish" })).toEqual({ type: "finish" });
    expect(DictationClientFrameSchema.parse({ type: "cancel" })).toEqual({ type: "cancel" });
    expect(DictationClientFrameSchema.safeParse({ type: "finish", text: "override transcript" }).success).toBe(false);
  });

  it("identifies provisional and settled segments without accepting a blank final or provider error text", () => {
    const provisional = { type: "transcript.provisional", epoch: 2, seq: 1, segmentId: "segment-1", text: "run" };
    const final = { ...provisional, type: "transcript.final", seq: 2, text: "run the test" };
    expect(DictationServerFrameSchema.parse(provisional)).toEqual(provisional);
    expect(DictationServerFrameSchema.parse(final)).toEqual(final);
    expect(DictationServerFrameSchema.safeParse({ ...final, text: " " }).success).toBe(false);
    expect(DictationServerFrameSchema.safeParse({ ...final, epoch: 0 }).success).toBe(false);
    expect(DictationServerFrameSchema.safeParse({ ...final, segmentId: "" }).success).toBe(false);
    const noSpeech = { type: "ended", epoch: 2, seq: 3, reason: "no_speech" };
    expect(DictationServerFrameSchema.parse(noSpeech)).toEqual(noSpeech);
    expect(DictationServerFrameSchema.safeParse({ type: "error", epoch: 2, seq: 3, code: "provider_unavailable", message: "provider details" }).success).toBe(false);
  });

  it("checks the frame limit in UTF-8 bytes before decoding JSON", () => {
    expect(DICTATION_STREAM_MAX_FRAME_BYTES).toBe(16 * 1024);
    expect(isDictationStreamFrameWithinLimit("x".repeat(DICTATION_STREAM_MAX_FRAME_BYTES))).toBe(true);
    expect(isDictationStreamFrameWithinLimit("x".repeat(DICTATION_STREAM_MAX_FRAME_BYTES + 1))).toBe(false);
    expect(isDictationStreamFrameWithinLimit("é".repeat(DICTATION_STREAM_MAX_FRAME_BYTES / 2))).toBe(true);
    expect(isDictationStreamFrameWithinLimit("é".repeat(DICTATION_STREAM_MAX_FRAME_BYTES / 2 + 1))).toBe(false);
  });
});
