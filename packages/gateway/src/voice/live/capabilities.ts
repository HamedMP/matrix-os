import { VOICE_PERSONAS, VOICE_SESSION_CONTRACT_VERSION, VOICE_SESSION_LIMITS, VoiceCapabilitiesSchema, type VoiceCapabilities } from "@matrix-os/contracts/voice-session";
import type { VoiceMediaAdapter } from "./adapter.js";

export type TalkUnavailableReason = NonNullable<VoiceCapabilities["talk"]["reason"]>;

export function voiceCapabilities(adapter: VoiceMediaAdapter | null, unavailable: TalkUnavailableReason = "provider_unavailable"): VoiceCapabilities {
  return VoiceCapabilitiesSchema.parse({
    contractVersion: VOICE_SESSION_CONTRACT_VERSION,
    talk: {
      status: adapter ? "available" : "unavailable",
      ...(adapter ? {} : { reason: unavailable }),
      personas: VOICE_PERSONAS.map((persona) => ({ ...persona })),
      supportsSpeed: adapter?.supportsSpeed ?? false,
      maxSessionMs: VOICE_SESSION_LIMITS.maxSessionMs,
    },
    dictation: { cloudLive: false },
    audioLocalityDefault: "cloud",
  });
}
