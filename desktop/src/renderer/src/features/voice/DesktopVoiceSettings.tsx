import { useMemo } from "react";
import { Mic } from "lucide-react";
import { VoiceSettingsSection, type VoicePreferencesClient } from "@matrix-os/ui/voice-settings";
import { useConnection } from "../../stores/connection";
import { createDesktopVoicePreferencesClient } from "./desktop-voice-preferences-client";
import { useDesktopMatrixAgentEnabled } from "../matrix-agent/use-desktop-matrix-agent-enabled";

export function VoiceSettingsIcon() {
  return <Mic size={15} aria-hidden="true" />;
}

export function useVoiceSettingsVisible(): boolean {
  return useDesktopMatrixAgentEnabled();
}

const platform = /Mac/i.test(navigator.platform) ? "mac" : "other";

/** Settings · Voice on Electron Desktop. */
export default function DesktopVoiceSettings() {
  const api = useConnection((state) => state.api);
  const client = useMemo<VoicePreferencesClient | null>(() => (api ? createDesktopVoicePreferencesClient(api) : null), [api]);
  if (!client) return <p role="status">Connect to your computer to change voice settings.</p>;
  return <VoiceSettingsSection client={client} platform={platform} surface="electron" />;
}
