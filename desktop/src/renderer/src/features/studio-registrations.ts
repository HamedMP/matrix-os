/**
 * Electron Desktop's Studio registration host (spec 2781 R12, program D12). Imported once from App.tsx
 * before the first render. Each workstream adds ONE import line below for its own registration module;
 * the module exports `register<Name>Studio(host: StudioHost)` and is called below with the shared host
 * (`host.openTab(ref)`, `host.openSettings(pageId)`; program D13).
 */
import { createElement } from "react";
import { OnboardingChatSlot } from "@matrix-os/ui";
import { registerChatMemoryStudio } from "./memory/register-chat-memory-studio";
import { registerStudioBuiltins, studioHost } from "@matrix-os/ui/studio";
import { desktopVoiceSettingsPage } from "./voice/voice-settings-page"; // WS-14 Settings · Voice (LC-11)
import { registerStudioCommand } from "@matrix-os/ui/studio";
import { registerApiStudioCommands } from "@matrix-os/ui/studio-commands"; // WS-2 ⌘K commands
import { createDesktopApiCommandHost } from "../lib/api-command-host"; // WS-2
import { registerDiscoveryVoiceSurface } from "@matrix-os/ui/discovery"; // WS-12 registry (D23)
import DesktopDiscoveryVoiceSurface from "./voice/DesktopDiscoveryVoiceSurface"; // WS-14
import { registerNativeTabPathAdapter } from "./desktop-shell/native-os-view-persistence"; // WS-9 b6a9a3c3c0
import { studioNativeTabPathAdapter } from "./studio/studio-native-path-adapter"; // WS-3 36d43458de
import { registerSettingsPage } from "@matrix-os/ui/settings";
import { registerTerminalSettings } from "@matrix-os/ui/terminal-appearance"; // WS-1 Settings → Terminal (request ws1-settings-terminal-page)
import { desktopAppearanceRequest } from "./terminal/desktop-account-appearance";
import { resolvedAppearanceMode } from "../stores/appearance";
import { useConnection } from "../stores/connection";
import { registerAgentsStudio } from "./agents/studio-registrations";
import { registerVoiceStudio } from "./matrix-agent/studio-registrations";
import { bindDesktopStudioHost } from "./studio/desktop-studio-host";
import { registerRabbitsDesktopStudio } from "./rabbits/rabbits-registrations"; // WS-6
import { registerBrainStudio } from "./brain/brain-registrations";
import { registerStoreStudio } from "./store/store-studio-registrations";
import { registerTeamStudio } from "./organization/team-studio"; // WS-11 Team
import { registerDiscoveryDesktopStudio } from "./discovery/discovery-studio";
import { registerDesktopStudioBuiltins } from "./studio/desktop-studio-builtins";
import "@matrix-os/ui/studio-section.css"; // Studio v2 section skeletons
import { bindBrowserRunNavigation, registerBrowserRunsStudioWhenEnabled, studioBrowserRunNavigation } from "@matrix-os/ui/browser-runs"; // WS-9 agent browser use
import { desktopRegistryFlagLookup } from "./studio/use-desktop-studio-flags";
import "@matrix-os/ui/browser-runs.css";

const host = studioHost.host;
registerStudioBuiltins();
bindDesktopStudioHost();
registerDesktopStudioBuiltins();

// ── Workstream registrations: add your import at the top and one call here, e.g. ──
// registerBrainStudio(host);
registerAgentsStudio(host);
registerRabbitsDesktopStudio(host); // WS-6
registerDiscoveryDesktopStudio(host);
registerVoiceStudio(host, createElement(OnboardingChatSlot));
registerChatMemoryStudio(host);
void host;
registerBrainStudio(host);
registerStoreStudio(host);
registerTeamStudio(host); // WS-11 Team
registerBrowserRunsStudioWhenEnabled(host, desktopRegistryFlagLookup()); // WS-9 agent browser use, behind all 3 flags
// Electron can't show the agent's (VPS) window until WS-9 streams the Agents profile here: no openRunWindow,
// so Take control stays hidden and hand-offs say they can't be finished here. Bound for every Electron view.
bindBrowserRunNavigation({ watch: studioBrowserRunNavigation.watch!, openSettings: studioBrowserRunNavigation.openSettings! });
// ── Workstream registrations (one line each, alphabetical by workstream) ──
import "@matrix-os/ui/growth/studio"; // ws16 growth
registerTerminalSettings(registerSettingsPage, { // WS-1
  request: (path, init) => {
    const api = useConnection.getState().api;
    return api ? desktopAppearanceRequest(api)(path, init) : Promise.resolve(new Response(JSON.stringify({ error: "unavailable" }), { status: 503 }));
  },
  mode: resolvedAppearanceMode,
});
registerNativeTabPathAdapter(studioNativeTabPathAdapter); // WS-9 registry + WS-3 adapter (#4137)
registerDiscoveryVoiceSurface(DesktopDiscoveryVoiceSurface); // D23: WS-14 voice surface into WS-12 Discover
registerApiStudioCommands(registerStudioCommand, createDesktopApiCommandHost(studioHost.host)); // WS-2 ⌘K commands (94b4e79958)
registerSettingsPage(desktopVoiceSettingsPage); // WS-14 Settings · Voice via WS-15 registry
