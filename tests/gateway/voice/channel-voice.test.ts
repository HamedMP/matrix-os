import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

import {
  handleVoiceNote,
  isAllowedAudioUrl,
  type VoiceNoteResult,
} from "../../../packages/gateway/src/voice/channel-voice.js";
import type { SttProvider } from "../../../packages/gateway/src/speech/stt-provider.js";

function createMockStt(
  overrides: Partial<SttProvider> = {},
): SttProvider {
  return {
    name: "mock-stt",
    isAvailable: vi.fn(() => true),
    transcribe: vi.fn().mockResolvedValue({
      text: "Hello from voice",
      language: "en",
      durationMs: 2500,
    }),
    ...overrides,
  };
}

describe("handleVoiceNote", () => {
  let homePath: string;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    homePath = mkdtempSync(join(tmpdir(), "matrixos-voice-test-"));
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    rmSync(homePath, { recursive: true, force: true });
  });

  it("inspects and logs unexpected temporary audio cleanup failures", () => {
    const source = readFileSync("packages/gateway/src/voice/channel-voice.ts", "utf8");

    expect(source).not.toContain(".catch(() => undefined)");
    expect(source).toContain("Failed to close temporary audio file");
    expect(source).toContain("Failed to remove temporary audio file");
    expect(source).toContain("isMissingFile(cleanupError)");
  });

  it("downloads audio from URL", async () => {
    const audioData = Buffer.from("fake-ogg-audio");
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: () => Promise.resolve(audioData.buffer.slice(audioData.byteOffset, audioData.byteOffset + audioData.byteLength)),
    });

    const stt = createMockStt();
    await handleVoiceNote({
      audioUrl: "https://api.telegram.org/file/bot123/audio.ogg",
      channel: "telegram",
      homePath,
      stt,
    });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      "https://api.telegram.org/file/bot123/audio.ogg",
      expect.objectContaining({ redirect: "error", signal: expect.any(AbortSignal) }),
    );
  });

  it("cancels a chunked download that crosses the byte ceiling before saving or transcribing", async () => {
    const reader = {
      read: vi.fn()
        .mockResolvedValueOnce({ done: false, value: new Uint8Array(6 * 1024 * 1024) })
        .mockResolvedValueOnce({ done: false, value: new Uint8Array(5 * 1024 * 1024) }),
      cancel: vi.fn(async () => undefined),
      releaseLock: vi.fn(),
    };
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      body: { getReader: () => reader },
    } as unknown as Response);
    const stt = createMockStt();

    const result = await handleVoiceNote({
      audioUrl: "https://api.telegram.org/file/bot123/chunked.ogg",
      channel: "telegram",
      homePath,
      stt,
    });

    expect(result).toMatchObject({ transcript: null, error: "Audio exceeds the 10MB limit" });
    expect(reader.cancel).toHaveBeenCalledTimes(1);
    expect(stt.transcribe).not.toHaveBeenCalled();
    expect(existsSync(result.filePath)).toBe(false);
  });

  it("saves to ~/data/audio/{channel}-{uuid}.{ext}", async () => {
    const audioData = Buffer.from("fake-ogg-audio");
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: () => Promise.resolve(audioData.buffer.slice(audioData.byteOffset, audioData.byteOffset + audioData.byteLength)),
    });

    const stt = createMockStt();
    const result = await handleVoiceNote({
      audioUrl: "https://api.telegram.org/file/bot123/audio.ogg",
      channel: "telegram",
      homePath,
      stt,
    });

    expect(result.filePath).toMatch(/data\/audio\/telegram-[0-9a-f-]+\.ogg$/);
    expect(existsSync(result.filePath)).toBe(true);
    expect(readFileSync(result.filePath)).toEqual(audioData);
  });

  it("transcribes audio via SttProvider", async () => {
    const audioData = Buffer.from("fake-ogg-audio");
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: () => Promise.resolve(audioData.buffer.slice(audioData.byteOffset, audioData.byteOffset + audioData.byteLength)),
    });

    const stt = createMockStt();
    const result = await handleVoiceNote({
      audioUrl: "https://api.telegram.org/file/bot123/audio.ogg",
      channel: "telegram",
      homePath,
      stt,
    });

    expect(stt.transcribe).toHaveBeenCalledWith(audioData);
    expect(result.transcript).toBe("Hello from voice");
  });

  it("returns { filePath, transcript, durationMs }", async () => {
    const audioData = Buffer.from("fake-ogg-audio");
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: () => Promise.resolve(audioData.buffer.slice(audioData.byteOffset, audioData.byteOffset + audioData.byteLength)),
    });

    const stt = createMockStt();
    const result = await handleVoiceNote({
      audioUrl: "https://api.telegram.org/file/bot123/audio.ogg",
      channel: "telegram",
      homePath,
      stt,
    });

    expect(result.filePath).toBeDefined();
    expect(result.transcript).toBe("Hello from voice");
    expect(result.durationMs).toBe(2500);
    expect(result.error).toBeUndefined();
  });

  it("rejects files > 10MB", async () => {
    const largeBuffer = Buffer.alloc(11 * 1024 * 1024);
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: () => Promise.resolve(largeBuffer.buffer.slice(largeBuffer.byteOffset, largeBuffer.byteOffset + largeBuffer.byteLength)),
    });

    const stt = createMockStt();
    const result = await handleVoiceNote({
      audioUrl: "https://api.telegram.org/file/bot123/audio.ogg",
      channel: "telegram",
      homePath,
      stt,
    });

    expect(result.transcript).toBeNull();
    expect(result.error).toMatch(/exceeds the 10MB limit/);
    expect(result.durationMs).toBe(0);
    expect(stt.transcribe).not.toHaveBeenCalled();
  });

  it("download failure returns error gracefully", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
    });

    const stt = createMockStt();
    const result = await handleVoiceNote({
      audioUrl: "https://api.telegram.org/file/bot123/missing.ogg",
      channel: "telegram",
      homePath,
      stt,
    });

    expect(result.transcript).toBeNull();
    expect(result.error).toBe("Audio download unavailable");
    expect(result.durationMs).toBe(0);
  });

  it("bounds provider-specific download diagnostics to an allowlisted error kind", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const providerError = new Error("private provider detail");
    providerError.name = "ProviderSpecificFailure";
    globalThis.fetch = vi.fn().mockRejectedValue(providerError);

    const result = await handleVoiceNote({
      audioUrl: "https://api.telegram.org/file/bot123/missing.ogg",
      channel: "telegram",
      homePath,
      stt: createMockStt(),
    });

    expect(result.error).toBe("Audio download unavailable");
    expect(warning).toHaveBeenCalledWith("[voice] audio download failed", "UnknownError");
    expect(warning).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining("ProviderSpecificFailure"),
    );
  });

  it("STT failure returns { filePath, transcript: null, error }", async () => {
    const audioData = Buffer.from("fake-ogg-audio");
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: () => Promise.resolve(audioData.buffer.slice(audioData.byteOffset, audioData.byteOffset + audioData.byteLength)),
    });

    const stt = createMockStt({
      transcribe: vi.fn().mockRejectedValue(new Error("Whisper API down")),
    });

    const result = await handleVoiceNote({
      audioUrl: "https://api.telegram.org/file/bot123/audio.ogg",
      channel: "telegram",
      homePath,
      stt,
    });

    expect(result.filePath).toBeDefined();
    expect(existsSync(result.filePath)).toBe(true);
    expect(result.transcript).toBeNull();
    expect(result.error).toBe("Transcription unavailable");
    expect(result.durationMs).toBe(0);
  });

  it("creates ~/data/audio/ directory if not exists", async () => {
    const audioDir = join(homePath, "data", "audio");
    expect(existsSync(audioDir)).toBe(false);

    const audioData = Buffer.from("fake-ogg-audio");
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: () => Promise.resolve(audioData.buffer.slice(audioData.byteOffset, audioData.byteOffset + audioData.byteLength)),
    });

    const stt = createMockStt();
    await handleVoiceNote({
      audioUrl: "https://api.telegram.org/file/bot123/audio.ogg",
      channel: "telegram",
      homePath,
      stt,
    });

    expect(existsSync(audioDir)).toBe(true);
  });

  it("returns STT not available error when stt is null", async () => {
    const audioData = Buffer.from("fake-ogg-audio");
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: () => Promise.resolve(audioData.buffer.slice(audioData.byteOffset, audioData.byteOffset + audioData.byteLength)),
    });

    const result = await handleVoiceNote({
      audioUrl: "https://api.telegram.org/file/bot123/audio.ogg",
      channel: "telegram",
      homePath,
      stt: null,
    });

    expect(result.filePath).toBeDefined();
    expect(existsSync(result.filePath)).toBe(true);
    expect(result.transcript).toBeNull();
    expect(result.error).toBe("STT not available");
  });

  it("returns STT not available error when stt.isAvailable() is false", async () => {
    const audioData = Buffer.from("fake-ogg-audio");
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: () => Promise.resolve(audioData.buffer.slice(audioData.byteOffset, audioData.byteOffset + audioData.byteLength)),
    });

    const stt = createMockStt({ isAvailable: vi.fn(() => false) });
    const result = await handleVoiceNote({
      audioUrl: "https://api.telegram.org/file/bot123/audio.ogg",
      channel: "telegram",
      homePath,
      stt,
    });

    expect(result.transcript).toBeNull();
    expect(result.error).toBe("STT not available");
  });

  it("uses custom extension when provided", async () => {
    const audioData = Buffer.from("fake-mp3-audio");
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: () => Promise.resolve(audioData.buffer.slice(audioData.byteOffset, audioData.byteOffset + audioData.byteLength)),
    });

    const stt = createMockStt();
    const result = await handleVoiceNote({
      audioUrl: "https://api.telegram.org/file/bot123/audio.mp3",
      channel: "discord",
      homePath,
      stt,
      extension: "mp3",
    });

    expect(result.filePath).toMatch(/discord-[0-9a-f-]+\.mp3$/);
  });

  it("rejects URLs from non-allowlisted hosts", async () => {
    globalThis.fetch = vi.fn();
    const stt = createMockStt();
    const result = await handleVoiceNote({
      audioUrl: "https://evil.example.com/audio.ogg",
      channel: "telegram",
      homePath,
      stt,
    });

    expect(result.transcript).toBeNull();
    expect(result.error).toBe("Audio URL not allowed");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("rejects non-HTTPS URLs", async () => {
    const stt = createMockStt();
    const result = await handleVoiceNote({
      audioUrl: "http://api.telegram.org/file/bot123/audio.ogg",
      channel: "telegram",
      homePath,
      stt,
    });

    expect(result.transcript).toBeNull();
    expect(result.error).toBe("Audio URL not allowed");
  });

  it("sanitizes channel and extension in filename", async () => {
    const audioData = Buffer.from("fake-ogg-audio");
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: () => Promise.resolve(audioData.buffer.slice(audioData.byteOffset, audioData.byteOffset + audioData.byteLength)),
    });

    const stt = createMockStt();
    const result = await handleVoiceNote({
      audioUrl: "https://api.telegram.org/file/bot123/audio.ogg",
      channel: "../etc/passwd",
      homePath,
      stt,
      extension: "../../etc",
    });

    expect(result.filePath).toMatch(/etcpasswd-[0-9a-f-]+\.etc$/);
    expect(result.filePath).not.toContain("..");
  });
});

describe("isAllowedAudioUrl", () => {
  it("allows api.telegram.org", () => {
    expect(isAllowedAudioUrl("https://api.telegram.org/file/bot123/audio.ogg")).toBe(true);
  });

  it("allows cdn.discordapp.com", () => {
    expect(isAllowedAudioUrl("https://cdn.discordapp.com/attachments/123/audio.ogg")).toBe(true);
  });

  it("rejects unknown hosts", () => {
    expect(isAllowedAudioUrl("https://evil.com/audio.ogg")).toBe(false);
  });

  it("rejects http (non-https)", () => {
    expect(isAllowedAudioUrl("http://api.telegram.org/file/bot123/audio.ogg")).toBe(false);
  });

  it("rejects invalid URLs", () => {
    expect(isAllowedAudioUrl("not-a-url")).toBe(false);
  });
});
