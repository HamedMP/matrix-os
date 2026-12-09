import { registerShellVoiceSettingsPage } from "../voice/voice-settings-page";
import { matrixAgentStudioCommands } from "@matrix-os/ui/matrix-agent";
import { registerStudioCommand, type StudioHost } from "@matrix-os/ui/studio";

/**
 * WS-14 Studio registrations for Web (program D12/D13): the ⌘K commands. The docked
 * side panel registers on Electron; Web Studio's right panel arrives with WS-3 A4.
 */
export function registerVoiceStudio(_host: StudioHost): void {
  const platform = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform) ? "mac" : "other";
  for (const command of matrixAgentStudioCommands(platform)) registerStudioCommand(command);
  registerShellVoiceSettingsPage();
}
