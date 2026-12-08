import { randomUUID } from "node:crypto";
import { VOICE_SESSION_LIMITS, type VoicePersonaId } from "@matrix-os/contracts/voice-session";
import { createGeminiLiveClient, GEMINI_SPEECH_SILENCE_MS, type GeminiEvent, type GeminiLiveClient, type GeminiLiveConnection, type GeminiSetupOverrides } from "../../../onboarding/gemini-live.js";
import type { VoiceAdapterEmit, VoiceMediaAdapter, VoiceMediaAdapterSession } from "../adapter.js";
import { isVoicedPcm16 } from "../energy.js";
import { geminiLanguageInstruction, geminiModelTakesLanguageCode, geminiSpeechLanguage } from "./gemini-language.js";

/** Gemini Live returns 24 kHz PCM16. */
const OUTPUT_RATE = 24_000;
const INPUT_TRANSCRIPT_QUIET_MS = 250;
const INPUT_TRANSCRIPT_MAX_WAIT_MS = 1_000;
export const DEFAULT_GEMINI_TALK_MODEL = "gemini-3.1-flash-live-preview";

/**
 * Persona → provider voice. On a managed runtime platform policy owns this map (B2);
 * a self-hosted runtime with the owner's own key uses this local copy.
 */
const PERSONA_VOICES: Record<VoicePersonaId, string> = { juniper: "Aoede", sage: "Kore", ember: "Zephyr", atlas: "Charon" };

export const TALK_SYSTEM_INSTRUCTION = `You are Matrix, the owner's AI companion inside Matrix OS. You are talking out loud.
Keep replies short and natural: one to three sentences, like a person in conversation. Never read out lists, code or URLs.
If asked to do something on their computers, say what you would do and that you will ask before anything risky; you cannot act from voice yet.
Never claim you did something you did not do.`;

function id(prefix: string): string {
  return `${prefix}${randomUUID().replaceAll("-", "")}`;
}

/** Splits provider audio so every frame fits the contract's per-frame limit. */
export function splitBase64Pcm(data: string, maxBytes = VOICE_SESSION_LIMITS.maxAudioFrameBytes): string[] {
  const bytes = Buffer.from(data, "base64");
  const even = maxBytes - (maxBytes % 2);
  const out: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += even) out.push(bytes.subarray(offset, offset + even).toString("base64"));
  return out;
}

export function createGeminiVoiceAdapter({ connection, model = DEFAULT_GEMINI_TALK_MODEL, createClient = createGeminiLiveClient }: {
  connection: GeminiLiveConnection;
  model?: string;
  createClient?: (connection: GeminiLiveConnection, model: string, overrides?: GeminiSetupOverrides) => GeminiLiveClient;
}): VoiceMediaAdapter {
  return {
    id: "gemini_live",
    audioLocality: "cloud",
    supportsSpeed: false,
    outputSampleRateHz: OUTPUT_RATE,
    async connect({ persona, emit, signal, turnMode, locale, interruptBySpeaking }) {
      // The saved speech language travels in the setup message only: never a URL, a header or a log line.
      const language = geminiSpeechLanguage(locale);
      const client = createClient(connection, model, {
        systemInstruction: language ? `${TALK_SYSTEM_INSTRUCTION}\n${geminiLanguageInstruction(language)}` : TALK_SYSTEM_INSTRUCTION,
        tools: [], voiceName: PERSONA_VOICES[persona], manualActivity: turnMode === "push_to_talk", recordTranscript: false,
        // Named every time: the provider's default interrupts a reply on any speech it hears (TK-5).
        // A push-to-talk hold is the owner's explicit act, so it interrupts whatever the choice.
        activityHandling: interruptBySpeaking || turnMode === "push_to_talk" ? "START_OF_ACTIVITY_INTERRUPTS" : "NO_INTERRUPTION",
        ...(language && geminiModelTakesLanguageCode(model) ? { languageCode: language.code } : {}),
      });
      const session = bindGeminiSession(client, emit, turnMode);
      const onAbort = () => session.close();
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        await client.connect();
      } catch (error: unknown) {
        session.close();
        // The host logs a coarse class; the provider's message never leaves the gateway.
        throw new Error("voice provider connect failed", { cause: error });
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
      if (signal.aborted) { session.close(); throw new Error("voice provider connect aborted"); }
      emit({ type: "state", state: "listening" });
      return session;
    },
  };
}

/** Maps Gemini Live events onto voice-session events; exported for the adapter conformance tests. */
export function bindGeminiSession(client: GeminiLiveClient, emit: VoiceAdapterEmit, turnMode: "hands_free" | "push_to_talk" = "hands_free"): VoiceMediaAdapterSession {
  let closed = false;
  // Push-to-talk: audio reaches the provider only while the owner holds the key.
  let capturing = turnMode === "hands_free";
  // After a tap or shortcut interrupt, the rest of that reply is dropped until the provider ends it.
  let discarding = false;
  let turnId = id("vturn_");
  let heard = "";
  let transcriptQuietTimer: ReturnType<typeof setTimeout> | undefined;
  let transcriptDeadline: ReturnType<typeof setTimeout> | undefined;
  // A provider interruption closed the owner's previous turn; the interrupted reply's own end follows it.
  let interruptedReplyEnding = false;
  let responseId: string | null = null;
  let awaitingReply = false;
  let speechEndTimer: ReturnType<typeof setTimeout> | undefined;
  let spoken = "";

  const clearTranscriptTimers = () => {
    clearTimeout(transcriptQuietTimer);
    clearTimeout(transcriptDeadline);
    transcriptQuietTimer = undefined;
    transcriptDeadline = undefined;
  };
  const finishHeard = () => {
    clearTranscriptTimers();
    const text = heard.trim();
    heard = "";
    if (!text) return;
    const finishedTurnId = turnId;
    turnId = id("vturn_");
    emit({ type: "transcript.final", turnId: finishedTurnId, text });
  };
  const waitForTranscriptQuiet = () => {
    clearTimeout(transcriptQuietTimer);
    transcriptQuietTimer = setTimeout(finishHeard, INPUT_TRANSCRIPT_QUIET_MS);
  };
  const startThinking = () => {
    awaitingReply = true;
    emit({ type: "state", state: "thinking" });
  };
  const stopThinking = () => {
    awaitingReply = false;
    emit({ type: "state", state: "listening" });
  };
  const ensureResponse = (): string => {
    if (responseId && !awaitingReply) return responseId;
    if (!responseId) {
      responseId = id("vresp_");
      spoken = "";
    }
    awaitingReply = false;
    clearTimeout(speechEndTimer);
    emit({ type: "state", state: "speaking" });
    return responseId;
  };
  const endResponse = () => {
    if (!responseId) return;
    emit({ type: "response.segment", responseId, text: "", final: true });
    responseId = null;
    // Completing a reply already in progress cannot settle a newer input turn.
    if (!awaitingReply) stopThinking();
  };

  const handlers: Record<string, (event: unknown) => void> = {
    input_transcript: (event) => {
      const text = (event as Extract<GeminiEvent, { type: "input_transcript" }>).text;
      if (typeof text !== "string" || !text) return;
      const limit = VOICE_SESSION_LIMITS.maxTranscriptChars;
      heard = (heard + text.slice(-limit)).slice(-limit);
      if (transcriptDeadline) waitForTranscriptQuiet();
      emit({ type: "transcript.provisional", turnId, text: heard.trim() });
    },
    audio: (event) => {
      if (discarding) return;
      const current = ensureResponse();
      for (const data of splitBase64Pcm((event as Extract<GeminiEvent, { type: "audio" }>).data)) emit({ type: "response.audio", responseId: current, data });
    },
    output_transcript: (event) => {
      const text = (event as Extract<GeminiEvent, { type: "output_transcript" }>).text;
      if (!text || discarding) return;
      const current = ensureResponse();
      if (spoken.length + text.length > VOICE_SESSION_LIMITS.maxTranscriptChars) return;
      spoken += text;
      emit({ type: "response.segment", responseId: current, text, final: false });
    },
    turn_complete: () => {
      discarding = false;
      // The end of an interrupted reply is not the end of what the owner is saying now.
      if (interruptedReplyEnding) interruptedReplyEnding = false;
      else if (!transcriptDeadline) {
        // Input transcription can arrive even after the whole reply. Wait for
        // input to settle, with a fixed deadline even if new pieces keep coming.
        transcriptDeadline = setTimeout(finishHeard, INPUT_TRANSCRIPT_MAX_WAIT_MS);
        waitForTranscriptQuiet();
      }
      endResponse();
    },
    interrupted: () => {
      discarding = false;
      finishHeard();
      interruptedReplyEnding = true;
      if (responseId) emit({ type: "interrupted", responseId });
      responseId = null;
      stopThinking();
    },
    error: () => { if (!closed) emit({ type: "error", code: "provider_unavailable", retryable: true }); },
    disconnected: () => { if (!closed) emit({ type: "error", code: "provider_unavailable", retryable: true }); },
  };
  for (const [name, handler] of Object.entries(handlers)) client.on(name, handler);
  // Kept until the socket is gone: an EventEmitter "error" with no listener would throw.
  const lastError = (error: unknown) => console.warn("[voice] provider socket error after close:", error instanceof Error ? error.name : typeof error);

  return {
    sendAudio(data) {
      if (closed || !capturing) return;
      if (turnMode === "hands_free" && isVoicedPcm16(data)) {
        // Start the watchdog even if the provider sends no events. Gemini still owns
        // audio turn detection; this local silence window only drives the UI.
        clearTimeout(speechEndTimer);
        speechEndTimer = setTimeout(() => {
          if (!responseId && !awaitingReply) startThinking();
        }, GEMINI_SPEECH_SILENCE_MS);
      }
      client.sendAudio(data);
    },
    setCapture(state) {
      if (closed) return;
      if (turnMode === "hands_free") {
        if (state === "stopped") {
          clearTimeout(speechEndTimer);
          awaitingReply = false;
        }
        return;
      }
      if ((state === "started") === capturing) return;
      capturing = state === "started";
      // Gemini's own turn detection is off in push-to-talk: the hold is the turn, and only the release ends it.
      // Input transcription can continue after release; a new hold starts a separate turn.
      if (capturing) { finishHeard(); client.sendActivityStart?.(); }
      else {
        startThinking();
        client.sendActivityEnd?.();
      }
    },
    sendText(text) {
      if (closed) return;
      clearTimeout(speechEndTimer);
      emit({ type: "transcript.final", turnId: id("vturn_"), text });
      startThinking();
      client.sendText(text);
    },
    interrupt() {
      if (closed) return;
      // The client already stopped playback; drop the rest of this reply until Gemini ends it.
      if (responseId) { emit({ type: "interrupted", responseId }); discarding = true; }
      responseId = null;
      clearTimeout(speechEndTimer);
      stopThinking();
    },
    say(text) {
      if (!closed) client.sendText(`Say this to the user, in your own voice and nothing else: ${text}`);
    },
    close() {
      if (closed) return;
      closed = true;
      clearTranscriptTimers();
      clearTimeout(speechEndTimer);
      for (const [name, handler] of Object.entries(handlers)) client.off(name, handler);
      client.on("error", lastError);
      client.close();
    },
  };
}
