import { useMemo } from "react";
import { VoiceSettingsSection, type VoicePreferencesClient } from "@matrix-os/ui/voice-settings";
import { useConnection } from "../../stores/connection";
import { createDesktopVoicePreferencesClient } from "./desktop-voice-preferences-client";

const platform = /Mac/i.test(navigator.platform) ? "mac" : "other";

/** Settings · Voice on Electron Desktop. */
export default function DesktopVoiceSettings() {
  const api = useConnection((state) => state.api);
  const authGeneration = useConnection((state) => state.authGeneration);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const client = useMemo<VoicePreferencesClient | null>(
    () => (api ? createDesktopVoicePreferencesClient(api, { authGeneration, runtimeSlot }) : null),
    [api, authGeneration, runtimeSlot],
  );
  if (!client) return <p role="status">Connect to your computer to change voice settings.</p>;
  return <VoiceSettingsSection client={client} platform={platform} surface="electron" />;
}
