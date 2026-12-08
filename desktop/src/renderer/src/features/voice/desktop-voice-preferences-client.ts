import { VoicePreferencesSchema } from "@matrix-os/contracts/voice-preferences";
import type { VoicePreferencesClient } from "@matrix-os/ui/voice-settings";
import type { ApiClient } from "../../lib/api";
import { AppError } from "../../../../shared/app-error";

// swarm-stub: `client.voice.preferences` from WS-2, through the Electron API client.
export function createDesktopVoicePreferencesClient(api: ApiClient): VoicePreferencesClient {
  return {
    get: async () => VoicePreferencesSchema.parse(await api.get("/api/voice/preferences")),
    async update(patch, revision) {
      try {
        const saved = await api.patch("/api/voice/preferences", patch, { headers: { "If-Match": String(revision) } });
        return { status: "saved", preferences: VoicePreferencesSchema.parse(saved) };
      } catch (error: unknown) {
        if (error instanceof AppError && error.httpStatus === 409) {
          // The other device's copy, for "Use theirs".
          return { status: "conflict", current: VoicePreferencesSchema.parse(await api.get("/api/voice/preferences")) };
        }
        console.warn("[voice-settings] save failed:", error instanceof Error ? error.name : typeof error);
        return { status: "failed" };
      }
    },
  };
}
