"use client";

import { useState } from "react";
import { createFetchVoicePreferencesClient, VoiceSettingsSection } from "@matrix-os/ui/voice-settings";
import { getGatewayUrl } from "@/lib/gateway";

/** Settings · Voice on Web Desktop and Web Canvas. */
export function ShellVoiceSettings() {
  const [client] = useState(() => createFetchVoicePreferencesClient({ baseUrl: getGatewayUrl() }));
  const [platform] = useState<"mac" | "other">(() => (typeof navigator !== "undefined" && /Mac/i.test(navigator.platform) ? "mac" : "other"));
  return <div className="p-6"><VoiceSettingsSection client={client} platform={platform} surface="web" /></div>;
}
