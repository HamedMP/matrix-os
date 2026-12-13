/**
 * Web Desktop / Web Canvas Studio registration host (spec 2781 R12, program D12). Imported once from
 * app/providers.tsx before the first render. Each workstream adds ONE import line below for its own
 * registration module, which exports `register<Name>Studio(host: StudioHost)`, called below with the
 * shared host (`host.openTab(ref)`, `host.openSettings(pageId)`; program D13).
 */
import { registerStudioBuiltins, registerStudioInboxSurface, registerStudioSpacePage, studioHost } from "@matrix-os/ui/studio";
import { registerBrainStudio } from "../brain/brain-registrations";

import { registerSchedulesWebStudio } from "../schedules/schedules-studio";

const host = studioHost.host;
registerStudioBuiltins();
registerStudioSpacePage();
registerStudioInboxSurface();

// ── Workstream registrations: add your import at the top and one call here, e.g. ──
registerBrainStudio(host);
registerSchedulesWebStudio(host);
