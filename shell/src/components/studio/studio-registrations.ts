/**
 * Web Desktop / Web Canvas Studio registration host (spec 2781 R12, program D12). Imported once from
 * app/providers.tsx before the first render. Each workstream adds ONE import line below for its own
 * registration module, which exports `register<Name>Studio(host: StudioHost)`, called below with the
 * shared host (`host.openTab(ref)`, `host.openSettings(pageId)`; program D13).
 */
import { registerStudioBuiltins, studioHost } from "@matrix-os/ui/studio";
import { registerTeamStudio } from "@/components/organization/team-studio"; // WS-11 Team

const host = studioHost.host;
registerStudioBuiltins();

// ── Workstream registrations: add your import at the top and one call here, e.g. ──
// registerBrainStudio(host);
void host;
registerTeamStudio(host); // WS-11 Team
