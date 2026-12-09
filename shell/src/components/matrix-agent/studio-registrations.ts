import { Rabbit } from "lucide-react";
import { matrixAgentStudioCommands, STUDIO_VOICE_FLAG } from "@matrix-os/ui/matrix-agent";
import { isMacPlatform, registerRightPanelTab, registerStudioCommand, type StudioHost } from "@matrix-os/ui/studio";
import { registerShellVoiceSettingsPage } from "../voice/voice-settings-page";
import { DOCK_COMMAND, requestWebAgentPanel, ShellMatrixAgentPanelSlot, WEB_AGENT_PANEL } from "./ShellMatrixAgentPanel";

/** A Studio host from before the right-panel capability can still open the overlay and Talk. */
export function registerVoiceStudio(host: StudioHost & { openRightPanel?: (tabId: string) => void }): void {
  const openPanel = host.openRightPanel?.bind(host);
  if (openPanel) {
    registerRightPanelTab({ id: WEB_AGENT_PANEL, label: "Matrix", icon: Rabbit, component: ShellMatrixAgentPanelSlot, flag: STUDIO_VOICE_FLAG });
  }
  for (const command of matrixAgentStudioCommands(isMacPlatform() ? "mac" : "other")) {
    if (command.id !== DOCK_COMMAND) registerStudioCommand(command);
    else if (openPanel) registerStudioCommand({ ...command, run: () => requestWebAgentPanel(openPanel) });
  }
  registerShellVoiceSettingsPage();
}
