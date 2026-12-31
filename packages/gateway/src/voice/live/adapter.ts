import type { VoiceAudioLocalitySchema, VoicePersonaId, VoiceServerEvent } from "@matrix-os/contracts/voice-session";
import type { z } from "zod/v4";

/** What an adapter reports to the session host; the host stamps epoch and seq. */
export type VoiceAdapterEmit = (event: VoiceServerEvent) => void;

export interface VoiceMediaAdapterSession {
  /** Base64 PCM16 at the negotiated input rate. */
  sendAudio(data: string): void;
  /** Push-to-talk boundary. */
  setCapture(state: "started" | "stopped"): void;
  sendText(text: string): void;
  interrupt(responseId: string, playedThroughMs: number): void;
  /** Speaks a server-side line (HR-3 `say`); never reachable from a client frame. */
  say(text: string): void;
  close(): void;
}

/**
 * The provider seam (TK-10). Platform policy chooses the adapter for each new
 * session; a running session keeps its adapter. Provider names never leave the
 * gateway: frames carry only the contract types.
 */
export interface VoiceMediaAdapter {
  id: "mock" | "gemini_live" | "openai_realtime";
  audioLocality: z.infer<typeof VoiceAudioLocalitySchema>;
  supportsSpeed: boolean;
  outputSampleRateHz: 16_000 | 24_000;
  connect(options: {
    persona: VoicePersonaId;
    locale?: string;
    turnMode: "hands_free" | "push_to_talk";
    /**
     * The owner's "Interrupt by speaking" choice (TK-5). Off: speech heard during a
     * reply must not cut it short; `interrupt` (a tap or the shortcut) still does.
     */
    interruptBySpeaking: boolean;
    emit: VoiceAdapterEmit;
    signal: AbortSignal;
  }): Promise<VoiceMediaAdapterSession>;
}
