import {
  DictationClientFrameSchema,
  DictationServerFrameSchema,
  isDictationStreamFrameWithinLimit,
  type CreateDictationSessionRequest,
  type DictationServerFrame,
} from "@matrix-os/contracts/speech-live";
import { VOICE_SESSION_LIMITS, type SafeVoiceErrorCode } from "@matrix-os/contracts/voice-session";
import { createFrameRateGate } from "../voice/live/limits.js";
import type { DictationClaim } from "./dictation-sessions.js";

type EndReason = Extract<DictationServerFrame, { type: "ended" }>["reason"];
type TranscriptEvent = {
  type: "transcript.provisional" | "transcript.final";
  segmentId: string;
  text: string;
};

export type DictationAdapterConnect = (options: {
  request: Readonly<CreateDictationSessionRequest>;
  emit(event: TranscriptEvent): void;
  signal: AbortSignal;
}) => Promise<{
  sendAudio(base64Pcm: string): void;
  /** Resolves after all provisional and final events have been emitted. */
  finish(): Promise<void>;
  close(): void;
}>;

export interface DictationPeer {
  send(text: string): void;
  close(): void;
  bufferedAmount(): number;
}

const FINISH_TIMEOUT_MS = 8_000;

/** Handles one claimed socket. Gateway auth and ticket redemption precede construction. */
export function createDictationSocket({ claim, connect, peer }: {
  claim: DictationClaim;
  connect: DictationAdapterConnect;
  peer: DictationPeer;
}) {
  const lifetime = new AbortController();
  const acceptFrame = createFrameRateGate({ perSecond: VOICE_SESSION_LIMITS.maxInboundFramesPerSecond });
  const finalized = new Set<string>();
  let phase: "awaiting_start" | "opening" | "streaming" | "finishing" | "closed" = "awaiting_start";
  let adapter: Awaited<ReturnType<DictationAdapterConnect>> | undefined;
  let deadline = setTimeout(() => fail("timeout"), VOICE_SESSION_LIMITS.connectTimeoutMs);
  let inboundSeq = -1;
  let outboundSeq = 0;

  function send(event: TranscriptEvent | { type: "ready" } | { type: "ended"; reason: EndReason } | { type: "error"; code: SafeVoiceErrorCode }) {
    const frame = DictationServerFrameSchema.parse({ ...event, epoch: claim.epoch, seq: outboundSeq++ });
    const text = JSON.stringify(frame);
    if (!isDictationStreamFrameWithinLimit(text) || peer.bufferedAmount() + Buffer.byteLength(text) > VOICE_SESSION_LIMITS.maxOutboundQueueBytes) {
      throw new Error("Dictation output exceeds the wire limit");
    }
    peer.send(text);
  }

  function closeAdapter(session: Awaited<ReturnType<DictationAdapterConnect>> | undefined) {
    try { session?.close(); }
    catch (error: unknown) { console.warn("[gateway-speech] dictation adapter close failed", error instanceof Error ? error.name : "UnknownError"); }
  }

  function end(reason?: EndReason, errorCode?: SafeVoiceErrorCode) {
    if (phase === "closed") return;
    phase = "closed";
    clearTimeout(deadline);
    claim.signal.removeEventListener("abort", onClaimEnd);
    lifetime.abort();
    finalized.clear();
    try {
      if (errorCode) send({ type: "error", code: errorCode });
      if (reason) send({ type: "ended", reason });
    } catch (error: unknown) {
      console.debug("[gateway-speech] dictation end frame could not be sent", error instanceof Error ? error.name : "UnknownError");
    } finally {
      closeAdapter(adapter);
      claim.release();
      try { peer.close(); }
      catch (error: unknown) { console.debug("[gateway-speech] dictation socket close failed", error instanceof Error ? error.name : "UnknownError"); }
    }
  }

  function fail(code: SafeVoiceErrorCode) {
    end("error", code);
  }

  function onClaimEnd() {
    end(claim.signal.reason === "max_duration" ? "max_duration" : "server_shutdown");
  }

  function emit(event: TranscriptEvent) {
    if (phase !== "streaming" && phase !== "finishing") return;
    if (finalized.has(event.segmentId)) return;
    try {
      if (event.type === "transcript.final") {
        if (finalized.size >= VOICE_SESSION_LIMITS.maxCaptionSegments) throw new Error("Too many dictation segments");
        finalized.add(event.segmentId);
      }
      send(event);
    } catch (error: unknown) {
      console.warn("[gateway-speech] dictation output rejected", error instanceof Error ? error.name : "UnknownError");
      fail("provider_unavailable");
    }
  }

  async function begin() {
    phase = "opening";
    const opened = await connect({ request: claim.request, emit, signal: lifetime.signal });
    if (lifetime.signal.aborted) {
      closeAdapter(opened);
      return;
    }
    clearTimeout(deadline);
    deadline = setTimeout(() => fail("timeout"), VOICE_SESSION_LIMITS.idleTimeoutMs);
    adapter = opened;
    phase = "streaming";
    send({ type: "ready" });
  }

  async function receive(data: string | Uint8Array) {
    if (lifetime.signal.aborted) return;
    if (typeof data !== "string" || !acceptFrame() || !isDictationStreamFrameWithinLimit(data)) {
      fail("invalid_frame");
      return;
    }
    let decoded: unknown;
    try { decoded = JSON.parse(data); }
    catch (error: unknown) {
      if (error instanceof SyntaxError) { fail("invalid_frame"); return; }
      throw error;
    }
    const frame = DictationClientFrameSchema.safeParse(decoded);
    if (!frame.success) { fail("invalid_frame"); return; }
    try {
      switch (frame.data.type) {
        case "start":
          if (phase !== "awaiting_start") { fail("invalid_frame"); return; }
          await begin();
          return;
        case "audio":
          if (!adapter || phase !== "streaming" || frame.data.seq <= inboundSeq || Buffer.from(frame.data.data, "base64").length % 2 !== 0) {
            fail("invalid_frame");
            return;
          }
          inboundSeq = frame.data.seq;
          deadline.refresh();
          adapter.sendAudio(frame.data.data);
          return;
        case "finish":
          if (!adapter || phase !== "streaming") { fail("invalid_frame"); return; }
          phase = "finishing";
          clearTimeout(deadline);
          deadline = setTimeout(() => fail("timeout"), FINISH_TIMEOUT_MS);
          await adapter.finish();
          end(finalized.size ? "finished" : "no_speech");
          return;
        case "cancel":
          end("cancelled");
          return;
      }
    } catch (error: unknown) {
      if (lifetime.signal.aborted) return;
      console.warn("[gateway-speech] dictation adapter failed", error instanceof Error ? error.name : "UnknownError");
      fail("provider_unavailable");
    }
  }

  claim.signal.addEventListener("abort", onClaimEnd, { once: true });
  if (claim.signal.aborted) onClaimEnd();
  return { receive, disconnect: () => end() };
}
