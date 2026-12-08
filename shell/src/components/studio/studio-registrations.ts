/**
 * Web Desktop / Web Canvas Studio registration host (spec 2781 R12, program D12). Imported once from
 * app/providers.tsx before the first render. Each workstream adds ONE import line below for its own
 * registration module, which exports `register<Name>Studio(host: StudioHost)`, called below with the
 * shared host (`host.openTab(ref)`, `host.openSettings(pageId)`; program D13).
 */
import { registerStudioBuiltins, studioHost } from "@matrix-os/ui/studio";
import { registerAgentsStudio } from "@/components/agents/studio-registrations";
import { registerRabbitsWebStudio } from "@/components/rabbits/rabbits-registrations"; // WS-6
import { registerBrainStudio } from "@/components/brain/brain-registrations";
import { registerStoreStudio } from "@/components/store/store-studio-registrations";
import { registerTeamStudio } from "@/components/organization/team-studio"; // WS-11 Team
import { registerDiscoveryWebStudio } from "@/components/discovery/discovery-studio";
import { registerBrainStudio } from "@/components/brain/brain-registrations";
import { registerVoiceStudio } from "../matrix-agent/studio-registrations";

const host = studioHost.host;
registerStudioBuiltins();

// ── Workstream registrations: add your import at the top and one call here, e.g. ──
// registerBrainStudio(host);
registerAgentsStudio(host);
registerRabbitsWebStudio(host); // WS-6
registerDiscoveryWebStudio(host);
registerVoiceStudio(host);
void host;
registerBrainStudio(host);
registerStoreStudio(host);
registerTeamStudio(host); // WS-11 Team
// ── Workstream registrations (one line each, alphabetical by workstream) ──
import "@matrix-os/ui/growth/studio"; // ws16 growth
registerBrainStudio(host);
registerVoiceStudio(host);
