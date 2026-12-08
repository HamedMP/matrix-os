/**
 * Electron Desktop's Studio registration host (spec 2781 R12, program D12). Imported once from App.tsx
 * before the first render. Each workstream adds ONE import line below for its own registration module;
 * the module exports `register<Name>Studio(host: StudioHost)` and is called below with the shared host
 * (`host.openTab(ref)`, `host.openSettings(pageId)`; program D13).
 */
import { registerStudioBuiltins, studioHost } from "@matrix-os/ui/studio";
import { registerAgentsStudio } from "./agents/studio-registrations";
import { registerVoiceStudio } from "./matrix-agent/studio-registrations";
import { bindDesktopStudioHost } from "./studio/desktop-studio-host";
import { registerRabbitsDesktopStudio } from "./rabbits/rabbits-registrations"; // WS-6
import { registerBrainStudio } from "./brain/brain-registrations";
import { registerStoreStudio } from "./store/store-studio-registrations";
import { registerTeamStudio } from "./organization/team-studio"; // WS-11 Team
import { registerDiscoveryDesktopStudio } from "./discovery/discovery-studio";
import { registerDesktopStudioBuiltins } from "./studio/desktop-studio-builtins";

const host = studioHost.host;
registerStudioBuiltins();
bindDesktopStudioHost();
registerDesktopStudioBuiltins();

// ── Workstream registrations: add your import at the top and one call here, e.g. ──
// registerBrainStudio(host);
registerAgentsStudio(host);
registerRabbitsDesktopStudio(host); // WS-6
registerDiscoveryDesktopStudio(host);
registerVoiceStudio(host);
void host;
registerBrainStudio(host);
registerStoreStudio(host);
registerTeamStudio(host); // WS-11 Team
// ── Workstream registrations (one line each, alphabetical by workstream) ──
import "@matrix-os/ui/growth/studio"; // ws16 growth
