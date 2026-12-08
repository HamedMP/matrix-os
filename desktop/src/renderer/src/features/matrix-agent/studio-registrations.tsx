import { useEffect, type ReactNode } from "react";
import { Rabbit } from "lucide-react";
import { MatrixAgentPanel, matrixAgentStore, matrixAgentStudioCommands } from "@matrix-os/ui/matrix-agent";
import { registerRightPanelTab, registerStudioCommand, type StudioHost } from "@matrix-os/ui/studio";
import { openProviderSettings } from "../settings/open-provider-settings";
import { registerDesktopVoiceSettingsPage } from "../voice/voice-settings-page";
import { desktopMatrixAgentPort } from "./desktop-matrix-agent-port";

/** OV-6: the same agent, store and draft as the overlay, docked in Studio's right panel. */
function StudioMatrixAgentPanel({ onboardingContent }: { onboardingContent?: ReactNode }) {
  useEffect(() => {
    matrixAgentStore.open({ surface: "panel" });
    return () => {
      // Leaving the panel hands the agent back to the overlay host, closed, draft kept.
      if (matrixAgentStore.getSnapshot().surface === "panel") { matrixAgentStore.close(); matrixAgentStore.setSurface("overlay"); }
    };
  }, []);
  return <MatrixAgentPanel port={desktopMatrixAgentPort} onboardingContent={onboardingContent} onChangeModel={openProviderSettings} />;
}

const platform = /Mac/i.test(navigator.platform) ? "mac" : "other";

/** WS-14 Studio registrations for Electron (program D12/D13). */
export function registerVoiceStudio(_host: StudioHost, onboardingContent?: ReactNode): void {
  registerRightPanelTab({ id: "ws14.matrix-agent", label: "Matrix", icon: Rabbit, component: () => <StudioMatrixAgentPanel onboardingContent={onboardingContent} />, order: 10, flag: "studio_v2_voice" });
  for (const command of matrixAgentStudioCommands(platform)) registerStudioCommand(command);
  registerDesktopVoiceSettingsPage();
}
