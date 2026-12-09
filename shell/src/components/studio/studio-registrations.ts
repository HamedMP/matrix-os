/**
 * Web Desktop / Web Canvas Studio registration host (spec 2781 R12, program D12). Imported once from
 * app/providers.tsx before the first render. Each workstream adds ONE import line below for its own
 * registration module, which exports `register<Name>Studio(host: StudioHost)`, called below with the
 * shared host (`host.openTab(ref)`, `host.openSettings(pageId)`; program D13).
 */
import { registerChatMemoryStudio } from "@/components/memory/register-chat-memory-studio";
import { registerWebSourceControlStudio } from "@/components/source-control/register-source-control-studio";
import { registerStudioBuiltins, studioHost } from "@matrix-os/ui/studio";

const host = studioHost.host;
registerStudioBuiltins();

// ── Workstream registrations: add your import at the top and one call here, e.g. ──
// registerBrainStudio(host);
registerChatMemoryStudio(host);
registerWebSourceControlStudio(host);
void host;
