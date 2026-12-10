/**
 * Web Desktop / Web Canvas Studio registration host (spec 2781 R12, program D12). Imported once from
 * app/providers.tsx before the first render. Each workstream adds ONE import line below for its own
 * registration module, which exports `register<Name>Studio(host: StudioHost)`, called below with the
 * shared host (`host.openTab(ref)`, `host.openSettings(pageId)`; program D13).
 */
import { registerChatMemoryStudio } from "@/components/memory/register-chat-memory-studio";
import { registerWebSourceControlStudio } from "@/components/source-control/register-source-control-studio";
import { registerStudioCommand } from "@matrix-os/ui/studio";
import { registerApiStudioCommands } from "@matrix-os/ui/studio-commands"; // WS-2 ⌘K commands
import { createShellApiCommandHost } from "@/lib/api-command-host"; // WS-2
import { registerDiscoveryVoiceSurface } from "@matrix-os/ui/discovery"; // WS-12 registry (D23)
import { ShellDiscoveryVoiceSurface } from "@/components/voice/ShellDiscoveryVoiceSurface"; // WS-14
import { registerSettingsPage } from "@matrix-os/ui/settings";
import { shellVoiceSettingsPage } from "@/components/voice/voice-settings-page"; // WS-14 Settings · Voice (LC-11)
import { registerTerminalSettings } from "@matrix-os/ui/terminal-appearance"; // WS-1 Settings → Terminal (request ws1-settings-terminal-page)
import { getGatewayUrl } from "@/lib/gateway";
import { registerAgentsStudio } from "@/components/agents/studio-registrations";
import { registerRabbitsWebStudio } from "@/components/rabbits/rabbits-registrations"; // WS-6
import { registerBrainStudio } from "@/components/brain/brain-registrations";
import { registerStoreStudio } from "@/components/store/store-studio-registrations";
import { registerTeamStudio } from "@/components/organization/team-studio"; // WS-11 Team
import { registerDiscoveryWebStudio } from "@/components/discovery/discovery-studio";
import { registerSchedulesWebStudio } from "@/components/schedules/schedules-studio"; // WS-12 Schedules + Tasks (3e)
import { registerVoiceStudio } from "../matrix-agent/studio-registrations";
import { registerWebRightPanelTabs } from "./web-right-panel"; // WS-3 + WS-9 right panel
import { registerFilesNewFolderAction } from "@matrix-os/ui/files-explorer"; // WS-9 L7.1 New folder
import { toast } from "sonner";
import "@matrix-os/ui/studio-section.css"; // Studio v2 section skeletons
import "@matrix-os/ui/academy.css"; // WS-18 Academy
import { registerBrowserRunsStudioWhenEnabled } from "@matrix-os/ui/browser-runs"; // WS-9 agent browser use
import { shellRegistryFlagLookup } from "./use-shell-studio-flags";
import { registerAcademyWebStudio } from "@/components/academy/academy-registrations"; // WS-18 Academy
import { registerComputeOnboardingStudio } from "@matrix-os/ui/compute-onboarding"; // spec 2798 compute nodes
import { registerSetupImportStudio } from "@matrix-os/ui/setup-import"; // spec 2798 setup import
import "@matrix-os/ui/mission-control.css"; // 85 · Swarm mission control
import { registerMissionControlStudio, setMissionClientResolver } from "@matrix-os/ui/mission-control"; // WS-4 mission control
import { createAgentsMissionClient, createMissionHumanTransport } from "@matrix-os/client";
import { currentDocumentSlot } from "@/lib/agent-terminal-open";
import { webAgentsSource } from "../agents/shared";
import { getShellMatrixClient } from "@/lib/matrix-client";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import "@matrix-os/ui/browser-runs.css";
import { bindShellBrowserRuns } from "@/components/browser-runs/bind-browser-runs";
import "@/components/compute/bind-compute-clients"; // spec 2798 gateway clients
import { Server, Upload } from "lucide-react";
import { registerStudioBuiltins, registerTabSurface, studioHost, tabSurfaces } from "@matrix-os/ui/studio";
import { WebComputersPage } from "./WebComputersPage";
import { registerWebAppsTab } from "./WebAppsTab";

const host = studioHost.host;
registerStudioBuiltins();
if (!tabSurfaces.get("computers")) registerTabSurface({ id: "computers", kind: "builtin", path: "__computers__", title: "Computers", icon: Server, component: WebComputersPage });
registerWebAppsTab(); // Figma 3b.8: Apps is a Studio tab on the Apps rail

// ── Workstream registrations: add your import at the top and one call here, e.g. ──
// registerBrainStudio(host);
registerAgentsStudio(host);
registerRabbitsWebStudio(host); // WS-6
registerDiscoveryWebStudio(host);
registerSchedulesWebStudio(host); // WS-12 Schedules (3e.1-3e.4) + Tasks (3e.5)
registerVoiceStudio(host);
registerChatMemoryStudio(host);
registerWebSourceControlStudio(host);
void host;
registerBrainStudio(host);
registerStoreStudio(host);
registerTeamStudio(host); // WS-11 Team
registerBrowserRunsStudioWhenEnabled(host, shellRegistryFlagLookup()); // WS-9 agent browser use, behind all 3 flags
registerMissionControlStudio(host); // WS-4 mission control
registerWebRightPanelTabs(); // WS-3 + WS-9 right panel: Files, Search, Browser preview
registerFilesNewFolderAction({ notify: (message) => toast.error(message) }); // WS-9 L7.1 New… › New folder (opens the Files window)
registerAcademyWebStudio(host); // WS-18 Academy
registerComputeOnboardingStudio(host); // spec 2798 compute nodes
registerSetupImportStudio(host); // spec 2798 setup import
// The same-origin gateway is this window's computer; other computers' tabs fail closed until WS-3 maps ids to slots.
const missionComputer = () => webAgentsSource.rowFor(currentDocumentSlot());
const missionHuman = createMissionHumanTransport(); // same-origin session, like getShellMatrixClient
setMissionClientResolver((computerId) => (computerId === STUDIO_LOCAL_COMPUTER_ID ? createAgentsMissionClient(getShellMatrixClient(), missionHuman, missionComputer) : null));
bindShellBrowserRuns(); // WS-9 agent browser use: gateway-backed client
// ── Workstream registrations (one line each, alphabetical by workstream) ──
// ws16 growth: WebStudio registers it with this page's gateway client, per signed-in owner (no side-effect import).
registerStudioCommand({
  id: "growth-import-chats",
  title: "Import chats",
  group: "Settings",
  keywords: ["chat history", "export", "chatgpt", "claude", "gemini"],
  flag: "studio_v2_growth",
  icon: Upload,
  run: () => host.openSettings("chat-import"),
});
registerTerminalSettings(registerSettingsPage, { // WS-1
  request: (path, init) => fetch(getGatewayUrl() + path, { ...init, signal: init?.signal ?? AbortSignal.timeout(10_000) }),
  mode: () => (typeof document !== "undefined" && document.documentElement.classList.contains("dark") ? "dark" : "light"),
});
registerDiscoveryVoiceSurface(ShellDiscoveryVoiceSurface); // D23: WS-14 voice surface into WS-12 Discover
registerApiStudioCommands(registerStudioCommand, createShellApiCommandHost(studioHost.host)); // WS-2 ⌘K commands (94b4e79958)
registerSettingsPage(shellVoiceSettingsPage); // WS-14 Settings · Voice via WS-15 registry
