import { useMemo } from "react";
import { Mic } from "lucide-react";
import { VoicePreferencesSchema } from "@matrix-os/contracts/voice-preferences";
import { VoiceSettingsSection, type VoicePreferencesClient } from "@matrix-os/ui/voice-settings";
import { useConnection } from "../../stores/connection";
import { AppError } from "../../../../shared/app-error";
import { useDesktopMatrixAgentEnabled } from "../matrix-agent/use-desktop-matrix-agent-enabled";

export function VoiceSettingsIcon() {
  return <Mic size={15} aria-hidden="true" />;
}

export function useVoiceSettingsVisible(): boolean {
  return useDesktopMatrixAgentEnabled();
}

const platform = /Mac/i.test(navigator.platform) ? "mac" : "other";

// swarm-stub: `client.voice.preferences` from WS-2, through the Electron API client.
/** Settings · Voice on Electron Desktop. */
export default function DesktopVoiceSettings() {
  const api = useConnection((state) => state.api);
  const client = useMemo<VoicePreferencesClient | null>(() => (api ? {
    get: async () => VoicePreferencesSchema.parse(await api.get("/api/voice/preferences")),
    async update(patch, revision) {
      try {
        const saved = await api.patch("/api/voice/preferences", patch, { headers: { "If-Match": String(revision) } });
        return { status: "saved", preferences: VoicePreferencesSchema.parse(saved) };
      } catch (error: unknown) {
        if (error instanceof AppError && error.httpStatus === 409) {
          // The 409 body carries the other device's copy; reload it to show "Use theirs".
          return { status: "conflict", current: VoicePreferencesSchema.parse(await api.get("/api/voice/preferences")) };
        }
        console.warn("[voice-settings] save failed:", error instanceof Error ? error.name : typeof error);
        return { status: "failed" };
      }
    },
  } : null), [api]);
  if (!client) return <p role="status">Connect to your computer to change voice settings.</p>;
  return <VoiceSettingsSection client={client} platform={platform} surface="electron" />;
}
