/**
 * Web Desktop / Web Canvas Studio registration host (spec 2781 R12, program D12). Imported once from
 * app/providers.tsx before the first render. Each workstream adds ONE import line below for its own
 * registration module, which exports `register<Name>Studio(host: StudioHost)`, called below with the
 * shared host (`host.openTab(ref)`, `host.openSettings(pageId)`; program D13).
 */
import { Server } from "lucide-react";
import { registerStudioBuiltins, registerTabSurface, studioHost, tabSurfaces } from "@matrix-os/ui/studio";
import { WebComputersPage } from "./WebComputersPage";

const host = studioHost.host;
registerStudioBuiltins();
if (!tabSurfaces.get("computers")) registerTabSurface({ id: "computers", kind: "builtin", path: "__computers__", title: "Computers", icon: Server, component: WebComputersPage });

// ── Workstream registrations: add your import at the top and one call here, e.g. ──
// registerBrainStudio(host);
void host;
