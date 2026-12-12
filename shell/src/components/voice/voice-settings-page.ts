import { registerSettingsPage, voiceSettingsPage } from "@matrix-os/ui/voice-settings";
import { MicIcon } from "@/lib/hugeicons";

/** Settings · Voice for Web Desktop and Web Canvas, as a Settings frame page (LC-11). */
export const shellVoiceSettingsPage = voiceSettingsPage({
  icon: MicIcon,
  load: async () => (await import("./ShellVoiceSettings")).ShellVoiceSettings,
});

/** Called once at shell start by the Studio host; returns the unregister. */
export function registerShellVoiceSettingsPage(): () => void {
  return registerSettingsPage(shellVoiceSettingsPage);
}
