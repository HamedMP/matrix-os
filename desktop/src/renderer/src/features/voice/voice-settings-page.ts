import { Mic } from "lucide-react";
import { registerSettingsPage, voiceSettingsPage } from "@matrix-os/ui/voice-settings";

/** Settings · Voice for Electron Desktop, as a Settings frame page (LC-11). */
export const desktopVoiceSettingsPage = voiceSettingsPage({
  icon: Mic,
  load: async () => (await import("./DesktopVoiceSettings")).default,
});

/** Called once at startup by the Studio host; returns the unregister. */
export function registerDesktopVoiceSettingsPage(): () => void {
  return registerSettingsPage(desktopVoiceSettingsPage);
}
