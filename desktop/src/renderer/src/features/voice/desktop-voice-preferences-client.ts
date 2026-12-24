import { VoicePreferencesSchema } from "@matrix-os/contracts/voice-preferences";
import type { VoicePreferencesClient } from "@matrix-os/ui/voice-settings";
import type { ApiClient } from "../../lib/api";
import type { DesktopRequestSession } from "../../../../shared/request-session";
import { AppError } from "../../../../shared/app-error";
import { captureRuntimeGeneration, isCurrentRuntimeGeneration } from "../../stores/runtime-generation";

// swarm-stub: `client.voice.preferences` from WS-2, through the Electron API client.
// The API client resolves the runtime and bearer at request time, so this client is bound to
// the account/computer generation it was created in: after a switch it sends nothing and
// discards any answer that settles late, so one computer's settings never land on another.
export function createDesktopVoicePreferencesClient(base: ApiClient, session?: DesktopRequestSession): VoicePreferencesClient {
  // Bound to the session it was created in: the trusted core cancels its requests once another
  // account or computer is selected, even if the bearer changes before a request leaves.
  const api = session ? base.forSession(session) : base;
  const generation = captureRuntimeGeneration();
  const current = () => isCurrentRuntimeGeneration(generation);
  return {
    scope: `electron-runtime:${generation}`,
    async get() {
      if (!current()) throw new Error("voice preferences client is stale");
      const preferences = VoicePreferencesSchema.parse(await api.get("/api/voice/preferences"));
      if (!current()) throw new Error("voice preferences client is stale");
      return preferences;
    },
    async update(patch, revision) {
      if (!current()) return { status: "failed" };
      try {
        const saved = await api.patch("/api/voice/preferences", patch, { headers: { "If-Match": String(revision) } });
        if (!current()) return { status: "failed" };
        return { status: "saved", preferences: VoicePreferencesSchema.parse(saved) };
      } catch (error: unknown) {
        if (!current()) return { status: "failed" };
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
