/**
 * Electron Desktop's Studio registration host (spec 2781 R12, program D12). Imported once from App.tsx
 * before the first render. Each workstream adds ONE import line below for its own registration module;
 * the module exports `register<Name>Studio(host: StudioHost)` and is called below with the shared host
 * (`host.openTab(ref)`, `host.openSettings(pageId)`; program D13).
 */
import { createElement } from "react";
import { OnboardingChatSlot } from "@matrix-os/ui";
import { registerChatMemoryStudio } from "./memory/register-chat-memory-studio";
import { registerDesktopSourceControlStudio } from "./source-control/register-source-control-studio";
import { registerStudioBuiltins, studioHost } from "@matrix-os/ui/studio";
import { desktopVoiceSettingsPage } from "./voice/voice-settings-page"; // WS-14 Settings · Voice (LC-11)
import { registerStudioCommand } from "@matrix-os/ui/studio";
import { registerApiStudioCommands } from "@matrix-os/ui/studio-commands"; // WS-2 ⌘K commands
import { createDesktopApiCommandHost } from "../lib/api-command-host"; // WS-2
import { registerDiscoveryVoiceSurface } from "@matrix-os/ui/discovery"; // WS-12 registry (D23)
import DesktopDiscoveryVoiceSurface from "./voice/DesktopDiscoveryVoiceSurface"; // WS-14
import { registerNativeTabPathAdapter } from "./desktop-shell/native-os-view-persistence"; // WS-9 b6a9a3c3c0
import { studioNativeTabPathAdapter } from "./studio/studio-native-path-adapter"; // WS-3 36d43458de
import { studioSharedNativeTabPathAdapter } from "./studio/studio-shared-path-adapter"; // ENG-767
import { registerSettingsPage } from "@matrix-os/ui/settings";
import { registerTerminalSettings } from "@matrix-os/ui/terminal-appearance"; // WS-1 Settings → Terminal (request ws1-settings-terminal-page)
import { desktopAppearanceRequest } from "./terminal/desktop-account-appearance";
import { resolvedAppearanceMode } from "../stores/appearance";
import { desktopAgentsSource } from "./agents/shared";
import { useConnection } from "../stores/connection";
import { registerAgentsStudio } from "./agents/studio-registrations";
import { registerVoiceStudio } from "./matrix-agent/studio-registrations";
import { bindDesktopStudioHost } from "./studio/desktop-studio-host";
import { useStudioShell } from "../stores/studio/studio-shell"; // WS-3 openRightPanel (WS-14 voice dock)
import { registerRabbitsDesktopStudio } from "./rabbits/rabbits-registrations"; // WS-6
import { registerBrainStudio } from "./brain/brain-registrations";
import { registerStoreStudio } from "./store/store-studio-registrations";
import { registerTeamStudio } from "./organization/team-studio"; // WS-11 Team
import { registerOfficeResearchStudio } from "./office/research-registrations"; // WS-10 Research (38.7)
import { registerDiscoveryDesktopStudio } from "./discovery/discovery-studio";
import { registerSchedulesDesktopStudio } from "./schedules/schedules-studio"; // WS-12 Schedules + Tasks (3e)
import { registerDesktopStudioBuiltins } from "./studio/desktop-studio-builtins";
import { registerDesktopRightPanelTabs } from "./files/studio-right-panel"; // WS-3 + WS-9 right panel
import { registerDesktopFilesNewFolder } from "./files/studio-new-folder"; // WS-9 L7.1 New folder
import "@matrix-os/ui/studio-section.css"; // Studio v2 section skeletons
import "@matrix-os/ui/academy.css"; // WS-18 Academy
import { bindBrowserRunNavigation, registerBrowserRunsStudioWhenEnabled } from "@matrix-os/ui/browser-runs"; // WS-9 agent browser use
import { desktopBrowserRunNavigation } from "./chat/use-browser-runs-binding"; // WS-9 Take control → native Browser
import { desktopRegistryFlagLookup } from "./studio/use-desktop-studio-flags";
import { registerAcademyDesktopStudio } from "./academy/academy-studio"; // WS-18 Academy
import { registerComputeOnboardingStudio } from "@matrix-os/ui/compute-onboarding"; // spec 2798 compute nodes
import { registerSetupImportStudio } from "@matrix-os/ui/setup-import"; // spec 2798 setup import
import "@matrix-os/ui/mission-control.css"; // 85 · Swarm mission control
import { registerMissionControlStudio, setMissionClientResolver } from "@matrix-os/ui/mission-control"; // WS-4 mission control
import { createAgentsMissionClient, createMissionHumanTransport } from "@matrix-os/client";
import { electronFetch, matrixClientFor } from "../lib/matrix-client";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import "@matrix-os/ui/browser-runs.css";
import "./compute/bind-compute-clients"; // spec 2798 gateway clients

const host = studioHost.host;
registerStudioBuiltins();
bindDesktopStudioHost({
  openRightPanel: (tab) => {
    const { layout, setLayout } = useStudioShell.getState();
    setLayout({ rightPanel: { ...layout.rightPanel, open: true, tab } });
  },
});
registerDesktopStudioBuiltins();

// ── Workstream registrations: add your import at the top and one call here, e.g. ──
// registerBrainStudio(host);
registerAgentsStudio(host);
registerRabbitsDesktopStudio(host); // WS-6
registerDiscoveryDesktopStudio(host);
registerSchedulesDesktopStudio(host); // WS-12 Schedules (3e.1-3e.4) + Tasks (3e.5)
registerVoiceStudio(host, createElement(OnboardingChatSlot));
registerChatMemoryStudio(host);
registerDesktopSourceControlStudio(host);
void host;
registerBrainStudio(host);
registerStoreStudio(host);
registerTeamStudio(host); // WS-11 Team
registerBrowserRunsStudioWhenEnabled(host, desktopRegistryFlagLookup()); // WS-9 agent browser use, behind all 3 flags
registerMissionControlStudio(host); // WS-4 mission control
registerDesktopRightPanelTabs(); // WS-3 + WS-9 right panel: Files, Search, Browser preview
registerDesktopFilesNewFolder(); // WS-9 L7.1 New… › New folder (opens the native Files tab)
registerAcademyDesktopStudio(host); // WS-18 Academy
registerComputeOnboardingStudio(host); // spec 2798 compute nodes
registerSetupImportStudio(host); // spec 2798 setup import
// The signed-in computer's client, re-resolved on sign-in, reconnect and computer switch (useConnection notifies).
const missionComputer = () => desktopAgentsSource.rowFor(useConnection.getState().runtimeSlot);
setMissionClientResolver((computerId) => {
  const api = useConnection.getState().api;
  return api && computerId === STUDIO_LOCAL_COMPUTER_ID ? createAgentsMissionClient(matrixClientFor(api), createMissionHumanTransport({ fetch: electronFetch(api) }), missionComputer) : null;
}, (onChange) => useConnection.subscribe(onChange));
// WS-9 browser-run routes for every view; Take control opens the native Browser on the run (use-browser-runs-binding).
bindBrowserRunNavigation(desktopBrowserRunNavigation);
registerOfficeResearchStudio(host); // WS-10 Research (38.7)
// ── Workstream registrations (one line each, alphabetical by workstream) ──
// ws16 growth: DesktopStudioRoot registers it with the platform client for the signed-in owner and selected computer.
registerTerminalSettings(registerSettingsPage, { // WS-1
  request: (path, init) => {
    const api = useConnection.getState().api;
    return api ? desktopAppearanceRequest(api)(path, init) : Promise.resolve(new Response(JSON.stringify({ error: "unavailable" }), { status: 503 }));
  },
  mode: resolvedAppearanceMode,
});
registerNativeTabPathAdapter(studioNativeTabPathAdapter); // WS-9 registry + WS-3 adapter (#4137)
registerNativeTabPathAdapter(studioSharedNativeTabPathAdapter); // ENG-767: shared tabs restore with their exact ref
registerDiscoveryVoiceSurface(DesktopDiscoveryVoiceSurface); // D23: WS-14 voice surface into WS-12 Discover
registerApiStudioCommands(registerStudioCommand, createDesktopApiCommandHost(studioHost.host)); // WS-2 ⌘K commands (94b4e79958)
registerSettingsPage(desktopVoiceSettingsPage); // WS-14 Settings · Voice via WS-15 registry
